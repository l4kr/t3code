// oxlint-disable-next-line effecttsgo/node-builtin-import -- Digesting an in-memory list is synchronous and needs no service.
import * as NodeCrypto from "node:crypto";

import {
  AgentFileBundle,
  AgentFileManifest,
  AgentFileOfferResult,
  type AgentFileError,
  type AgentFilesListResult,
  type AgentFileSyncPeer,
  type AgentFileVersion,
  type EnvironmentId,
  PEER_LINK_AGENT_FILE_ROUTE,
  PEER_LINK_AGENT_FILES_ROUTE,
  type PeerLinkName,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentFiles from "./AgentFiles.ts";

const SYNC_INTERVAL = Duration.minutes(1);
const LONGEST_RETRY_MS = Duration.toMillis(Duration.minutes(10));
const ITEM_TIMEOUT = Duration.minutes(1);

const decodeManifest = Schema.decodeUnknownEffect(AgentFileManifest);
const decodeBundle = Schema.decodeUnknownEffect(AgentFileBundle);
const decodeOfferResult = Schema.decodeUnknownEffect(AgentFileOfferResult);
const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

export const digestOf = (versions: ReadonlyArray<AgentFileVersion>) =>
  NodeCrypto.createHash("sha256")
    .update(
      versions
        .map(({ id, hash, at }) => JSON.stringify([id, hash, at]))
        .toSorted()
        .join(),
    )
    .digest("hex");

type PeerStatus = AgentFileSyncPeer["status"];

class PeerNotSynced extends Schema.TaggedError<PeerNotSynced>()("PeerNotSynced", {
  status: Schema.Literals(["off_there", "needs_full_access", "needs_update", "unreachable"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

interface PeerState {
  readonly status: PeerStatus;
  readonly syncedAt: DateTime.Utc | null;
  readonly failures: number;
  readonly retryAt: number;
}

export class AgentFileSync extends Context.Service<
  AgentFileSync,
  {
    readonly list: Effect.Effect<AgentFilesListResult, AgentFileError>;
    readonly syncNow: Effect.Effect<void>;
    readonly start: Effect.Effect<void, never, Scope.Scope | BackgroundPolicy.BackgroundPolicy>;
  }
>()("t3/agentFiles/AgentFileSync") {}

const make = Effect.gen(function* () {
  const files = yield* AgentFiles.AgentFiles;
  const links = yield* PeerLinks.PeerLinks;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const httpClient = yield* HttpClient.HttpClient;
  const running = yield* Semaphore.make(1);
  const states = new Map<EnvironmentId, PeerState>();
  const refused = new Map<EnvironmentId, Set<string>>();

  const isEnabled = settings.getSettings.pipe(
    Effect.map(
      ({ syncAgentFiles }) =>
        syncAgentFiles &&
        links.disabled === undefined &&
        (settings.managedPolicy?.limits?.maxRuntimeMode ?? "full-access") === "full-access",
    ),
    Effect.orElseSucceed(() => false),
  );

  const syncPeer = Effect.fn("AgentFileSync.syncPeer")(function* (environmentId: EnvironmentId) {
    const unreachable = (cause: unknown) => new PeerNotSynced({ status: "unreachable", cause });
    const link = yield* links.get(environmentId).pipe(Effect.mapError(unreachable));
    if (Option.isNone(link)) return true;
    if (link.value.access !== "full-access") {
      return yield* new PeerNotSynced({ status: "needs_full_access" });
    }
    const peer = yield* links.resolve(environmentId).pipe(Effect.mapError(unreachable));
    if (peer.capabilities.linkAgentFiles !== true) {
      return yield* new PeerNotSynced({ status: "needs_update" });
    }
    const ask = Effect.fnUntraced(
      function* (request: HttpClientRequest.HttpClientRequest) {
        const response = yield* httpClient
          .execute(
            request.pipe(HttpClientRequest.setHeader("authorization", `Bearer ${peer.token}`)),
          )
          .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
        const renewed = Option.flatMap(
          Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
          DateTime.make,
        );
        if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
        return { status: response.status, body: yield* response.json };
      },
      Effect.timeout(ITEM_TIMEOUT),
      Effect.mapError(unreachable),
    );

    const mine = yield* files.versions.pipe(Effect.mapError(unreachable));
    const answer = yield* ask(
      HttpClientRequest.get(`${peer.url}${PEER_LINK_AGENT_FILES_ROUTE}?digest=${digestOf(mine)}`),
    );
    if (answer.status !== 200) {
      const reason = Option.getOrUndefined(decodeRefusal(answer.body))?.error;
      return yield* new PeerNotSynced({
        status:
          reason === "sync_off"
            ? "off_there"
            : reason === "full_access_required"
              ? "needs_full_access"
              : "unreachable",
      });
    }
    const manifest = yield* decodeManifest(answer.body).pipe(Effect.mapError(unreachable));
    if (manifest.versions === undefined) return true;

    const local = new Map(mine.map((version) => [version.id, version]));
    const remote = new Map(manifest.versions.map((version) => [version.id, version]));
    const skipped = refused.get(environmentId) ?? new Set<string>();
    refused.set(environmentId, skipped);
    const keyOf = (direction: "in" | "out", version: AgentFileVersion) =>
      JSON.stringify([direction, version.id, version.hash, version.at]);

    const pull = Effect.fnUntraced(function* (version: AgentFileVersion) {
      const found = yield* ask(
        HttpClientRequest.get(
          `${peer.url}${PEER_LINK_AGENT_FILE_ROUTE}?id=${encodeURIComponent(version.id)}`,
        ),
      );
      if (found.status !== 200) return false;
      const bundle = yield* decodeBundle(found.body).pipe(Effect.mapError(unreachable));
      if (!(yield* isEnabled)) return false;
      return Result.isSuccess(yield* Effect.result(files.offer(bundle)));
    });
    const push = Effect.fnUntraced(function* (version: AgentFileVersion) {
      const bundle = yield* files
        .bundle(version.id)
        .pipe(Effect.orElseSucceed(() => Option.none<AgentFileBundle>()));
      if (Option.isNone(bundle) || !(yield* isEnabled)) return false;
      const sent = yield* ask(
        HttpClientRequest.put(`${peer.url}${PEER_LINK_AGENT_FILE_ROUTE}`).pipe(
          HttpClientRequest.bodyJsonUnsafe(bundle.value),
        ),
      );
      if (sent.status === 200) {
        yield* decodeOfferResult(sent.body).pipe(Effect.mapError(unreachable));
        return true;
      }
      if (sent.status === 400 || sent.status === 413) skipped.add(keyOf("out", version));
      return false;
    });

    let complete = true;
    for (const id of new Set([...local.keys(), ...remote.keys()])) {
      if (!(yield* isEnabled)) return false;
      const here = local.get(id);
      const there = remote.get(id);
      if (there !== undefined && AgentFiles.isNewer(there, here)) {
        if (!(yield* pull(there))) complete = false;
      } else if (here !== undefined && AgentFiles.isNewer(here, there)) {
        if (skipped.has(keyOf("out", here)) || !(yield* push(here))) complete = false;
      }
    }
    return complete;
  });

  const syncLink = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const before = states.get(environmentId);
    const outcome = yield* Effect.result(syncPeer(environmentId));
    if (Result.isSuccess(outcome)) {
      states.set(environmentId, {
        status: outcome.success ? "synced" : "incomplete",
        syncedAt: outcome.success ? yield* DateTime.now : (before?.syncedAt ?? null),
        failures: 0,
        retryAt: 0,
      });
      return;
    }
    const { status, cause } = outcome.failure;
    if (before?.status !== status) {
      yield* Effect.logInfo("Agent files are not synced with a linked environment", {
        environmentId,
        status,
        cause,
      });
    }
    const failures = (before?.failures ?? 0) + 1;
    states.set(environmentId, {
      status,
      syncedAt: before?.syncedAt ?? null,
      failures,
      retryAt:
        (yield* Clock.currentTimeMillis) +
        Math.min(Duration.toMillis(SYNC_INTERVAL) * 2 ** (failures - 1), LONGEST_RETRY_MS),
    });
  });

  const linked = links.names.pipe(Effect.orElseSucceed((): ReadonlyArray<PeerLinkName> => []));

  const syncDue = (everyone: boolean) =>
    running.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* isEnabled)) return;
        const now = yield* Clock.currentTimeMillis;
        const due = (yield* linked).filter(
          ({ environmentId }) => everyone || (states.get(environmentId)?.retryAt ?? 0) <= now,
        );
        yield* Effect.forEach(due, ({ environmentId }) => syncLink(environmentId), {
          concurrency: "unbounded",
          discard: true,
        });
      }),
    );

  const list = Effect.gen(function* () {
    const enabled = yield* isEnabled;
    const names = enabled ? yield* linked : [];
    return {
      entries: yield* files.entries,
      enabled,
      peers: names.map(({ environmentId, label }): AgentFileSyncPeer => {
        const state = states.get(environmentId);
        return {
          environmentId,
          label,
          status: state?.status ?? "waiting",
          syncedAt: state?.syncedAt ?? null,
        };
      }),
    };
  }).pipe(Effect.withSpan("AgentFileSync.list"));

  const start = Effect.gen(function* () {
    const policy = yield* BackgroundPolicy.BackgroundPolicy;
    const switchedOn = yield* settings.subscribeChanges.pipe(
      Effect.map((changes) =>
        changes.pipe(
          Stream.map(({ syncAgentFiles }) => syncAgentFiles),
          Stream.changes,
          Stream.filter((on) => on),
        ),
      ),
    );
    yield* switchedOn.pipe(
      Stream.runForEach(() => syncDue(true)),
      Effect.forkScoped,
    );
    yield* files.awaitChange.pipe(
      Effect.andThen(Effect.sleep("1 second")),
      Effect.andThen(providers.rescanWorkspaceSkills),
      Effect.andThen(syncDue(false)),
      Effect.forever,
      Effect.forkScoped,
    );
    yield* policy.shouldRunHostWork.pipe(
      Effect.flatMap((run) => (run ? syncDue(false) : Effect.void)),
      Effect.andThen(Effect.sleep(SYNC_INTERVAL)),
      Effect.forever,
      Effect.forkScoped,
    );
  });

  return AgentFileSync.of({ list, syncNow: syncDue(true), start });
});

export const layer = Layer.effect(AgentFileSync, make);
