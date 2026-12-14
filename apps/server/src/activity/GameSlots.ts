import {
  CommandId,
  EnvironmentId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

export interface GameParams {
  readonly action: "acquire" | "release" | "renew";
  readonly waitMs?: number;
  readonly leaseId?: string;
}

export interface GameResult {
  readonly status: "granted" | "waiting" | "released";
  readonly position: number;
  readonly leaseId?: string;
}

export class GameSlotError extends Schema.TaggedError<GameSlotError>()("GameSlotError", {
  message: Schema.String,
}) {}

interface Failure {
  readonly message: string;
}

export interface GameSlotResult extends GameResult {
  readonly next?: string;
}

export const GameSlotCaller = Schema.Struct({
  environmentId: EnvironmentId,
  requestNamespace: Schema.String,
  threadId: ThreadId,
  title: Schema.String,
  providerSessionId: Schema.String,
  providerInstanceId: ProviderInstanceId,
  linkedEnvironments: Schema.optionalKey(Schema.Boolean),
});
export type GameSlotCaller = typeof GameSlotCaller.Type;

const Entry = Schema.Struct({
  caller: GameSlotCaller,
  target: Schema.NullOr(EnvironmentId),
  state: Schema.Literals(["waiting", "held"]),
  leaseId: Schema.optionalKey(Schema.String),
  confirmed: Schema.optionalKey(Schema.Boolean),
  grantedAt: Schema.optionalKey(Schema.Number),
  woken: Schema.optionalKey(Schema.Boolean),
  attempt: Schema.optionalKey(Schema.Number),
});
type Entry = typeof Entry.Type;
const Saved = Schema.fromJsonString(Schema.Array(Entry));
const decodeSaved = Schema.decodeUnknownEffect(Saved);
const encodeSaved = Schema.encodeEffect(Saved);

type Shell = Pick<
  OrchestrationV2ThreadShell,
  "activeRunId" | "pendingBackgroundTasks" | "archivedAt" | "deletedAt"
>;

export interface GameSlotDeps {
  readonly load: Effect.Effect<string | undefined, Failure>;
  readonly save: (text: string) => Effect.Effect<void, Failure>;
  readonly local: (
    caller: GameSlotCaller,
    params: GameParams,
  ) => Effect.Effect<GameResult, Failure>;
  readonly remote: (
    caller: GameSlotCaller,
    target: EnvironmentId,
    params: GameParams,
  ) => Effect.Effect<GameResult, Failure>;
  readonly getThreadShell: (threadId: ThreadId) => Effect.Effect<Shell | null, Failure>;
  readonly dispatch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<unknown, Failure>;
}

const WAIT_NEXT =
  "T3 Code holds this thread's place in line and wakes it when the slot is free. End your turn now; do not poll, sleep or take another lock.";
const wakeText = (target: EnvironmentId | null) =>
  `The game slot${target === null ? "" : ` on environment ${target}`} is free and reserved for this thread. Call t3_game_slot acquire${target === null ? "" : ` with environmentId ${target}`} to take it before you launch or send input. Unless this thread takes it soon, it goes to the next in line.`;

const LOCAL_WAIT_MS = 45_000;
// A held slot outlives a turn while the thread works or waits on background work, not once idle.
const IDLE_GRACE_MS = 3 * 60_000;
const RESERVATION_MS = 15 * 60_000;

export class GameSlots extends Context.Service<
  GameSlots,
  {
    readonly acquire: (
      caller: GameSlotCaller,
      target: EnvironmentId | null,
      first?: GameResult,
    ) => Effect.Effect<GameSlotResult, GameSlotError>;
    readonly release: (
      caller: GameSlotCaller,
      target: EnvironmentId | null,
      leaseId?: string,
      first?: GameResult,
    ) => Effect.Effect<GameResult, GameSlotError>;
    readonly renew: (
      caller: GameSlotCaller,
      target: EnvironmentId | null,
      leaseId: string,
    ) => Effect.Effect<GameResult, GameSlotError>;
    readonly resume: Effect.Effect<void>;
  }
>()("t3/activity/GameSlots") {}

const busy = (shell: Shell) =>
  shell.activeRunId !== null || backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []);

export const make = Effect.fn("GameSlots.make")(function* (deps: GameSlotDeps) {
  const fibers = yield* FiberMap.make<string>();
  const writes = yield* Semaphore.make(1);
  const entries = new Map<string, Entry>();
  const keyOf = (threadId: ThreadId, target: EnvironmentId | null) =>
    JSON.stringify([threadId, target]);

  const save = writes.withPermits(1)(
    Effect.gen(function* () {
      yield* deps.save(yield* encodeSaved([...entries.values()]));
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("Could not save game slot waits", cause)),
    ),
  );
  const put = (key: string, entry: Entry) =>
    Effect.suspend(() => {
      entries.set(key, entry);
      return save;
    });
  const drop = (key: string) => Effect.suspend(() => (entries.delete(key) ? save : Effect.void));

  const call = (entry: Pick<Entry, "caller" | "target">, params: GameParams) => {
    const { waitMs: _waitMs, ...forwarded } = params;
    return (
      entry.target === null
        ? deps.local(entry.caller, params)
        : deps.remote(entry.caller, entry.target, forwarded)
    ).pipe(Effect.mapError((error) => new GameSlotError({ message: error.message })));
  };
  const readShell = (threadId: ThreadId) =>
    deps.getThreadShell(threadId).pipe(Effect.option, Effect.map(Option.getOrUndefined));
  const gone = (shell: Shell | null | undefined) =>
    shell === null ||
    (shell !== undefined && (shell.deletedAt !== null || shell.archivedAt !== null));
  const giveUp = (key: string, entry: Entry) =>
    call(entry, {
      action: "release",
      ...(entry.leaseId === undefined ? {} : { leaseId: entry.leaseId }),
    }).pipe(Effect.ignore, Effect.andThen(drop(key)));

  const wake = (entry: Entry) => {
    const id = `${entry.caller.threadId}:${entry.leaseId}:${entry.attempt ?? 0}`;
    return deps
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:game-slot:${id}`),
        threadId: entry.caller.threadId,
        messageId: MessageId.make(`message:game-slot:${id}`),
        text: wakeText(entry.target),
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: "Game slot is free",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not wake a game slot waiter", cause).pipe(Effect.as(false)),
        ),
      );
  };
  // A wake is sent until it lands; a rejected command id replays as rejected, so a retry takes
  // the next one. The reservation's deadline starts once the thread is told.
  const deliver = Effect.fn("GameSlots.deliver")(function* (key: string, entry: Entry) {
    const woken = yield* wake(entry);
    if (entries.get(key) !== entry) return;
    yield* put(
      key,
      woken
        ? { ...entry, woken: true, grantedAt: yield* Clock.currentTimeMillis }
        : { ...entry, attempt: (entry.attempt ?? 0) + 1 },
    );
  });

  const keep: (key: string) => Effect.Effect<void> = Effect.fn("GameSlots.keep")(function* (key) {
    let lastBusy = yield* Clock.currentTimeMillis;
    while (true) {
      yield* Effect.sleep("20 seconds");
      const entry = entries.get(key);
      if (entry?.state !== "held" || entry.leaseId === undefined) return;
      const shell = yield* readShell(entry.caller.threadId);
      if (gone(shell)) return yield* giveUp(key, entry);
      const renewed = yield* call(entry, { action: "renew", leaseId: entry.leaseId }).pipe(
        Effect.option,
      );
      if (Option.isSome(renewed) && renewed.value.status !== "granted") {
        if (entry.confirmed) return yield* drop(key);
        yield* put(key, { caller: entry.caller, target: entry.target, state: "waiting" });
        return yield* wait(key);
      }
      const now = yield* Clock.currentTimeMillis;
      if (!entry.confirmed && !entry.woken) {
        lastBusy = now;
        yield* deliver(key, entry);
        continue;
      }
      if (shell === undefined || (shell !== null && busy(shell))) lastBusy = now;
      const lapsed = !entry.confirmed && now - (entry.grantedAt ?? now) > RESERVATION_MS;
      if (lapsed || now - lastBusy > IDLE_GRACE_MS) return yield* giveUp(key, entry);
    }
  });

  const wait: (key: string) => Effect.Effect<void> = Effect.fn("GameSlots.wait")(function* (key) {
    while (true) {
      const entry = entries.get(key);
      if (entry?.state !== "waiting") return;
      if (gone(yield* readShell(entry.caller.threadId))) return yield* giveUp(key, entry);
      const result = yield* call(entry, { action: "acquire", waitMs: LOCAL_WAIT_MS }).pipe(
        Effect.option,
      );
      if (Option.isNone(result)) {
        yield* Effect.sleep("30 seconds");
        continue;
      }
      if (result.value.status === "granted" && result.value.leaseId !== undefined) {
        const held: Entry = {
          ...entry,
          state: "held",
          leaseId: result.value.leaseId,
          confirmed: false,
          grantedAt: yield* Clock.currentTimeMillis,
        };
        yield* put(key, held);
        yield* deliver(key, held);
        return yield* keep(key);
      }
      if (entry.target !== null) yield* Effect.sleep("5 seconds");
    }
  });

  const acquire: GameSlots["Service"]["acquire"] = Effect.fn("GameSlots.acquire")(
    function* (caller, target, first) {
      const key = keyOf(caller.threadId, target);
      const result = first ?? (yield* call({ caller, target }, { action: "acquire", waitMs: 0 }));
      if (result.status === "granted" && result.leaseId !== undefined) {
        yield* FiberMap.remove(fibers, key);
        yield* put(key, {
          caller,
          target,
          state: "held",
          leaseId: result.leaseId,
          confirmed: true,
          grantedAt: yield* Clock.currentTimeMillis,
        });
        yield* FiberMap.run(fibers, key, keep(key));
        return result;
      }
      if (result.status !== "waiting") return result;
      if (entries.get(key)?.state !== "waiting") {
        yield* put(key, { caller, target, state: "waiting" });
        yield* FiberMap.run(fibers, key, wait(key));
      } else {
        yield* FiberMap.run(fibers, key, wait(key), { onlyIfMissing: true });
      }
      return { ...result, next: WAIT_NEXT };
    },
  );

  const release: GameSlots["Service"]["release"] = Effect.fn("GameSlots.release")(
    function* (caller, target, leaseId, first) {
      const key = keyOf(caller.threadId, target);
      const current = entries.get(key);
      const stale =
        leaseId !== undefined && current?.leaseId !== undefined && current.leaseId !== leaseId;
      const lease = stale || current === undefined ? leaseId : current.leaseId;
      if (!stale) {
        yield* FiberMap.remove(fibers, key);
        yield* drop(key);
      }
      if (first && lease === leaseId) return first;
      return yield* call(
        { caller, target },
        { action: "release", ...(lease === undefined ? {} : { leaseId: lease }) },
      );
    },
  );

  const renew: GameSlots["Service"]["renew"] = (caller, target, leaseId) =>
    call({ caller, target }, { action: "renew", leaseId });

  const resume = Effect.gen(function* () {
    const text = yield* deps.load.pipe(
      Effect.tapError((cause) => Effect.logWarning("Could not read game slot waits", cause)),
      Effect.orElseSucceed(() => undefined),
    );
    if (text === undefined) return;
    const saved = yield* decodeSaved(text).pipe(
      Effect.tapError((cause) => Effect.logWarning("Ignoring unreadable game slot waits", cause)),
      Effect.orElseSucceed((): ReadonlyArray<Entry> => []),
    );
    for (const entry of saved) {
      const key = keyOf(entry.caller.threadId, entry.target);
      entries.set(key, entry);
      yield* FiberMap.run(fibers, key, entry.state === "waiting" ? wait(key) : keep(key));
    }
  }).pipe(Effect.withSpan("GameSlots.resume"));

  return GameSlots.of({ acquire, release, renew, resume });
});
