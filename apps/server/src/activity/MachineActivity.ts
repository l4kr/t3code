import {
  LOCAL_DEVICE_HOST_ID,
  MachineActivityError,
  type MachineActivity as MachineActivitySnapshot,
  type MachineActivityDemandLevel,
  type MachineActivityDevice,
  type MachineActivityGpu,
  type MachineActivityStopDeviceInput,
  type MachineReservationChange,
  type ResourceTelemetryProcess,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ThreadProcesses } from "@t3tools/shared/ThreadProcesses";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import * as SqlClient from "effect/sql/SqlClient";
import { waitingForMachine } from "../orchestration-v2/EffectOutbox.ts";
import * as MachineQueue from "./MachineQueue.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import {
  makeDeviceProcessReader,
  deviceUsage,
  findDevices,
  simulatorPlistName,
  type FoundDevice,
} from "./deviceProcesses.ts";
import {
  buildThreadActivity,
  nvidiaSmiReportsComputeMemory,
  parseNvidiaSmiComputeApps,
  parseNvidiaSmiGpu,
  parseProcEnvironThreadId,
  parsePsCommandLines,
  parsePsEnvironmentSuffixThreadIds,
  topProcesses,
  unresolvedSharedDescendantPids,
} from "./threadActivity.ts";

export { processName } from "./threadActivity.ts";

const TOP_PROCESSES = 5;
const SNAPSHOT_CACHE_TTL = "2 seconds";
const GPU_REFRESH_INTERVAL_MS = 30_000;
const GPU_TRANSIENT_BACKOFF_MS = 60_000;
const GPU_MISSING_BACKOFF_MS = 600_000;
const GPU_STALE_MS = 90_000;
const MAX_ENV_PROBES_PER_SAMPLE = 32;
const ENV_NEGATIVE_CACHE_TTL_MS = 15_000;

export class MachineActivity extends Context.Service<
  MachineActivity,
  {
    readonly snapshot: Effect.Effect<MachineActivitySnapshot>;
    readonly configureQueue: (input: {
      simulatorLimit?: number;
      reservation?: MachineReservationChange;
    }) => Effect.Effect<void, MachineActivityError>;
    readonly stopDevice: (
      input: MachineActivityStopDeviceInput,
    ) => Effect.Effect<void, MachineActivityError>;
  }
>()("t3/activity/MachineActivity") {}

interface GpuCacheState {
  readonly gpu: MachineActivityGpu | null;
  readonly byPid: ReadonlyMap<number, number>;
  readonly updatedAt: number;
  readonly nextProbeAt: number;
  readonly refreshing: boolean;
}

const INITIAL_GPU_STATE: GpuCacheState = {
  gpu: null,
  byPid: new Map(),
  updatedAt: 0,
  nextProbeAt: 0,
  refreshing: false,
};

interface EnvProbeEntry {
  readonly threadId: string | null;
  readonly checkedAt: number;
}

const pidIdentityKey = (process: ResourceTelemetryProcess) =>
  `${process.identity.pid}:${process.identity.startTimeMs ?? 0}`;

export const make = Effect.gen(function* () {
  const telemetry = yield* ResourceTelemetry.ResourceTelemetry;
  const hostResources = yield* HostResources.HostResources;
  const devices = yield* DeviceService.DeviceService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const threadProcesses = yield* ThreadProcesses;
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const serviceScope = Option.getOrUndefined(yield* Effect.serviceOption(Scope.Scope));

  const lastLook = yield* Ref.make<{
    readonly at: number;
    readonly cpuTimeMs: ReadonlyMap<number, number>;
  }>({ at: 0, cpuTimeMs: new Map() });
  const envThreadCache = yield* Ref.make<ReadonlyMap<string, EnvProbeEntry>>(new Map());
  const demandByThread = yield* Ref.make<ReadonlyMap<string, MachineActivityDemandLevel>>(
    new Map(),
  );
  const gpuState = yield* Ref.make<GpuCacheState>(INITIAL_GPU_STATE);

  const readDeviceRows = yield* makeDeviceProcessReader();
  const readRows = (options?: Parameters<typeof readDeviceRows>[0]) =>
    readDeviceRows(options).pipe(Effect.orElseSucceed(() => []));
  const queue = Option.getOrUndefined(yield* Effect.serviceOption(MachineQueue.MachineQueue));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));

  const deviceNames = devices.state.pipe(
    Effect.map(
      (state) =>
        new Map(
          state.devices.flatMap((device) =>
            device.hostId === LOCAL_DEVICE_HOST_ID
              ? [[device.id, device.name] as const, [device.name, device.name] as const]
              : [],
          ),
        ),
    ),
  );

  const simulatorNames = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const simulatorName = Effect.fn("MachineActivity.simulatorName")(function* (device: FoundDevice) {
    const cached = yield* Ref.get(simulatorNames);
    const known = cached.get(device.id);
    if (known !== undefined) return known;
    if (fileSystem === undefined || device.directory === undefined) return undefined;
    const name = yield* fileSystem.readFileString(`${device.directory}/device.plist`).pipe(
      Effect.map(simulatorPlistName),
      Effect.orElseSucceed(() => undefined),
    );
    if (name !== undefined) {
      yield* Ref.update(simulatorNames, (all) => new Map(all).set(device.id, name));
    }
    return name;
  });

  const readDevices = Effect.fn("MachineActivity.readDevices")(function* (
    telemetryProcesses: ReadonlyArray<ResourceTelemetryProcess>,
  ) {
    const rows = yield* readRows({ telemetryProcesses });
    const now = yield* Clock.currentTimeMillis;
    const previous = yield* Ref.get(lastLook);
    const elapsedMs = previous.at === 0 ? 0 : now - previous.at;
    const names = yield* deviceNames;
    const running = findDevices(rows);
    const fileNames = yield* Effect.forEach(running, (device) =>
      device.platform === "ios" && !names.has(device.id) ? simulatorName(device) : Effect.undefined,
    );
    const found = running.map((device, index) => {
      const usage = deviceUsage(rows, device.pid, previous.cpuTimeMs, elapsedMs);
      return {
        device: {
          platform: device.platform,
          id: device.id,
          name:
            names.get(device.id) ??
            fileNames[index] ??
            (device.platform === "ios" ? "iOS Simulator" : device.id.replaceAll("_", " ")),
          pid: device.pid,
          cpuPercent: usage.cpuPercent,
          memoryBytes: usage.memoryBytes,
        } satisfies MachineActivityDevice,
        pids: usage.pids,
      };
    });
    yield* Ref.set(lastLook, {
      at: now,
      cpuTimeMs: new Map(
        rows.flatMap((row) => (row.cpuTimeMs > 0 ? [[row.pid, row.cpuTimeMs] as const] : [])),
      ),
    });
    return found;
  });

  const probeGpuOnce = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (platform === "darwin") {
      yield* Ref.set(gpuState, {
        ...INITIAL_GPU_STATE,
        nextProbeAt: Number.POSITIVE_INFINITY,
      });
      return;
    }
    const gpuQuery = yield* runner
      .run({
        command: "nvidia-smi",
        args: [
          "--query-gpu=utilization.gpu,memory.used,memory.total,driver_model.current",
          "--format=csv,noheader,nounits",
        ],
        timeout: "1500 millis",
        maxOutputBytes: 64 * 1024,
      })
      .pipe(Effect.result);
    if (gpuQuery._tag === "Failure") {
      const missingBinary = /ENOENT|not found|not recognized/i.test(gpuQuery.failure.message);
      yield* Ref.update(gpuState, (current) => ({
        ...current,
        nextProbeAt: now + (missingBinary ? GPU_MISSING_BACKOFF_MS : GPU_TRANSIENT_BACKOFF_MS),
        refreshing: false,
      }));
      return;
    }
    if (gpuQuery.success.code !== 0) {
      yield* Ref.update(gpuState, (current) => ({
        ...current,
        nextProbeAt: now + GPU_TRANSIENT_BACKOFF_MS,
        refreshing: false,
      }));
      return;
    }
    const parsedGpu = parseNvidiaSmiGpu(gpuQuery.success.stdout);
    const shouldQueryComputeApps =
      parsedGpu !== null && nvidiaSmiReportsComputeMemory(gpuQuery.success.stdout);
    const appsQuery = shouldQueryComputeApps
      ? yield* runner
          .run({
            command: "nvidia-smi",
            args: ["--query-compute-apps=pid,used_gpu_memory", "--format=csv,noheader,nounits"],
            timeout: "1500 millis",
            maxOutputBytes: 256 * 1024,
          })
          .pipe(Effect.option)
      : Option.none();
    const byPid =
      appsQuery._tag === "Some" && appsQuery.value.code === 0
        ? parseNvidiaSmiComputeApps(appsQuery.value.stdout)
        : new Map<number, number>();
    const finishedAt = yield* Clock.currentTimeMillis;
    yield* Ref.set(gpuState, {
      gpu: parsedGpu,
      byPid,
      updatedAt: finishedAt,
      nextProbeAt:
        finishedAt + (parsedGpu === null ? GPU_TRANSIENT_BACKOFF_MS : GPU_REFRESH_INTERVAL_MS),
      refreshing: false,
    });
  }).pipe(
    Effect.ensuring(
      Ref.update(gpuState, (current) =>
        current.refreshing ? { ...current, refreshing: false } : current,
      ),
    ),
  );

  const maybeRefreshGpu = Effect.gen(function* () {
    if (serviceScope === undefined || platform === "darwin") return;
    const now = yield* Clock.currentTimeMillis;
    const shouldStart = yield* Ref.modify(gpuState, (current) => {
      if (current.refreshing || now < current.nextProbeAt) {
        return [false, current] as const;
      }
      return [true, { ...current, refreshing: true }] as const;
    });
    if (shouldStart) {
      yield* probeGpuOnce.pipe(Effect.ignore, Effect.forkIn(serviceScope));
    }
  });

  const resolveSharedEnvThreads = Effect.fnUntraced(function* (
    candidates: ReadonlyArray<ResourceTelemetryProcess>,
    liveKeys: ReadonlySet<string>,
    now: number,
  ) {
    const cached = yield* Ref.get(envThreadCache);
    const nextCache = new Map<string, EnvProbeEntry>();
    for (const [key, entry] of cached) {
      if (liveKeys.has(key)) nextCache.set(key, entry);
    }

    const byPid = new Map<number, string>();
    const uncached: Array<{
      readonly process: ResourceTelemetryProcess;
      readonly checkedAt: number;
    }> = [];
    for (const process of candidates) {
      const key = pidIdentityKey(process);
      const hit = nextCache.get(key);
      if (hit !== undefined) {
        if (hit.threadId !== null) {
          byPid.set(process.identity.pid, hit.threadId);
          continue;
        }
        if (now - hit.checkedAt < ENV_NEGATIVE_CACHE_TTL_MS) {
          continue;
        }
      }
      uncached.push({ process, checkedAt: hit === undefined ? -1 : hit.checkedAt });
    }

    uncached.sort(
      (left, right) =>
        left.checkedAt - right.checkedAt || left.process.identity.pid - right.process.identity.pid,
    );
    const toProbe = uncached.slice(0, MAX_ENV_PROBES_PER_SAMPLE).map((entry) => entry.process);

    if (toProbe.length > 0) {
      if (platform === "linux" && fileSystem !== undefined) {
        const probed = yield* Effect.forEach(
          toProbe,
          (process) =>
            fileSystem.readFileString(`/proc/${process.identity.pid}/environ`).pipe(
              Effect.map((raw) => [process, parseProcEnvironThreadId(raw)] as const),
              Effect.orElseSucceed(() => [process, null] as const),
            ),
          { concurrency: 8 },
        );
        for (const [process, threadId] of probed) {
          nextCache.set(pidIdentityKey(process), { threadId, checkedAt: now });
          if (threadId !== null) {
            byPid.set(process.identity.pid, threadId);
          }
        }
      } else if (platform === "darwin") {
        const pidCsv = toProbe.map((process) => String(process.identity.pid)).join(",");
        const readPs = (withEnv: boolean) =>
          runner
            .run({
              command: "ps",
              args: [...(withEnv ? ["-E"] : []), "-ww", "-o", "pid=,command=", "-p", pidCsv],
              timeout: "2 seconds",
              maxOutputBytes: 2 * 1024 * 1024,
            })
            .pipe(
              Effect.map((result) =>
                result.code === 0 ? parsePsCommandLines(result.stdout) : new Map<number, string>(),
              ),
              Effect.orElseSucceed(() => new Map<number, string>()),
            );
        const [withEnv, argsOnly] = yield* Effect.all([readPs(true), readPs(false)], {
          concurrency: 2,
        });
        const output = parsePsEnvironmentSuffixThreadIds(withEnv, argsOnly);
        for (const process of toProbe) {
          const threadId = output.get(process.identity.pid) ?? null;
          nextCache.set(pidIdentityKey(process), { threadId, checkedAt: now });
          if (threadId !== null) {
            byPid.set(process.identity.pid, threadId);
          }
        }
      }
    }

    yield* Ref.set(envThreadCache, nextCache);
    return byPid;
  });

  const computeSnapshot: Effect.Effect<MachineActivitySnapshot> = Effect.gen(function* () {
    yield* maybeRefreshGpu;
    const [tree, resources, pressure] = yield* Effect.all(
      [
        telemetry.refresh.pipe(Effect.catch(() => telemetry.latest)),
        hostResources.read,
        Effect.sync(() => hostResources.latestPressure).pipe(
          Effect.flatMap((effect) => effect ?? Effect.undefined),
          Effect.catchDefect(() => Effect.undefined),
        ),
      ],
      { concurrency: "unbounded" },
    );
    const found = yield* readDevices(tree.processes);
    const now = yield* Clock.currentTimeMillis;
    const devicePids = new Set(found.flatMap(({ pids }) => [...pids]));
    const t3Processes = tree.processes.filter((process) => !devicePids.has(process.identity.pid));

    const { rootsByPid, sharedPids } = threadProcesses.snapshot();
    const sharedCandidates = unresolvedSharedDescendantPids({
      processes: t3Processes,
      rootsByPid,
      sharedPids,
    });
    const liveKeys = new Set(t3Processes.map(pidIdentityKey));
    const envThreadByPid = yield* resolveSharedEnvThreads(sharedCandidates, liveKeys, now);

    const currentGpu = yield* Ref.get(gpuState);
    const gpuFresh =
      currentGpu.gpu !== null &&
      currentGpu.updatedAt > 0 &&
      now - currentGpu.updatedAt <= GPU_STALE_MS;
    const activeGpu = gpuFresh ? currentGpu.gpu : null;
    const gpuMemoryByPid = gpuFresh ? currentGpu.byPid : new Map<number, number>();

    const cpuCount = Math.max(1, resources.cpuCount);
    const previousDemand = yield* Ref.get(demandByThread);
    const { threads, nextDemand } = buildThreadActivity({
      processes: t3Processes,
      platform,
      cpuCount,
      memoryTotalBytes: resources.totalMemoryBytes,
      pressure,
      gpu: activeGpu,
      gpuMemoryByPid,
      rootsByPid,
      sharedPids,
      envThreadByPid,
      previousDemand,
    });
    yield* Ref.set(demandByThread, nextDemand);

    const status = yield* (
      queue?.snapshot.pipe(Effect.orElseSucceed(() => undefined)) ?? Effect.undefined
    );
    const fallback =
      queue && !status
        ? yield* queue.reservation.pipe(
            Effect.map((knownReservation) => (knownReservation ? { knownReservation } : {})),
            Effect.catch(() =>
              queue.unreadableReservation.pipe(
                Effect.map((unreadableReservation) =>
                  unreadableReservation ? { unreadableReservation } : {},
                ),
                Effect.orElseSucceed(() => ({})),
              ),
            ),
          )
        : {};
    const waitingRuns =
      sql && status?.reservation?.scope === "machine"
        ? yield* waitingForMachine.pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orElseSucceed(() => undefined),
          )
        : undefined;
    return {
      ...(status
        ? {
            queue: {
              ...status,
              supportsReservations: true,
              ...(waitingRuns
                ? { waitingRuns: [...new Set([...waitingRuns, ...(status.waitingRuns ?? [])])] }
                : {}),
            },
          }
        : queue
          ? { queueUnavailable: true, ...fallback }
          : {}),
      cpuCount,
      memoryTotalBytes: resources.totalMemoryBytes,
      memoryAvailableBytes: resources.availableMemoryBytes,
      hostCpuPercent:
        resources.cpuUtilization === null
          ? null
          : Math.max(0, Math.min(100, Math.round(resources.cpuUtilization * 100))),
      sampledAt: now,
      ...(pressure === undefined ? {} : { pressure }),
      ...(activeGpu === null ? {} : { gpu: activeGpu }),
      t3: {
        cpuPercent: t3Processes.reduce((sum, process) => sum + process.cpuPercent, 0),
        memoryBytes: t3Processes.reduce((sum, process) => sum + process.residentBytes, 0),
      },
      threads,
      processes: topProcesses(t3Processes, platform, TOP_PROCESSES),
      devices: found.map(({ device }) => device),
    };
  }).pipe(Effect.withSpan("MachineActivity.snapshot"));

  const snapshotCache = yield* Cache.make({
    capacity: 1,
    timeToLive: SNAPSHOT_CACHE_TTL,
    lookup: (_key: "snapshot") => computeSnapshot,
  });

  const snapshot: MachineActivity["Service"]["snapshot"] = Cache.get(snapshotCache, "snapshot");

  const terminate = (pid: number) =>
    (platform === "win32"
      ? runner.run({
          command: "taskkill",
          args: ["/PID", String(pid), "/T", "/F"],
          timeout: "15 seconds",
        })
      : runner.run({ command: "kill", args: [String(pid)], timeout: "5 seconds" })
    ).pipe(
      Effect.mapError(
        (cause) =>
          new MachineActivityError({ reason: `Could not stop process ${pid}: ${cause.message}` }),
      ),
      Effect.asVoid,
    );

  const stopDevice: MachineActivity["Service"]["stopDevice"] = Effect.fn(
    "MachineActivity.stopDevice",
  )(function* (input) {
    const running = findDevices(yield* readRows({ includeUsage: false })).find(
      (device) =>
        device.pid === input.pid && device.platform === input.platform && device.id === input.id,
    );
    if (!running) {
      return yield* new MachineActivityError({
        reason: "That simulator or emulator is not running anymore.",
      });
    }
    const state = yield* devices.state;
    const known = state.devices.find(
      (device) =>
        device.hostId === LOCAL_DEVICE_HOST_ID &&
        device.platform === input.platform &&
        device.booted &&
        (device.id === input.id || device.name === input.id),
    );
    if (known) {
      const stopped = yield* devices
        .shutdown({ hostId: LOCAL_DEVICE_HOST_ID, deviceId: known.id, platform: input.platform })
        .pipe(
          Effect.as(true),
          Effect.catchCause(() => Effect.succeed(false)),
        );
      if (stopped) return;
    }
    if (input.platform === "ios") {
      const shutdown = yield* runner
        .run({ command: "xcrun", args: ["simctl", "shutdown", input.id], timeout: "60 seconds" })
        .pipe(
          Effect.map((output) => output.code === 0),
          Effect.orElseSucceed(() => false),
        );
      if (shutdown) return;
    }
    yield* terminate(input.pid);
  });

  const configureQueue: MachineActivity["Service"]["configureQueue"] = Effect.fn(
    "MachineActivity.configureQueue",
  )(function* ({ simulatorLimit, reservation }) {
    if (!queue) return yield* new MachineActivityError({ reason: "Machine queue unavailable." });
    if (simulatorLimit !== undefined && !reservation)
      yield* queue.setSimulatorLimit(simulatorLimit);
    else if (reservation && simulatorLimit === undefined)
      yield* queue.configureReservation(reservation);
    else return yield* new MachineActivityError({ reason: "Choose one queue operation." });
    yield* Cache.invalidate(snapshotCache, "snapshot");
  });

  return MachineActivity.of({ snapshot, stopDevice, configureQueue });
});

export const layer = Layer.effect(MachineActivity, make).pipe(Layer.provide(ProcessRunner.layer));
