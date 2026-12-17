import * as NodeSqlite from "node:sqlite";
import {
  DeviceHostUnavailableError,
  DeviceQueuedError,
  type DeviceSummary,
  LOCAL_DEVICE_HOST_ID,
  MachineActivityError,
  MachineQueueSnapshot,
  type MachineReservationChange,
  type MachineReservation,
  type OrchestrationV2LinkedSender,
  type ThreadId,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type { DeviceReadiness } from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import { findDevices, makeDeviceProcessReader, parseProcessAges } from "./deviceProcesses.ts";
import {
  gameSlotScript,
  hostQueueScript,
  type QueueCommand,
  transact,
} from "./machineQueueStore.ts";

const Result = Schema.Struct({
  snapshot: MachineQueueSnapshot,
  blocked: Schema.Boolean,
  id: Schema.NullOr(Schema.String),
  position: Schema.NullOr(Schema.Int),
});
type Result = typeof Result.Type;
type Store = (command: QueueCommand) => Effect.Effect<Result, MachineActivityError>;
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(Result));
// Stays under the agents' 65-minute l4code MCP tool timeout, so a queued call simply waits its turn.
export const QUEUE_WAIT_MS = 55 * 60_000;
const ownerKey = (...parts: string[]) => JSON.stringify(parts);

export interface BootedSimulator {
  readonly id: string;
  readonly ageMs: number;
}

export const simulatorsOverLimit = (
  snapshot: MachineQueueSnapshot,
  booted: ReadonlyArray<BootedSimulator>,
): ReadonlyArray<string> => {
  const running = snapshot.active.filter((entry) => entry.kind === "simulator");
  const held = new Set(running.map((entry) => entry.deviceId));
  const room = snapshot.active.some((entry) => entry.kind === "game")
    ? 0
    : Math.max(0, snapshot.simulatorLimit - running.length);
  return booted
    .filter((device) => !held.has(device.id))
    .toSorted((a, b) => b.ageMs - a.ageMs)
    .slice(room)
    .map((device) => device.id);
};

export const enforceSimulatorLimit = (input: {
  readonly snapshot: Effect.Effect<MachineQueueSnapshot, MachineActivityError>;
  readonly booted: Effect.Effect<ReadonlyArray<BootedSimulator>, MachineActivityError>;
  readonly shutdown: (id: string) => Effect.Effect<boolean>;
}) => {
  const failedUntil = new Map<string, number>();
  return Effect.gen(function* () {
    const booted = yield* input.booted;
    if (booted.length === 0) return [];
    const now = yield* Clock.currentTimeMillis;
    for (const [id, until] of failedUntil) if (until <= now) failedUntil.delete(id);
    // One per sweep, from a fresh read, so a slot granted during a shutdown is seen next time.
    const newest = simulatorsOverLimit(yield* input.snapshot, booted).findLast(
      (id) => !failedUntil.has(id),
    );
    if (newest === undefined) return [];
    if (!(yield* input.shutdown(newest))) failedUntil.set(newest, now + 300_000);
    return [newest];
  }).pipe(Effect.withSpan("MachineQueue.enforceSimulatorLimit"));
};

export interface SimulatorLease {
  readonly id: string;
  readonly waited: boolean;
  readonly release: Effect.Effect<void>;
}

interface GameInput {
  readonly action: "acquire" | "release" | "renew";
  readonly waitMs?: number;
  readonly leaseId?: string;
}

interface GameResult {
  readonly status: "granted" | "waiting" | "released";
  readonly position: number;
  readonly leaseId?: string;
}

export class MachineQueue extends Context.Service<
  MachineQueue,
  {
    readonly snapshot: Effect.Effect<MachineQueueSnapshot, MachineActivityError>;
    readonly registerWait: (threadId: ThreadId) => () => void;
    readonly reservation: Effect.Effect<MachineReservation | undefined, MachineActivityError>;
    readonly unreadableReservation: Effect.Effect<string | undefined, MachineActivityError>;
    readonly controlReservation: (
      change: Extract<MachineReservationChange, { action: "end" | "extend" }>,
      caller: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly runId: string;
      },
    ) => Effect.Effect<MachineReservation | undefined, MachineActivityError>;
    readonly ancestorsOf: (
      id: ThreadId,
    ) => Effect.Effect<readonly ThreadId[], MachineActivityError>;
    readonly configureReservation: (
      change: MachineReservationChange,
    ) => Effect.Effect<MachineReservation | undefined, MachineActivityError>;
    readonly blocked: (
      threadId?: ThreadId,
      ready?: DeviceReadiness,
      simulator?: boolean,
    ) => Effect.Effect<boolean, MachineActivityError>;
    readonly setSimulatorLimit: (limit: number) => Effect.Effect<void, MachineActivityError>;
    readonly acquireSimulator: (input: {
      threadId: ThreadId;
      device: DeviceSummary;
      ready: DeviceReadiness;
      booted: readonly DeviceSummary[];
      waitMs?: number | undefined;
      manual?: boolean;
    }) => Effect.Effect<SimulatorLease, DeviceHostUnavailableError | DeviceQueuedError>;
    readonly hostSnapshot: (
      ready: DeviceReadiness,
    ) => Effect.Effect<MachineQueueSnapshot, MachineActivityError>;
    readonly withdraw: (input: {
      threadId: ThreadId;
      device: DeviceSummary;
      ready: DeviceReadiness;
    }) => Effect.Effect<void, MachineActivityError>;
    readonly game: (
      sender: OrchestrationV2LinkedSender,
      namespace: string,
      input: GameInput,
    ) => Effect.Effect<GameResult, MachineActivityError>;
  }
>()("t3/activity/MachineQueue") {}

const unavailable = () =>
  new MachineActivityError({
    reason: "Cannot verify this machine’s queue. Retry before using the machine.",
  });

const remoteStore = (ready: DeviceReadiness): Store =>
  Effect.fn("MachineQueue.remote")(function* (command) {
    const output = yield* ready.run(ready.nodePath, ["--experimental-sqlite", "-"], {
      stdin: hostQueueScript(command),
      timeoutMs: 10000,
    });
    if (output.code !== 0) return yield* unavailable();
    return yield* decodeResult(output.stdout).pipe(Effect.mapError(unavailable));
  });

export const makeWithHost = Effect.fn("MachineQueue.makeWithHost")(function* (
  environmentId: EnvironmentId,
  getThreadShell: ProjectionStore.ProjectionStoreV2["Service"]["getThreadShell"],
  bootedIds: Effect.Effect<readonly string[], MachineActivityError>,
) {
  const scope = yield* Scope.Scope;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = path.join(yield* HostProcess.HomeDirectory, ".t3");
  const file = path.join(folder, "machine-queue.sqlite");
  yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(
    Effect.andThen(fs.writeFileString(path.join(folder, "game-slot.cjs"), gameSlotScript)),
    Effect.catchCause((cause) => Effect.logWarning("Could not write the game slot script", cause)),
  );
  let ready = false;
  const local: Store = Effect.fn("MachineQueue.local")(function* (command) {
    if (!ready) {
      yield* fs
        .makeDirectory(folder, { recursive: true, mode: 0o700 })
        .pipe(Effect.mapError(unavailable));
      ready = true;
    }
    const now = yield* Clock.currentTimeMillis;
    return yield* Effect.try({
      try: () => {
        const db = new NodeSqlite.DatabaseSync(file);
        try {
          return transact(db, command, now);
        } finally {
          db.close();
        }
      },
      catch: unavailable,
    });
  });
  const watching = new Set<string>();
  const watch = Effect.fn("MachineQueue.watch")(function* (
    id: string,
    tick: Effect.Effect<boolean, MachineActivityError>,
    interval: Duration.Input = "20 seconds",
  ) {
    if (watching.has(id)) return;
    watching.add(id);
    yield* Effect.gen(function* () {
      while (watching.has(id)) {
        yield* Effect.sleep(interval);
        if (!watching.has(id) || !(yield* tick.pipe(Effect.orElseSucceed(() => true)))) break;
      }
    }).pipe(Effect.ensuring(Effect.sync(() => watching.delete(id))), Effect.forkIn(scope));
  });
  const ancestorsOf = Effect.fn("MachineQueue.ancestorsOf")(function* (id: ThreadId) {
    const ancestors: ThreadId[] = [];
    const seen = new Set([id]);
    let cursor = id;
    while (seen.size <= 64) {
      const thread = yield* getThreadShell(cursor).pipe(Effect.mapError(unavailable));
      if (!thread || thread.archivedAt !== null || thread.deletedAt !== null) break;
      const parent =
        thread.lineage.relationshipToParent === "subagent"
          ? thread.lineage.parentThreadId
          : thread.delegatedFrom?.environmentId === environmentId
            ? thread.delegatedFrom.threadId
            : null;
      if (!parent || seen.has(parent)) break;
      seen.add(parent);
      ancestors.push(parent);
      cursor = parent;
    }
    return ancestors;
  });
  const game: MachineQueue["Service"]["game"] = Effect.fn("MachineQueue.game")(
    function* (sender, namespace, input) {
      const owner = ownerKey("game", namespace, sender.environmentId, sender.threadId);
      const released = { status: "released" as const, position: 0 };
      if (input.action === "release") {
        yield* local({ action: "release", owner, ...(input.leaseId ? { id: input.leaseId } : {}) });
        return released;
      }
      if (input.action === "renew") {
        if (!input.leaseId) return released;
        const ticket = yield* local({ action: "renew", owner, id: input.leaseId });
        return ticket.id
          ? { status: "granted" as const, position: 0, leaseId: ticket.id }
          : released;
      }
      const ancestors =
        sender.environmentId === environmentId ? yield* ancestorsOf(sender.threadId) : [];
      const request = { ...sender, title: sender.title.slice(0, 160), kind: "game" as const };
      const until = (yield* Clock.currentTimeMillis) + (input.waitMs ?? QUEUE_WAIT_MS);
      let ticket = yield* local({ action: "join", owner, request, ancestors, booted: [] });
      const id = ticket.id!;
      const wait = Effect.gen(function* () {
        while (ticket.id && ticket.position !== 0) {
          if (ticket.position === 1 && ticket.snapshot.active.length === 0) {
            const ids = yield* bootedIds;
            ticket = yield* local({
              action: "acquire",
              id,
              owner,
              request,
              ancestors,
              booted: ids,
            });
            if (!ticket.id || ticket.position === 0) return;
          }
          const left = until - (yield* Clock.currentTimeMillis);
          if (left <= 0) return;
          yield* Effect.sleep(Math.min(left, 1500));
          ticket = yield* local({ action: "join", id, owner, request, ancestors, booted: [] });
        }
      });
      // An interrupted call keeps its place: a restarting server's waits resume, and release leaves.
      yield* wait;
      if (!ticket.id) return released;
      if (ticket.position !== 0) return { status: "waiting" as const, position: ticket.position! };
      return { status: "granted" as const, position: 0, leaseId: id };
    },
  );

  const storeFor = (ready: DeviceReadiness) =>
    ready.hostId === LOCAL_DEVICE_HOST_ID ? local : remoteStore(ready);
  const lookup = (threadId: ThreadId) =>
    getThreadShell(threadId).pipe(Effect.mapError(unavailable));
  const reconcile = Effect.fn("MachineQueue.reconcile")(function* (result: Result) {
    const owner = result.snapshot.reservation;
    if (!owner?.threadId || owner.environmentId !== environmentId) return result;
    const thread = yield* lookup(owner.threadId);
    if (
      !thread ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.activeRunId !== owner.runId
    ) {
      return yield* local({ action: "end", id: owner.id });
    }
    const now = yield* Clock.currentTimeMillis;
    if (owner.untilRunEnds && owner.expiresAt - now < 120000) {
      return yield* local({ action: "refresh", id: owner.id, expiresAt: now + 300000 });
    }
    return result;
  });
  const reservation = local({ action: "admit", environmentId }).pipe(
    Effect.flatMap(reconcile),
    Effect.map((result) => result.snapshot.reservation),
  );
  const waiting = new Map<symbol, ThreadId>();
  const snapshot = Effect.gen(function* () {
    const result = yield* local({ action: "snapshot" });
    const current =
      (yield* reconcile(result)) === result
        ? result.snapshot
        : (yield* local({ action: "snapshot" })).snapshot;
    if (!waiting.size || current.reservation?.scope !== "machine") return current;
    return { ...current, waitingRuns: [...new Set(waiting.values())] };
  });
  const configureReservation = Effect.fn("MachineQueue.configureReservation")(function* (
    change: MachineReservationChange,
  ) {
    if (change.action === "clearUnreadable") {
      const result = yield* local(change);
      if (result.blocked)
        return yield* new MachineActivityError({
          reason: "The reservation changed. Refresh the machine queue.",
        });
      return undefined;
    }
    const expiresAt =
      (yield* Clock.currentTimeMillis) +
      (change.action === "end"
        ? 0
        : change.action === "reserveRun"
          ? 300000
          : change.minutes * 60000);
    const conflict = new MachineActivityError({
      reason: "The reservation changed. Refresh the machine queue.",
    });
    if (change.action === "end" || change.action === "extend") {
      const result = yield* local(
        change.action === "end" ? change : { action: "extend", id: change.id, expiresAt },
      );
      if (result.blocked) return yield* conflict;
      return result.snapshot.reservation;
    }
    if (yield* reservation) return yield* conflict;
    const thread = change.threadId ? yield* lookup(change.threadId) : null;
    if (
      change.threadId &&
      (!thread?.activeRunId ||
        thread.archivedAt ||
        thread.deletedAt ||
        (change.action === "reserveRun" && change.runId !== thread.activeRunId))
    )
      return yield* new MachineActivityError({
        reason: "Choose a running thread on this machine.",
      });
    const result = yield* local({
      action: "reserve",
      scope: change.scope,
      environmentId,
      expiresAt,
      ...(change.action === "reserveRun" ? { untilRunEnds: true } : {}),
      ...(thread?.activeRunId
        ? { threadId: thread.id, title: thread.title.slice(0, 160), runId: thread.activeRunId }
        : {}),
    });
    if (result.blocked) return yield* conflict;
    return result.snapshot.reservation;
  });
  const controlReservation: MachineQueue["Service"]["controlReservation"] = Effect.fn(
    "MachineQueue.controlReservation",
  )(function* (change, caller) {
    const denied = new MachineActivityError({
      reason:
        "Only the owning task on this host may change this reservation. Personal reservations can be changed in machine activity.",
    });
    if (caller.environmentId !== environmentId) return yield* denied;
    const thread = yield* lookup(caller.threadId);
    if (
      !thread ||
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.activeRunId !== caller.runId ||
      thread.linkOrigin ||
      (thread.delegatedFrom && thread.delegatedFrom.environmentId !== environmentId)
    )
      return yield* denied;
    const current = yield* reservation;
    if (
      !current?.threadId ||
      current.id !== change.id ||
      current.environmentId !== environmentId ||
      (current.threadId !== caller.threadId &&
        !(yield* ancestorsOf(caller.threadId)).includes(current.threadId))
    )
      return yield* denied;
    return yield* configureReservation(change);
  });
  const blocked = Effect.fn("MachineQueue.blocked")(function* (
    threadId?: ThreadId,
    ready?: DeviceReadiness,
    simulator = false,
  ) {
    const store = ready ? storeFor(ready) : local;
    const admission = { action: "admit", threadId, environmentId, simulator } as const;
    let result = yield* store(admission);
    if (
      store === local &&
      result.snapshot.reservation?.threadId &&
      (yield* reconcile(result)) !== result
    )
      result = yield* local(admission);
    const owner = result.snapshot.reservation;
    if (!threadId || !result.blocked || owner?.environmentId !== environmentId || !owner.threadId)
      return result.blocked;
    return !(yield* ancestorsOf(threadId)).includes(owner.threadId);
  });
  const hostSnapshot: MachineQueue["Service"]["hostSnapshot"] = (ready) =>
    storeFor(ready)({ action: "snapshot" }).pipe(Effect.map(({ snapshot }) => snapshot));
  const withdraw: MachineQueue["Service"]["withdraw"] = ({ threadId, device, ready }) =>
    storeFor(ready)({
      action: "leave",
      owner: ownerKey(
        "simulator",
        environmentId,
        threadId,
        device.platform === "android" ? device.name : device.id,
      ),
    }).pipe(Effect.asVoid);
  const simulatorUsers = new Map<string, number>();
  const acquireSimulator: MachineQueue["Service"]["acquireSimulator"] = Effect.fn(
    "MachineQueue.acquireSimulator",
  )(function* ({ threadId, device, ready, booted, waitMs, manual = false }) {
    const hostId = device.hostId;
    const store = storeFor(ready);
    const deviceId = device.platform === "android" ? device.name : device.id;
    const owner = ownerKey("simulator", environmentId, threadId, deviceId);
    const thread = yield* getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const request = {
      threadId,
      environmentId,
      kind: "simulator" as const,
      title: (thread?.title ?? threadId).slice(0, 160),
      deviceId,
      label: device.name,
    };
    const until = (yield* Clock.currentTimeMillis) + (waitMs ?? 20_000);
    let listing: readonly Omit<DeviceSummary, "hostId">[] = booted;
    let waited = false;
    const failed = (cause: unknown) =>
      new DeviceHostUnavailableError({ hostId, reason: unavailable().message, cause });
    const ancestors = manual ? [] : yield* ancestorsOf(threadId).pipe(Effect.mapError(failed));
    const leave = store({ action: "leave", owner }).pipe(Effect.ignore);
    const wait = Effect.gen(function* () {
      while (true) {
        const ids = listing
          .filter((d) => d.booted && !d.physical)
          .map((d) => (d.platform === "android" ? d.name : d.id));
        const result = yield* store({
          action: "acquire",
          owner,
          request,
          ancestors,
          manual,
          booted: ids,
        }).pipe(Effect.mapError(failed));
        if (result.position !== 0 && result.snapshot.simulatorLimit === 0) {
          yield* leave;
          return yield* new DeviceHostUnavailableError({
            hostId,
            reason:
              "its simulator limit is 0. Raise it from the machine's activity row to use simulators.",
          });
        }
        const id = result.id!;
        if (result.position === 0) {
          simulatorUsers.set(id, (simulatorUsers.get(id) ?? 0) + 1);
          let closed = false;
          yield* watch(
            id,
            store({ action: "renew", owner, id }).pipe(Effect.map((t) => t.id === id)),
            ready.hostId === LOCAL_DEVICE_HOST_ID ? "20 seconds" : "45 seconds",
          );
          return {
            id,
            waited,
            release: Effect.gen(function* () {
              if (closed) return;
              closed = true;
              const remaining = (simulatorUsers.get(id) ?? 1) - 1;
              if (remaining > 0) {
                simulatorUsers.set(id, remaining);
                return;
              }
              simulatorUsers.delete(id);
              watching.delete(id);
              yield* store({ action: "release", owner, id }).pipe(Effect.ignore);
            }),
          };
        }
        if ((yield* Clock.currentTimeMillis) >= until) {
          return yield* new DeviceQueuedError({
            hostId,
            deviceId: device.id,
            position: result.position!,
          });
        }
        waited = true;
        const keepPlace = store({
          action: "join",
          id,
          owner,
          request,
          ancestors,
          manual,
          booted: [],
        }).pipe(Effect.ignore, Effect.delay("20 seconds"), Effect.forever);
        listing = (yield* Effect.sleep("2 seconds").pipe(
          Effect.andThen(ready.devices.list),
          (list) => Effect.scoped(Effect.forkScoped(keepPlace).pipe(Effect.andThen(list))),
          Effect.mapError(failed),
          Effect.tapError(() => leave),
        )).devices;
      }
    });
    return yield* wait.pipe(Effect.onInterrupt(() => leave));
  });

  return MachineQueue.of({
    snapshot,
    registerWait: (threadId) => {
      const key = Symbol();
      waiting.set(key, threadId);
      return () => {
        waiting.delete(key);
      };
    },
    reservation,
    unreadableReservation: local({ action: "diagnose" }).pipe(
      Effect.map((result) => result.id ?? undefined),
    ),
    controlReservation,
    ancestorsOf,
    configureReservation,
    blocked,
    setSimulatorLimit: Effect.fn("MachineQueue.setSimulatorLimit")((limit: number) =>
      local({ action: "limit", limit }).pipe(Effect.asVoid),
    ),
    acquireSimulator,
    hostSnapshot,
    withdraw,
    game,
  });
});

export const layer = Layer.effect(
  MachineQueue,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const environmentId = yield* (yield* ServerEnvironment.ServerEnvironment).getEnvironmentId;
    const readRows = yield* makeDeviceProcessReader();
    const rows = readRows({ includeUsage: false });
    const queue = yield* makeWithHost(
      environmentId,
      projections.getThreadShell,
      rows.pipe(
        Effect.map((all) => findDevices(all).map((d) => d.id)),
        Effect.mapError(unavailable),
      ),
    );
    yield* forkParked(
      queue.reservation.pipe(
        Effect.ignore,
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.asVoid,
      ),
    );
    if ((yield* HostProcess.Platform) !== "darwin") return queue;
    const runner = yield* ProcessRunner.ProcessRunner;
    const booted = Effect.gen(function* () {
      const simulators = findDevices(yield* rows).filter((d) => d.platform === "ios");
      if (simulators.length === 0) return [];
      const output = yield* runner.run({
        command: "ps",
        args: ["-o", "pid=,etime=", "-p", simulators.map((d) => d.pid).join(",")],
        timeout: "10 seconds",
      });
      const ages = parseProcessAges(output.stdout);
      return simulators.flatMap((d) => {
        const ageMs = ages.get(d.pid);
        return ageMs === undefined ? [] : [{ id: d.id, ageMs }];
      });
    }).pipe(Effect.mapError(unavailable));
    const shutdown = (id: string) =>
      runner
        .run({ command: "xcrun", args: ["simctl", "shutdown", id], timeout: "60 seconds" })
        .pipe(
          Effect.flatMap((output) =>
            output.code === 0
              ? Effect.logWarning("Shut down a simulator booted past the simulator limit", {
                  id,
                }).pipe(Effect.as(true))
              : Effect.logWarning("Could not shut down a simulator past the simulator limit", {
                  id,
                  stderr: output.stderr,
                }).pipe(Effect.as(false)),
          ),
          Effect.orElseSucceed(() => false),
        );
    yield* forkParked(
      enforceSimulatorLimit({ snapshot: queue.snapshot, booted, shutdown }).pipe(
        Effect.ignore,
        Effect.repeat(Schedule.spaced("5 seconds")),
        Effect.asVoid,
      ),
    );
    return queue;
  }),
);
