import {
  ThreadId,
  type MachineActivityDemandLevel,
  type MachineActivityGpu,
  type MachineActivityPressure,
  type MachineActivityProcess,
  type MachineActivityResourceKind,
  type MachineActivityThread,
  type MachineActivityThreadSource,
  type ResourceTelemetryProcess,
} from "@t3tools/contracts";
import type { ThreadProcessRoot } from "@t3tools/shared/ThreadProcesses";

const TOP_THREAD_PROCESSES = 3;
const MAX_REPORTED_THREADS = 20;
const START_TIME_SKEW_MS = 2_000;
const GiB = 1024 ** 3;
const EXIT_HYSTERESIS_RATIO = 0.65;

const DEMAND_RANK: Record<MachineActivityDemandLevel, number> = {
  low: 0,
  moderate: 1,
  high: 2,
};

const AGENT_THREAD_ENV = "T3CODE_THREAD_ID";
const AGENT_THREAD_ENV_PATTERN = new RegExp(`(?:^|\\s)${AGENT_THREAD_ENV}=(\\S+)`);

export function processName(process: ResourceTelemetryProcess, platform: NodeJS.Platform): string {
  const command = process.command ?? "";
  const executable =
    platform === "linux" ? (/^\S+/.exec(command.trim())?.[0].split("/").pop() ?? "") : "";
  return (
    (executable || process.name)
      .replace(/\.exe$/i, "")
      .replace(/\s+Helper(?:\s+\([^)]*\))?$/, "")
      .trim() || "process"
  );
}

export function topProcesses(
  processes: ReadonlyArray<ResourceTelemetryProcess>,
  platform: NodeJS.Platform,
  limit: number,
): ReadonlyArray<MachineActivityProcess> {
  const groups = new Map<string, { count: number; cpuPercent: number; memoryBytes: number }>();
  for (const process of processes) {
    const name = processName(process, platform);
    const group = groups.get(name) ?? { count: 0, cpuPercent: 0, memoryBytes: 0 };
    groups.set(name, {
      count: group.count + 1,
      cpuPercent: group.cpuPercent + process.cpuPercent,
      memoryBytes: group.memoryBytes + process.residentBytes,
    });
  }
  return [...groups.entries()]
    .map(([name, group]) => ({ name, ...group }))
    .toSorted((a, b) => b.cpuPercent - a.cpuPercent || b.memoryBytes - a.memoryBytes)
    .slice(0, limit);
}

function isAttributableProcess(process: ResourceTelemetryProcess): boolean {
  const category = process.category;
  if (
    category === "server" ||
    category === "resource-monitor" ||
    (category !== undefined && category.startsWith("electron-"))
  ) {
    return false;
  }
  return true;
}

function parentValid(
  child: ResourceTelemetryProcess,
  parent: ResourceTelemetryProcess | undefined,
): parent is ResourceTelemetryProcess {
  if (parent === undefined || parent.identity.pid === child.identity.pid) return false;
  const parentStart = parent.identity.startTimeMs ?? 0;
  const childStart = child.identity.startTimeMs ?? 0;
  if (parentStart > 0 && childStart > 0 && parentStart > childStart + START_TIME_SKEW_MS) {
    return false;
  }
  return true;
}

export function parseProcEnvironThreadId(raw: string): string | null {
  const prefix = `${AGENT_THREAD_ENV}=`;
  const value = raw
    .split("\0")
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
  return value && value.length > 0 ? value : null;
}

export function parsePsCommandLines(raw: string): ReadonlyMap<number, string> {
  const result = new Map<number, string>();
  for (const line of raw.split("\n")) {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    if (Number.isInteger(pid) && pid > 0) {
      result.set(pid, match[2] ?? "");
    }
  }
  return result;
}

export function parsePsEnvironmentSuffixThreadIds(
  withEnvironment: ReadonlyMap<number, string>,
  argumentsOnly: ReadonlyMap<number, string>,
): ReadonlyMap<number, string> {
  const result = new Map<number, string>();
  for (const [pid, line] of withEnvironment) {
    const commandLine = argumentsOnly.get(pid);
    if (commandLine === undefined || !line.startsWith(commandLine)) continue;
    const suffix = line.slice(commandLine.length);
    const threadId = AGENT_THREAD_ENV_PATTERN.exec(suffix)?.[1]?.trim();
    if (threadId) {
      result.set(pid, threadId);
    }
  }
  return result;
}

export function parseNvidiaSmiGpu(stdout: string): MachineActivityGpu | null {
  let maxUtilization: number | null = null;
  let memoryUsedBytes = 0;
  let memoryTotalBytes = 0;
  let found = false;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 3) continue;
    const util = Number(parts[0]);
    const usedMiB = Number(parts[1]);
    const totalMiB = Number(parts[2]);
    if (!Number.isFinite(usedMiB) || !Number.isFinite(totalMiB) || totalMiB <= 0) continue;
    found = true;
    if (Number.isFinite(util)) {
      maxUtilization = maxUtilization === null ? util : Math.max(maxUtilization, util);
    }
    memoryUsedBytes += Math.max(0, Math.round(usedMiB * 1024 * 1024));
    memoryTotalBytes += Math.max(0, Math.round(totalMiB * 1024 * 1024));
  }
  if (!found) return null;
  return {
    utilizationPercent:
      maxUtilization === null ? null : Math.max(0, Math.min(100, Math.round(maxUtilization))),
    memoryUsedBytes,
    memoryTotalBytes,
  };
}

export function nvidiaSmiReportsComputeMemory(stdout: string): boolean {
  let found = false;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 3) continue;
    const usedMiB = Number(parts[1]);
    const totalMiB = Number(parts[2]);
    if (!Number.isFinite(usedMiB) || !Number.isFinite(totalMiB) || totalMiB <= 0) continue;
    found = true;
    if ((parts[3] ?? "").toUpperCase() !== "WDDM") return true;
  }
  return !found;
}

export function parseNvidiaSmiComputeApps(stdout: string): ReadonlyMap<number, number> {
  const byPid = new Map<number, number>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const usedMiB = Number(parts[1]);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isFinite(usedMiB) || usedMiB <= 0) continue;
    const bytes = Math.round(usedMiB * 1024 * 1024);
    byPid.set(pid, (byPid.get(pid) ?? 0) + bytes);
  }
  return byPid;
}

export function unresolvedSharedDescendantPids(input: {
  readonly processes: ReadonlyArray<ResourceTelemetryProcess>;
  readonly rootsByPid: ReadonlyMap<number, ThreadProcessRoot>;
  readonly sharedPids: ReadonlySet<number>;
}): ReadonlyArray<ResourceTelemetryProcess> {
  if (input.sharedPids.size === 0) return [];
  const byPid = new Map(input.processes.map((process) => [process.identity.pid, process] as const));
  const result: Array<ResourceTelemetryProcess> = [];
  for (const process of input.processes) {
    if (!isAttributableProcess(process)) continue;
    if (input.sharedPids.has(process.identity.pid)) continue;
    let current: ResourceTelemetryProcess | undefined = process;
    const visited = new Set<number>();
    let matchedRoot = false;
    let underShared = false;
    while (current !== undefined && !visited.has(current.identity.pid)) {
      visited.add(current.identity.pid);
      if (input.rootsByPid.has(current.identity.pid)) {
        matchedRoot = true;
        break;
      }
      if (input.sharedPids.has(current.identity.pid)) {
        underShared = true;
        break;
      }
      const parent = byPid.get(current.ppid);
      current = parentValid(current, parent) ? parent : undefined;
    }
    if (!matchedRoot && underShared) {
      result.push(process);
    }
  }
  return result;
}

export function gradeThreadDemand(input: {
  readonly cpuPercent: number;
  readonly cpuCount: number;
  readonly memoryBytes: number;
  readonly memoryTotalBytes: number;
  readonly gpuMemoryBytes: number;
  readonly gpuTotalBytes: number;
  readonly pressure: MachineActivityPressure | undefined;
  readonly previous: MachineActivityDemandLevel | undefined;
}): {
  readonly demand: MachineActivityDemandLevel;
  readonly dominantResource: MachineActivityResourceKind;
} {
  const cpuShare = input.cpuPercent / Math.max(1, input.cpuCount);
  const memoryShare = input.memoryTotalBytes > 0 ? input.memoryBytes / input.memoryTotalBytes : 0;
  const gpuShare = input.gpuTotalBytes > 0 ? input.gpuMemoryBytes / input.gpuTotalBytes : 0;
  const previousRank = input.previous === undefined ? 0 : DEMAND_RANK[input.previous];
  const factor = (level: MachineActivityDemandLevel) =>
    previousRank >= DEMAND_RANK[level] ? EXIT_HYSTERESIS_RATIO : 1;

  const highFactor = factor("high");
  const isHigh =
    cpuShare >= 35 * highFactor ||
    memoryShare >= 0.18 * highFactor ||
    input.memoryBytes >= 4 * GiB * highFactor ||
    gpuShare >= 0.6 * highFactor ||
    input.gpuMemoryBytes >= 8 * GiB * highFactor ||
    (input.pressure?.memory === "severe" && memoryShare >= 0.08 * highFactor) ||
    (input.pressure?.cpu === "severe" && cpuShare >= 15 * highFactor);

  const moderateFactor = factor("moderate");
  const isModerate =
    isHigh ||
    cpuShare >= 12 * moderateFactor ||
    input.cpuPercent >= 85 * moderateFactor ||
    memoryShare >= 0.08 * moderateFactor ||
    input.memoryBytes >= 1.5 * GiB * moderateFactor ||
    gpuShare >= 0.3 * moderateFactor ||
    input.gpuMemoryBytes >= 4 * GiB * moderateFactor ||
    (input.pressure?.memory === "elevated" && memoryShare >= 0.05 * moderateFactor) ||
    (input.pressure?.cpu === "elevated" && cpuShare >= 10 * moderateFactor);

  const demand: MachineActivityDemandLevel = isHigh ? "high" : isModerate ? "moderate" : "low";

  const cpuScore = Math.max(cpuShare / 35, input.cpuPercent / 150);
  const memoryScore = Math.max(memoryShare / 0.18, input.memoryBytes / (4 * GiB));
  const gpuScore = Math.max(gpuShare / 0.6, input.gpuMemoryBytes / (8 * GiB));

  let dominantResource: MachineActivityResourceKind = "cpu";
  if (memoryScore > cpuScore && memoryScore >= gpuScore) {
    dominantResource = "memory";
  } else if (
    gpuScore > cpuScore &&
    gpuScore > memoryScore &&
    input.gpuMemoryBytes >= 256 * 1024 * 1024
  ) {
    dominantResource = "gpu";
  } else if (cpuScore === 0 && input.memoryBytes > 0) {
    dominantResource = "memory";
  }

  return { demand, dominantResource };
}

interface ResolvedOwner {
  readonly threadId: string;
  readonly source: MachineActivityThreadSource;
}

export function buildThreadActivity(input: {
  readonly processes: ReadonlyArray<ResourceTelemetryProcess>;
  readonly platform: NodeJS.Platform;
  readonly cpuCount: number;
  readonly memoryTotalBytes: number;
  readonly pressure: MachineActivityPressure | undefined;
  readonly gpu: MachineActivityGpu | null;
  readonly gpuMemoryByPid: ReadonlyMap<number, number>;
  readonly rootsByPid: ReadonlyMap<number, ThreadProcessRoot>;
  readonly sharedPids: ReadonlySet<number>;
  readonly envThreadByPid: ReadonlyMap<number, string>;
  readonly previousDemand: ReadonlyMap<string, MachineActivityDemandLevel>;
}): {
  readonly threads: ReadonlyArray<MachineActivityThread>;
  readonly nextDemand: ReadonlyMap<string, MachineActivityDemandLevel>;
} {
  const byPid = new Map(input.processes.map((process) => [process.identity.pid, process] as const));
  const memo = new Map<number, ResolvedOwner | null>();

  const resolveOwner = (process: ResourceTelemetryProcess): ResolvedOwner | null => {
    const cached = memo.get(process.identity.pid);
    if (cached !== undefined) return cached;
    if (!isAttributableProcess(process) || input.sharedPids.has(process.identity.pid)) {
      memo.set(process.identity.pid, null);
      return null;
    }

    const trail: Array<number> = [];
    let current: ResourceTelemetryProcess | undefined = process;
    const visited = new Set<number>();
    let resolved: ResolvedOwner | null = null;

    while (current !== undefined && !visited.has(current.identity.pid)) {
      const pid = current.identity.pid;
      const already = memo.get(pid);
      if (already !== undefined) {
        resolved = already;
        break;
      }
      visited.add(pid);
      trail.push(pid);

      const direct = input.rootsByPid.get(pid);
      if (direct !== undefined) {
        resolved = { threadId: direct.threadId, source: direct.source };
        break;
      }
      if (input.sharedPids.has(pid)) {
        resolved = null;
        break;
      }
      const fromEnv = input.envThreadByPid.get(pid);
      if (fromEnv !== undefined) {
        resolved = { threadId: fromEnv, source: "agent" };
        break;
      }
      const parent = byPid.get(current.ppid);
      current = parentValid(current, parent) ? parent : undefined;
    }

    for (const pid of trail) {
      memo.set(pid, resolved);
    }
    return resolved;
  };

  const buckets = new Map<
    string,
    {
      cpuPercent: number;
      memoryBytes: number;
      gpuMemoryBytes: number;
      sources: Set<MachineActivityThreadSource>;
      processes: Array<ResourceTelemetryProcess>;
    }
  >();

  for (const process of input.processes) {
    const owner = resolveOwner(process);
    if (owner === null) continue;
    let bucket = buckets.get(owner.threadId);
    if (bucket === undefined) {
      bucket = {
        cpuPercent: 0,
        memoryBytes: 0,
        gpuMemoryBytes: 0,
        sources: new Set(),
        processes: [],
      };
      buckets.set(owner.threadId, bucket);
    }
    bucket.cpuPercent += process.cpuPercent;
    bucket.memoryBytes += process.residentBytes;
    bucket.gpuMemoryBytes += input.gpuMemoryByPid.get(process.identity.pid) ?? 0;
    bucket.sources.add(owner.source);
    bucket.processes.push(process);
  }

  const nextDemand = new Map<string, MachineActivityDemandLevel>();
  const gpuTotalBytes = input.gpu?.memoryTotalBytes ?? 0;

  const threads: Array<MachineActivityThread> = [];
  for (const [threadId, bucket] of buckets) {
    const graded = gradeThreadDemand({
      cpuPercent: bucket.cpuPercent,
      cpuCount: input.cpuCount,
      memoryBytes: bucket.memoryBytes,
      memoryTotalBytes: input.memoryTotalBytes,
      gpuMemoryBytes: bucket.gpuMemoryBytes,
      gpuTotalBytes,
      pressure: input.pressure,
      previous: input.previousDemand.get(threadId),
    });
    nextDemand.set(threadId, graded.demand);
    const sources: Array<MachineActivityThreadSource> = [];
    if (bucket.sources.has("agent")) sources.push("agent");
    if (bucket.sources.has("terminal")) sources.push("terminal");
    threads.push({
      threadId: ThreadId.make(threadId),
      cpuPercent: bucket.cpuPercent,
      memoryBytes: bucket.memoryBytes,
      ...(bucket.gpuMemoryBytes > 0 ? { gpuMemoryBytes: bucket.gpuMemoryBytes } : {}),
      processCount: bucket.processes.length,
      sources,
      demand: graded.demand,
      dominantResource: graded.dominantResource,
      topProcesses: topProcesses(bucket.processes, input.platform, TOP_THREAD_PROCESSES),
    });
  }

  const score = (thread: MachineActivityThread) => {
    const cpuShare = thread.cpuPercent / Math.max(1, input.cpuCount);
    const memShare =
      input.memoryTotalBytes > 0 ? (thread.memoryBytes / input.memoryTotalBytes) * 100 : 0;
    return cpuShare * 2 + memShare;
  };

  threads.sort(
    (left, right) =>
      DEMAND_RANK[right.demand] - DEMAND_RANK[left.demand] ||
      score(right) - score(left) ||
      right.memoryBytes - left.memoryBytes,
  );

  return {
    threads: threads.slice(0, MAX_REPORTED_THREADS),
    nextDemand,
  };
}
