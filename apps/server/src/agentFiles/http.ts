import {
  AgentFileBundle,
  PEER_LINK_AGENT_FILE_ROUTE,
  PEER_LINK_AGENT_FILES_ROUTE,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentFiles from "./AgentFiles.ts";
import { digestOf } from "./AgentFileSync.ts";

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const NO_STORE = { "cache-control": "no-store" };
const decodeBundle = Schema.decodeUnknownEffect(AgentFileBundle);

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

const isEnabled = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return yield* settings.getSettings.pipe(
    Effect.map(({ syncAgentFiles }) => syncAgentFiles),
    Effect.orElseSucceed(() => false),
  );
});

const admitLink = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(client)) return refusal(401, "unauthorized");
  if (!client.value.peerLink) return refusal(403, "not_a_link_session");
  const settings = yield* ServerSettings.ServerSettingsService;
  const limits = settings.managedPolicy?.limits;
  if (limits?.linkedEnvironments === false) return refusal(403, "linked_environments_off");
  if (
    client.value.access !== "full-access" ||
    (limits?.maxRuntimeMode !== undefined && limits.maxRuntimeMode !== "full-access")
  ) {
    return refusal(403, "full_access_required");
  }
  if (!(yield* isEnabled)) return refusal(403, "sync_off");
  const { linkExpiresAt } = client.value;
  return {
    request,
    params: new URLSearchParams(request.url.split("?", 2)[1] ?? ""),
    respond: (body: unknown) =>
      HttpServerResponse.jsonUnsafe(body, {
        headers: {
          ...NO_STORE,
          ...(linkExpiresAt === undefined
            ? {}
            : {
                [McpInvocationContext.LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(linkExpiresAt),
              }),
        },
      }),
  };
});

const manifestRoute = (files: AgentFiles.AgentFiles["Service"]) =>
  HttpRouter.add(
    "GET",
    PEER_LINK_AGENT_FILES_ROUTE,
    Effect.gen(function* () {
      const admitted = yield* admitLink;
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      const versions = yield* files.versions.pipe(Effect.option);
      if (Option.isNone(versions)) return refusal(500, "read_failed");
      const digest = digestOf(versions.value);
      return admitted.respond(
        admitted.params.get("digest") === digest
          ? { digest }
          : { digest, versions: versions.value },
      );
    }),
  );

const itemRoute = (files: AgentFiles.AgentFiles["Service"]) =>
  HttpRouter.add(
    "GET",
    PEER_LINK_AGENT_FILE_ROUTE,
    Effect.gen(function* () {
      const admitted = yield* admitLink;
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      const bundle = yield* files.bundle(admitted.params.get("id") ?? "").pipe(Effect.option);
      if (Option.isNone(bundle)) return refusal(500, "read_failed");
      if (Option.isNone(bundle.value)) return refusal(404, "not_found");
      if (!(yield* isEnabled)) return refusal(403, "sync_off");
      return admitted.respond(bundle.value.value);
    }),
  );

const offerRoute = (files: AgentFiles.AgentFiles["Service"]) =>
  HttpRouter.add(
    "PUT",
    PEER_LINK_AGENT_FILE_ROUTE,
    Effect.gen(function* () {
      const admitted = yield* admitLink;
      if (HttpServerResponse.isHttpServerResponse(admitted)) return admitted;
      const bundle = yield* admitted.request.json.pipe(Effect.flatMap(decodeBundle), Effect.option);
      if (Option.isNone(bundle)) return refusal(400, "invalid_request");
      if (!(yield* isEnabled)) return refusal(403, "sync_off");
      return yield* files.offer(bundle.value).pipe(
        Effect.map((accepted) => admitted.respond({ accepted })),
        Effect.catchTags({
          AgentFileError: ({ reason }) =>
            Effect.succeed(
              refusal(
                reason === "unsupported_name" ? 400 : reason === "too_large" ? 413 : 500,
                reason,
              ),
            ),
        }),
      );
    }).pipe(Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(MAX_BODY_BYTES))),
  );

export const layer = Layer.unwrap(
  Effect.map(AgentFiles.AgentFiles, (files) =>
    Layer.mergeAll(manifestRoute(files), itemRoute(files), offerRoute(files)),
  ),
);
