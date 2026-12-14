import * as NodeSqlite from "node:sqlite";
import {
  DeviceHostUnavailableError,
  DeviceInUseError,
  DeviceQueuedError,
  type DeviceSummary,
  LOCAL_DEVICE_HOST_ID,
  MachineActivityError,
  MachineQueueSnapshot,
  type OrchestrationV2LinkedSender,
  type ThreadId,
  type EnvironmentId,
  type OrchestratorMcpFailure,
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
import { hostQueueScript, type QueueCommand, transact } from "./machineQueueStore.ts";

const Result = Schema.Struct({
  snapshot: MachineQueueSnapshot,
  id: Schema.NullOr(Schema.String),
  position: Schema.NullOr(Schema.Int),
});
type Result = typeof Result.Type;
type Store = (command: QueueCommand) => Effect.Effect<Result, MachineActivityError>;
type KeepAlive = (
  release: boolean,
) => Effect.Effect<boolean, MachineActivityError | OrchestratorMcpFailure>;
const decodeResult = Schema.decodeEffect(Schema.fromJsonString(Result));
// Stays under the agents' 65-minute T3 MCP tool timeout, so a queued call simply waits its turn.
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

export interface DeviceLease {
  readonly id: string;
  readonly waited: boolean;
  readonly physical: boolean;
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
    readonly setSimulatorLimit: (limit: number) => Effect.Effect<void, MachineActivityError>;
    readonly acquireDevice: (input: {
      threadId: ThreadId;
      device: DeviceSummary;
      ready: DeviceReadiness;
      booted: readonly DeviceSummary[];
      exclusive?: boolean | undefined;
      waitMs?: number | undefined;
    }) => Effect.Effect<
      DeviceLease,
      DeviceHostUnavailableError | DeviceQueuedError | DeviceInUseError
    >;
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
    readonly watchGame: (
      threadId: ThreadId,
      id: string,
      keep: KeepAlive,
    ) => Effect.Effect<void, MachineActivityError>;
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
    tick: Effect.Effect<
      boolean,
      MachineActivityError | OrchestratorMcpFailure | ProjectionStore.ProjectionStoreV2Error
    >,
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
  const watchGame: MachineQueue["Service"]["watchGame"] = Effect.fn("MachineQueue.watchGame")(
    function* (threadId, id, keep) {
      const read = getThreadShell(threadId);
      const run = (yield* read.pipe(Effect.orElseSucceed(() => null)))?.activeRunId;
      if (!run) {
        yield* keep(true).pipe(Effect.ignore);
        return yield* unavailable();
      }
      yield* watch(
        id,
        Effect.gen(function* () {
          const thread = yield* read;
          const ended =
            thread?.activeRunId !== run || thread.deletedAt !== null || thread.archivedAt !== null;
          const live = yield* keep(ended);
          return !ended && live;
        }),
      );
    },
  );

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
      const request = { ...sender, title: sender.title.slice(0, 160), kind: "game" as const };
      const until = (yield* Clock.currentTimeMillis) + (input.waitMs ?? QUEUE_WAIT_MS);
      let ticket = yield* local({ action: "join", owner, request, booted: [] });
      const id = ticket.id!;
      const wait = Effect.gen(function* () {
        while (ticket.id && ticket.position !== 0) {
          if (ticket.position === 1 && ticket.snapshot.active.length === 0) {
            const ids = yield* bootedIds;
            ticket = yield* local({ action: "acquire", id, owner, request, booted: ids });
            if (!ticket.id || ticket.position === 0) return;
          }
          const left = until - (yield* Clock.currentTimeMillis);
          if (left <= 0) return;
          yield* Effect.sleep(Math.min(left, 1500));
          ticket = yield* local({ action: "join", id, owner, request, booted: [] });
        }
      });
      yield* wait.pipe(
        Effect.onInterrupt(() => local({ action: "leave", owner, id }).pipe(Effect.ignore)),
      );
      if (!ticket.id) return released;
      if (ticket.position !== 0) return { status: "waiting" as const, position: ticket.position! };
      if (namespace === "local")
        yield* watchGame(sender.threadId, id, (release) =>
          local({ action: release ? "release" : "renew", owner, id }).pipe(
            Effect.map((t) => t.id === id),
          ),
        );
      return { status: "granted" as const, position: 0, leaseId: id };
    },
  );

  const storeFor = (ready: DeviceReadiness) =>
    ready.hostId === LOCAL_DEVICE_HOST_ID ? local : remoteStore(ready);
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
  const deviceUsers = new Map<string, number>();
  const acquireDevice: MachineQueue["Service"]["acquireDevice"] = Effect.fn(
    "MachineQueue.acquireDevice",
  )(function* ({ threadId, device, ready, booted, exclusive, waitMs }) {
    const hostId = device.hostId;
    const store = storeFor(ready);
    const { physical } = device;
    const deviceId = device.platform === "android" && !physical ? device.name : device.id;
    const kind = physical ? ("device" as const) : ("simulator" as const);
    const owner = ownerKey(kind, environmentId, threadId, deviceId);
    const thread = yield* getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    const request = {
      threadId,
      environmentId,
      kind,
      title: (thread?.title ?? threadId).slice(0, 160),
      deviceId,
      label: device.name,
    };
    const until = (yield* Clock.currentTimeMillis) + (waitMs ?? 20_000);
    let listing: readonly Omit<DeviceSummary, "hostId">[] = booted;
    let waited = false;
    const failed = (cause: unknown) =>
      new DeviceHostUnavailableError({ hostId, reason: unavailable().message, cause });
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
          booted: ids,
          ...(physical && exclusive ? { exclusive } : {}),
        }).pipe(Effect.mapError(failed));
        if (result.id === null)
          return yield* new DeviceInUseError({
            hostId,
            deviceId: device.id,
            threadIds: (result.snapshot.devices ?? []).flatMap((entry) =>
              entry.deviceId === deviceId ? [entry.threadId] : [],
            ),
          });
        const id = result.id;
        if (result.position === 0) {
          deviceUsers.set(id, (deviceUsers.get(id) ?? 0) + 1);
          let closed = false;
          yield* watch(
            id,
            store({ action: "renew", owner, id }).pipe(Effect.map((t) => t.id === id)),
            ready.hostId === LOCAL_DEVICE_HOST_ID ? "20 seconds" : "45 seconds",
          );
          return {
            id,
            waited,
            physical,
            release: Effect.gen(function* () {
              if (closed) return;
              closed = true;
              const remaining = (deviceUsers.get(id) ?? 1) - 1;
              if (remaining > 0) {
                deviceUsers.set(id, remaining);
                return;
              }
              deviceUsers.delete(id);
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
        const keepPlace = store({ action: "join", id, owner, request, booted: [] }).pipe(
          Effect.ignore,
          Effect.delay("20 seconds"),
          Effect.forever,
        );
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
    snapshot: local({ action: "snapshot" }).pipe(Effect.map((r) => r.snapshot)),
    setSimulatorLimit: Effect.fn("MachineQueue.setSimulatorLimit")((limit: number) =>
      local({ action: "limit", limit }).pipe(Effect.asVoid),
    ),
    acquireDevice,
    hostSnapshot,
    withdraw,
    game,
    watchGame,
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
