import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";
import { formatBytes } from "@t3tools/shared/formatBytes";
import {
  type EnvironmentId,
  type MachineActivity,
  type MachineQueueSnapshot,
  type MachineReservationChange,
  type MachineActivityDemandLevel,
  type MachineActivityPressure,
  type MachineActivityProcess,
  type MachineActivityResourceKind,
  type MachineActivityThread,
  type MachineActivityThreadSource,
  OrchestrationV2ForceStopThreadError,
  type RunId,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { ThreadRunSummary } from "./models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  environmentSessionGenerationAtom,
  squashAtomCommandFailure,
} from "./runtime.ts";

const MACHINE_ACTIVITY_REFRESH_MS = 10_000;
const THREAD_ATOM_IDLE_TTL_MS = 5 * 60_000;
const MiB = 1024 * 1024;
const GiB = 1024 ** 3;

export interface ThreadResourceDemand {
  readonly demand: MachineActivityDemandLevel;
  readonly dominantResource: MachineActivityResourceKind;
  readonly cpuShare: number;
  readonly memoryBytes: number;
  readonly gpuMemoryBytes: number | null;
  readonly processCount: number;
  readonly sources: ReadonlyArray<MachineActivityThreadSource>;
}

export interface ThreadMachineActivity {
  readonly thread: MachineActivityThread;
  readonly cpuCount: number;
  readonly memoryTotalBytes: number;
  readonly pressure: MachineActivityPressure | undefined;
  readonly sampledAt: number | undefined;
}

interface IndexedEnvironmentActivity {
  readonly cpuCount: number;
  readonly memoryTotalBytes: number;
  readonly pressure: MachineActivityPressure | undefined;
  readonly sampledAt: number | undefined;
  readonly threadsById: ReadonlyMap<string, MachineActivityThread>;
}

export function threadActivityKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return `${environmentId}\u0000${threadId}`;
}

function splitThreadActivityKey(key: string): readonly [string, string] {
  const index = key.indexOf("\u0000");
  return [key.slice(0, index), key.slice(index + 1)] as const;
}

function coarseCpuShare(cpuPercent: number, cpuCount: number): number {
  return Math.min(100, Math.max(0, Math.round(cpuPercent / Math.max(1, cpuCount))));
}

function coarseMemoryBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  const step = bytes >= GiB ? 128 * MiB : 64 * MiB;
  return Math.round(bytes / step) * step;
}

export function forceStopRunId(
  shell:
    | {
        readonly runtime?: { readonly activeRunId?: RunId | null } | null | undefined;
        readonly latestRun?: Pick<ThreadRunSummary, "runId" | "status"> | null | undefined;
      }
    | null
    | undefined,
): RunId | undefined {
  if (shell?.runtime?.activeRunId != null) return shell.runtime.activeRunId;
  return shell?.latestRun == null || shell.latestRun.status === "queued"
    ? undefined
    : shell.latestRun.runId;
}

const isForceStopThreadError = Schema.is(OrchestrationV2ForceStopThreadError);

export function isForceStopSuperseded(result: { readonly cause: Cause.Cause<unknown> }): boolean {
  const error = squashAtomCommandFailure(result);
  return isForceStopThreadError(error) && error.reason === "superseded";
}

export function processSummary(
  processes: ReadonlyArray<Pick<MachineActivityProcess, "name" | "count">>,
): string {
  return processes
    .map((process) => (process.count > 1 ? `${process.name} ×${process.count}` : process.name))
    .join(", ");
}

export function machineSignals(activity: MachineActivity, resolve: M) {
  const pressure = activity.pressure;
  if (!pressure) return [];
  const labels = {
    cpu: msg("CPU contention"),
    io: msg("Disk wait"),
    memory: msg("Memory pressure"),
    disk: msg("Low storage"),
  };
  return (["cpu", "io", "memory", "disk"] as const)
    .filter((key) => pressure[key] !== "none")
    .map((key) => ({ key, label: resolve(labels[key]), severe: pressure[key] === "severe" }))
    .sort((a, b) => Number(b.severe) - Number(a.severe));
}

export function machineReadout(activity: MachineActivity, resolve: M) {
  const unknown = resolve(msg("Unknown"));
  const cpu = activity.hostCpuPercent;
  const gpu = activity.gpu;
  const waiting = activity.queue
    ? activity.queue.waiting.length + (activity.queue.waitingRuns?.length ?? 0)
    : null;
  const used =
    activity.memoryAvailableBytes === undefined
      ? null
      : Math.max(0, activity.memoryTotalBytes - activity.memoryAvailableBytes);
  const resources = [
    resolve(msg("CPU")) + " " + (cpu == null ? unknown : Math.round(cpu) + "%"),
    resolve(msg("Memory")) +
      " " +
      (used == null ? unknown : formatBytes(used) + " / " + formatBytes(activity.memoryTotalBytes)),
    resolve(msg("GPU")) +
      " " +
      (!gpu
        ? unknown
        : (gpu.utilizationPercent == null ? "" : Math.round(gpu.utilizationPercent) + "% ") +
          formatBytes(gpu.memoryUsedBytes)),
  ];
  const sample =
    activity.sampledAt === undefined
      ? unknown
      : DateTime.formatLocal(DateTime.makeUnsafe(activity.sampledAt), { timeStyle: "medium" });
  return [
    resources.join(" · "),
    machineSignals(activity, resolve)
      .map((signal) => signal.label)
      .join(" · "),
    [resolve(msg("Waiting")) + " " + (waiting ?? unknown), sample].join(" · "),
    processSummary(activity.processes.slice(0, 3)),
  ]
    .filter(Boolean)
    .join("\n");
}

function sameSources(
  left: ReadonlyArray<MachineActivityThreadSource>,
  right: ReadonlyArray<MachineActivityThreadSource>,
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function sameThreadDemand(
  left: ThreadResourceDemand | null,
  right: ThreadResourceDemand | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.demand === right.demand &&
    left.dominantResource === right.dominantResource &&
    left.cpuShare === right.cpuShare &&
    left.memoryBytes === right.memoryBytes &&
    left.gpuMemoryBytes === right.gpuMemoryBytes &&
    left.processCount === right.processCount &&
    sameSources(left.sources, right.sources)
  );
}

function sameThreadActivity(
  left: ThreadMachineActivity | null,
  right: ThreadMachineActivity | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (
    left.cpuCount !== right.cpuCount ||
    left.memoryTotalBytes !== right.memoryTotalBytes ||
    left.pressure?.cpu !== right.pressure?.cpu ||
    left.pressure?.memory !== right.pressure?.memory ||
    left.pressure?.io !== right.pressure?.io ||
    left.pressure?.disk !== right.pressure?.disk
  ) {
    return false;
  }
  const a = left.thread;
  const b = right.thread;
  if (
    a.threadId !== b.threadId ||
    a.demand !== b.demand ||
    a.dominantResource !== b.dominantResource ||
    Math.round(a.cpuPercent) !== Math.round(b.cpuPercent) ||
    Math.round(a.memoryBytes / MiB) !== Math.round(b.memoryBytes / MiB) ||
    (a.gpuMemoryBytes ?? 0) !== (b.gpuMemoryBytes ?? 0) ||
    a.processCount !== b.processCount ||
    !sameSources(a.sources, b.sources) ||
    a.topProcesses.length !== b.topProcesses.length
  ) {
    return false;
  }
  for (let index = 0; index < a.topProcesses.length; index++) {
    const leftProcess = a.topProcesses[index]!;
    const rightProcess = b.topProcesses[index]!;
    if (
      leftProcess.name !== rightProcess.name ||
      leftProcess.count !== rightProcess.count ||
      Math.round(leftProcess.cpuPercent) !== Math.round(rightProcess.cpuPercent) ||
      Math.round(leftProcess.memoryBytes / MiB) !== Math.round(rightProcess.memoryBytes / MiB)
    ) {
      return false;
    }
  }
  return true;
}

function indexEnvironmentActivity(activity: MachineActivity): IndexedEnvironmentActivity {
  const threadsById = new Map<string, MachineActivityThread>();
  for (const thread of activity.threads ?? []) {
    threadsById.set(thread.threadId, thread);
  }
  return {
    cpuCount: activity.cpuCount,
    memoryTotalBytes: activity.memoryTotalBytes,
    pressure: activity.pressure,
    sampledAt: activity.sampledAt,
    threadsById,
  };
}

export function createMachineActivityEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const indexedByEnvironmentAtom = Atom.make<ReadonlyMap<string, IndexedEnvironmentActivity>>(
    new Map(),
  );

  const setEnvironment = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    value: MachineActivity,
  ) => {
    const current = registry.get(indexedByEnvironmentAtom);
    const next = new Map(current);
    next.set(environmentId, indexEnvironmentActivity(value));
    registry.set(indexedByEnvironmentAtom, next);
  };

  const clearEnvironment = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
    try {
      const current = registry.get(indexedByEnvironmentAtom);
      if (!current.has(environmentId)) return;
      const next = new Map(current);
      next.delete(environmentId);
      registry.set(indexedByEnvironmentAtom, next);
    } catch {}
  };

  const baseSnapshot = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:machine-activity",
    tag: WS_METHODS.serverGetMachineActivity,
    staleTimeMs: MACHINE_ACTIVITY_REFRESH_MS - 1_000,
    refreshIntervalMs: MACHINE_ACTIVITY_REFRESH_MS,
  });

  const snapshotByEnvironment = Atom.family((environmentId: EnvironmentId) => {
    const base = baseSnapshot({ environmentId, input: {} });
    type SnapshotResult = typeof base extends Atom.Atom<infer R> ? R : never;
    const sessionGeneration = environmentSessionGenerationAtom(runtime, environmentId);
    return Atom.transform(
      base,
      (get): SnapshotResult => {
        let currentGeneration = get.once(sessionGeneration);
        let awaitingFresh = true;
        let mounted = false;
        let initialResult = AsyncResult.initial(true) as SnapshotResult;

        const apply = (result: SnapshotResult): SnapshotResult => {
          if (awaitingFresh) {
            if (AsyncResult.isInitial(result) || result.waiting) {
              clearEnvironment(get.registry, environmentId);
              return AsyncResult.initial(true) as SnapshotResult;
            }
            awaitingFresh = false;
          }
          if (AsyncResult.isFailure(result)) {
            clearEnvironment(get.registry, environmentId);
            return AsyncResult.failure(result.cause) as SnapshotResult;
          }
          if (AsyncResult.isSuccess(result)) {
            setEnvironment(get.registry, environmentId, result.value);
            return result;
          }
          clearEnvironment(get.registry, environmentId);
          return result;
        };

        get.addFinalizer(() => {
          clearEnvironment(get.registry, environmentId);
        });

        get.subscribe(sessionGeneration, (generation) => {
          if (generation === currentGeneration) return;
          const hadSession = currentGeneration > 0;
          currentGeneration = generation;
          if (hadSession) {
            awaitingFresh = true;
            Atom.batch(() => {
              clearEnvironment(get.registry, environmentId);
              get.setSelf(AsyncResult.initial(true) as SnapshotResult);
            });
          }
        });

        get.subscribe(base, (result) => {
          const next = apply(result);
          if (mounted) {
            get.setSelf(next);
          } else {
            initialResult = next;
          }
        });

        clearEnvironment(get.registry, environmentId);
        const initial = get.once(base);
        if (!AsyncResult.isInitial(initial) && !initial.waiting) {
          get.refresh(base);
        }
        mounted = true;
        return initialResult;
      },
      { initialValueTarget: base },
    ).pipe(Atom.setIdleTTL(0));
  });

  const snapshot = (target: Parameters<typeof baseSnapshot>[0]) =>
    snapshotByEnvironment(target.environmentId);

  const stopDevice = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:machine-activity:stop-device",
    tag: WS_METHODS.serverStopMachineDevice,
  });

  const configureQueue = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:machine-activity:configure-queue",
    tag: WS_METHODS.serverConfigureMachineQueue,
  });

  const threadDemand = Atom.family((key: string) => {
    const [environmentId, threadId] = splitThreadActivityKey(key);
    return Atom.make((get): ThreadResourceDemand | null => {
      const env = get(indexedByEnvironmentAtom).get(environmentId);
      const thread = env?.threadsById.get(threadId);
      if (env === undefined || thread === undefined || thread.demand === "low") {
        return null;
      }
      return {
        demand: thread.demand,
        dominantResource: thread.dominantResource,
        cpuShare: coarseCpuShare(thread.cpuPercent, env.cpuCount),
        memoryBytes: coarseMemoryBytes(thread.memoryBytes),
        gpuMemoryBytes:
          thread.gpuMemoryBytes === undefined ? null : coarseMemoryBytes(thread.gpuMemoryBytes),
        processCount: thread.processCount,
        sources: thread.sources,
      };
    }).pipe(Atom.withEquality(sameThreadDemand), Atom.setIdleTTL(THREAD_ATOM_IDLE_TTL_MS));
  });

  const threadActivity = Atom.family((key: string) => {
    const [environmentId, threadId] = splitThreadActivityKey(key);
    return Atom.make((get): ThreadMachineActivity | null => {
      const env = get(indexedByEnvironmentAtom).get(environmentId);
      const thread = env?.threadsById.get(threadId);
      if (env === undefined || thread === undefined) return null;
      return {
        thread,
        cpuCount: env.cpuCount,
        memoryTotalBytes: env.memoryTotalBytes,
        pressure: env.pressure,
        sampledAt: env.sampledAt,
      };
    }).pipe(Atom.withEquality(sameThreadActivity), Atom.setIdleTTL(THREAD_ATOM_IDLE_TTL_MS));
  });

  return {
    snapshot,
    stopDevice,
    configureQueue,
    threadDemand,
    threadActivity,
    clearEnvironment,
  };
}

export function reservationQueue(
  activity:
    | Pick<
        MachineActivity,
        "queue" | "queueUnavailable" | "knownReservation" | "unreadableReservation"
      >
    | null
    | undefined,
) {
  if (activity?.queueUnavailable && activity.unreadableReservation)
    return {
      unreadableReservation: activity.unreadableReservation,
      reservation: undefined,
      supportsReservations: true,
    };
  if (activity?.queueUnavailable)
    return activity.knownReservation
      ? { reservation: activity.knownReservation, supportsReservations: true }
      : ("unknown" as const);
  return activity?.queue?.supportsReservations ? activity.queue : undefined;
}

export function reservationActions(
  queue:
    | MachineQueueSnapshot
    | Required<Pick<MachineQueueSnapshot, "supportsReservations" | "reservation">>
    | {
        readonly unreadableReservation: string;
        readonly supportsReservations: boolean;
        readonly reservation: undefined;
      }
    | undefined,
): ReadonlyArray<{ title: string; input: MachineReservationChange }> {
  if (!queue?.supportsReservations) return [];
  if ("unreadableReservation" in queue)
    return [
      {
        title: msg("End reservation"),
        input: { action: "clearUnreadable", id: queue.unreadableReservation },
      },
    ];
  const hold = queue.reservation;
  if (hold?.untilRunEnds)
    return [{ title: msg("End reservation"), input: { action: "end", id: hold.id } }];
  return hold
    ? [
        { title: msg("Extend by one hour"), input: { action: "extend", id: hold.id, minutes: 60 } },
        { title: msg("End reservation"), input: { action: "end", id: hold.id } },
      ]
    : [
        {
          title: msg("Reserve for one hour"),
          input: { action: "reserve", scope: "machine", minutes: 60 },
        },
        {
          title: msg("Hold simulators for one hour"),
          input: { action: "reserve", scope: "simulators", minutes: 60 },
        },
      ];
}
