import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ProcessRunner from "../processRunner.ts";
import { NativeTelemetryClient } from "../resourceTelemetry/NativeTelemetryClient.ts";
import type {
  DevicePlatform,
  ResourceMonitorProcessTableEntry,
  ResourceTelemetryProcess,
} from "@t3tools/contracts";

export interface ProcessRow {
  readonly pid: number;
  readonly ppid: number;
  readonly cpuTimeMs: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly command: string;
}

export interface FoundDevice {
  readonly platform: DevicePlatform;
  readonly id: string;
  readonly pid: number;
  readonly directory?: string;
}

export const PS_ARGS = ["-axo", "pid=,ppid=,time=,%cpu=,rss=,command="] as const;

export const WINDOWS_EMULATOR_SCRIPT = [
  "Get-CimInstance Win32_Process -Filter \"Name LIKE 'qemu-system%'\" | ForEach-Object {",
  '  "$($_.ProcessId)`t$($_.ParentProcessId)`t$([int64](($_.KernelModeTime + $_.UserModeTime) / 10000))`t$($_.WorkingSetSize)`t$($_.CommandLine)"',
  "}",
].join("\n");

function parseCpuTime(value: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(value);
  if (!match) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return Math.round(
    (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000,
  );
}

export function parsePsTable(stdout: string): ReadonlyArray<ProcessRow> {
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) return [];
    const cpuTimeMs = parseCpuTime(match[3] ?? "");
    if (cpuTimeMs === undefined) return [];
    return [
      {
        pid: Number(match[1]),
        ppid: Number(match[2]),
        cpuTimeMs,
        cpuPercent: Number(match[4]),
        memoryBytes: Number(match[5]) * 1024,
        command: (match[6] ?? "").trim(),
      },
    ];
  });
}

export function parseWindowsProcessTable(stdout: string): ReadonlyArray<ProcessRow> {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [pid, ppid, cpuTimeMs, memoryBytes, ...command] = line.split("\t");
    if (!pid || !/^\d+$/.test(pid)) return [];
    return [
      {
        pid: Number(pid),
        ppid: Number(ppid ?? 0),
        cpuTimeMs: Number(cpuTimeMs ?? 0),
        cpuPercent: 0,
        memoryBytes: Number(memoryBytes ?? 0),
        command: command.join("\t").trim(),
      },
    ];
  });
}

const SIMULATOR =
  /(?:^|\/)launchd_sim\s+(.*\/Devices\/([0-9A-Fa-f]{8}-(?:[0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}))\//;
const EMULATOR = /(?:^|[\\/"])qemu-system-[\w.-]+?(?:\.exe)?"?(?:\s|$)/i;

export function findDevices(rows: ReadonlyArray<ProcessRow>): ReadonlyArray<FoundDevice> {
  return rows.flatMap((row): ReadonlyArray<FoundDevice> => {
    const simulator = SIMULATOR.exec(row.command);
    if (simulator?.[1] && simulator[2]) {
      return [{ platform: "ios", id: simulator[2], pid: row.pid, directory: simulator[1] }];
    }
    if (!EMULATOR.test(row.command)) return [];
    const avd = /(?:^|\s)(?:-avd\s+|@)("?)([^\s"]+)\1/.exec(row.command)?.[2];
    return [{ platform: "android", id: avd ?? String(row.pid), pid: row.pid }];
  });
}

export function cpuPercentSince(
  previousMs: number | undefined,
  currentMs: number,
  elapsedMs: number,
): number | undefined {
  if (previousMs === undefined || elapsedMs <= 0 || currentMs < previousMs) return undefined;
  return ((currentMs - previousMs) / elapsedMs) * 100;
}

export function deviceUsage(
  rows: ReadonlyArray<ProcessRow>,
  rootPid: number,
  previousCpuTimeMs: ReadonlyMap<number, number>,
  elapsedMs: number,
) {
  const children = new Map<number, Array<ProcessRow>>();
  for (const row of rows) {
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row);
    else children.set(row.ppid, [row]);
  }
  const root = rows.find((row) => row.pid === rootPid);
  const pids = new Set<number>();
  let cpuPercent = 0;
  let memoryBytes = 0;
  const visit = (row: ProcessRow) => {
    if (pids.has(row.pid)) return;
    pids.add(row.pid);
    cpuPercent +=
      cpuPercentSince(previousCpuTimeMs.get(row.pid), row.cpuTimeMs, elapsedMs) ?? row.cpuPercent;
    memoryBytes += row.memoryBytes;
    for (const child of children.get(row.pid) ?? []) visit(child);
  };
  if (root) visit(root);
  return { cpuPercent, memoryBytes, pids };
}

export function parseProcessAges(stdout: string): ReadonlyMap<number, number> {
  return new Map(
    stdout.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\S+)\s*$/.exec(line);
      const ageMs = match ? parseCpuTime(match[2] ?? "") : undefined;
      return match && ageMs !== undefined ? [[Number(match[1]), ageMs] as const] : [];
    }),
  );
}

const WINDOWS_EXTERNAL_USAGE_TTL_MS = 30_000;
const QEMU_IMAGE_NAME = /^qemu-system/i;

export interface DeviceProcessReadOptions {
  readonly includeUsage?: boolean;
  readonly telemetryProcesses?: ReadonlyArray<ResourceTelemetryProcess>;
}

interface CachedWindowsCommand {
  readonly ppid: number;
  readonly name: string;
  startTimeMs: number | undefined;
  readonly command: string;
}

interface CachedWindowsExternalUsage {
  readonly rawCpuTimeMs: number;
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly sampledAt: number;
}

function windowsExternalUsageScript(pids: ReadonlyArray<number>): string {
  return `@(${pids.join(",")}) | ForEach-Object { try { $p = [Diagnostics.Process]::GetProcessById($_); "$($p.Id)\`t$([int64]$p.TotalProcessorTime.TotalMilliseconds)\`t$($p.WorkingSet64)" } catch {} }`;
}

function parseWindowsExternalUsage(
  stdout: string,
): ReadonlyMap<number, { readonly cpuTimeMs: number; readonly memoryBytes: number }> {
  const result = new Map<number, { readonly cpuTimeMs: number; readonly memoryBytes: number }>();
  for (const line of stdout.split(/\r?\n/)) {
    const [pid, cpuTimeMs, memoryBytes] = line.split("\t");
    if (!pid || !/^\d+$/.test(pid)) continue;
    result.set(Number(pid), {
      cpuTimeMs: Number(cpuTimeMs ?? 0),
      memoryBytes: Number(memoryBytes ?? 0),
    });
  }
  return result;
}

function buildTelemetryEmulatorRows(
  trackedEmulators: ReadonlyArray<ResourceMonitorProcessTableEntry>,
  telemetryProcesses: ReadonlyArray<ResourceTelemetryProcess>,
  commandByPid: ReadonlyMap<number, CachedWindowsCommand>,
): ReadonlyArray<ProcessRow> {
  if (trackedEmulators.length === 0) return [];
  const childrenByPpid = new Map<number, Array<ResourceTelemetryProcess>>();
  const byPid = new Map<number, ResourceTelemetryProcess>();
  for (const proc of telemetryProcesses) {
    byPid.set(proc.identity.pid, proc);
    const siblings = childrenByPpid.get(proc.ppid);
    if (siblings) siblings.push(proc);
    else childrenByPpid.set(proc.ppid, [proc]);
  }
  const visited = new Set<number>();
  const rows: Array<ProcessRow> = [];
  const visit = (proc: ResourceTelemetryProcess) => {
    if (visited.has(proc.identity.pid)) return;
    visited.add(proc.identity.pid);
    rows.push({
      pid: proc.identity.pid,
      ppid: proc.ppid,
      cpuTimeMs: proc.cpuTimeMs,
      cpuPercent: proc.cpuPercent,
      memoryBytes: proc.residentBytes,
      command: commandByPid.get(proc.identity.pid)?.command ?? proc.name,
    });
    for (const child of childrenByPpid.get(proc.identity.pid) ?? []) visit(child);
  };
  for (const emulator of trackedEmulators) {
    const proc = byPid.get(emulator.pid);
    if (proc) visit(proc);
  }
  return rows;
}

export const makeDeviceProcessReader = Effect.fn("DeviceProcesses.makeReader")(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const commandCache = new Map<number, CachedWindowsCommand>();
  const externalUsageCache = new Map<number, CachedWindowsExternalUsage>();

  const read = Effect.fn("DeviceProcesses.read")(function* (
    command: string,
    args: readonly string[],
  ) {
    const output = yield* runner.run({
      command,
      args,
      timeout: "10 seconds",
      maxOutputBytes: 16 * 1024 * 1024,
    });
    if (output.code !== 0 || output.timedOut || output.stdoutTruncated)
      return yield* Effect.fail("Device process listing failed");
    return output.stdout;
  });
  const tasklistFindsEmulator = read("tasklist", [
    "/FI",
    "IMAGENAME eq qemu-system*",
    "/FO",
    "CSV",
    "/NH",
  ]).pipe(Effect.map((presence) => /qemu-system/i.test(presence)));
  const nativeTelemetry = Option.getOrUndefined(yield* Effect.serviceOption(NativeTelemetryClient));

  const readPowerShell = (script: string) =>
    read(windowsPowerShellPath(environment), ["-NoProfile", "-NonInteractive", "-Command", script]);

  const clearWindowsCaches = () => {
    commandCache.clear();
    externalUsageCache.clear();
  };

  return (options?: DeviceProcessReadOptions) =>
    Effect.gen(function* () {
      if (platform !== "win32") return parsePsTable(yield* read("ps", PS_ARGS));
      const includeUsage = options?.includeUsage ?? true;
      const telemetryProcesses = options?.telemetryProcesses ?? [];

      const nativeTable =
        nativeTelemetry === undefined
          ? Option.none<ReadonlyArray<ResourceMonitorProcessTableEntry>>()
          : yield* Effect.option(nativeTelemetry.processTable);

      if (Option.isNone(nativeTable) || nativeTable.value.length === 0) {
        if (!(yield* tasklistFindsEmulator)) {
          clearWindowsCaches();
          return [];
        }
        return parseWindowsProcessTable(yield* readPowerShell(WINDOWS_EMULATOR_SCRIPT));
      }

      const liveEmulators = nativeTable.value.filter(({ name }) => QEMU_IMAGE_NAME.test(name));
      if (liveEmulators.length === 0) {
        clearWindowsCaches();
        return [];
      }
      // Stopping and queueing act on a device by its AVD, so they never trust a cached command.
      if (!includeUsage)
        return parseWindowsProcessTable(yield* readPowerShell(WINDOWS_EMULATOR_SCRIPT));

      const livePids = new Set(liveEmulators.map((entry) => entry.pid));
      for (const pid of commandCache.keys()) {
        if (!livePids.has(pid)) commandCache.delete(pid);
      }
      for (const pid of externalUsageCache.keys()) {
        if (!livePids.has(pid)) externalUsageCache.delete(pid);
      }

      const telemetryByPid = new Map(
        telemetryProcesses.map((proc) => [proc.identity.pid, proc] as const),
      );
      const hasValidCommand = (entry: ResourceMonitorProcessTableEntry) => {
        const cached = commandCache.get(entry.pid);
        if (!cached) return false;
        const normalizedName = entry.name.toLowerCase();
        if (cached.ppid !== entry.ppid || cached.name !== normalizedName) return false;
        const startTimeMs = telemetryByPid.get(entry.pid)?.identity.startTimeMs;
        if (
          cached.startTimeMs !== undefined &&
          startTimeMs !== undefined &&
          cached.startTimeMs !== startTimeMs
        ) {
          return false;
        }
        if (cached.startTimeMs === undefined && startTimeMs !== undefined) {
          cached.startTimeMs = startTimeMs;
        }
        return true;
      };

      const now = yield* Clock.currentTimeMillis;
      const missingCommand = liveEmulators.some((entry) => !hasValidCommand(entry));
      if (missingCommand) {
        const liveByPid = new Map(liveEmulators.map((entry) => [entry.pid, entry] as const));
        const rows = parseWindowsProcessTable(yield* readPowerShell(WINDOWS_EMULATOR_SCRIPT));
        for (const row of rows) {
          const live = liveByPid.get(row.pid);
          if (!live) continue;
          const telemetryProc = telemetryByPid.get(row.pid);
          commandCache.set(row.pid, {
            ppid: live.ppid,
            name: live.name.toLowerCase(),
            startTimeMs: telemetryProc?.identity.startTimeMs,
            command: row.command,
          });
          if (!telemetryProc) {
            const previous = externalUsageCache.get(row.pid);
            const cpuPercent =
              previous === undefined
                ? 0
                : (cpuPercentSince(
                    previous.rawCpuTimeMs,
                    row.cpuTimeMs,
                    now - previous.sampledAt,
                  ) ?? 0);
            externalUsageCache.set(row.pid, {
              rawCpuTimeMs: row.cpuTimeMs,
              cpuPercent,
              memoryBytes: row.memoryBytes,
              sampledAt: now,
            });
          }
        }
        const trackedRows = buildTelemetryEmulatorRows(
          liveEmulators.filter((entry) => telemetryByPid.has(entry.pid)),
          telemetryProcesses,
          commandCache,
        );
        const trackedPids = new Set(trackedRows.map((row) => row.pid));
        const externalRows = rows
          .filter((row) => !trackedPids.has(row.pid))
          .map((row) => {
            const usage = externalUsageCache.get(row.pid);
            return usage === undefined
              ? row
              : {
                  ...row,
                  cpuTimeMs: 0,
                  cpuPercent: usage.cpuPercent,
                  memoryBytes: usage.memoryBytes,
                };
          });
        return [...trackedRows, ...externalRows];
      }

      const trackedEmulators = liveEmulators.filter((entry) => telemetryByPid.has(entry.pid));
      const externalEmulators = liveEmulators.filter((entry) => !telemetryByPid.has(entry.pid));
      const trackedRows = buildTelemetryEmulatorRows(
        trackedEmulators,
        telemetryProcesses,
        commandCache,
      );

      if (externalEmulators.length === 0) return trackedRows;

      const staleExternal = externalEmulators.filter((entry) => {
        const cached = externalUsageCache.get(entry.pid);
        return cached === undefined || now - cached.sampledAt >= WINDOWS_EXTERNAL_USAGE_TTL_MS;
      });
      if (staleExternal.length > 0) {
        const refreshed = parseWindowsExternalUsage(
          yield* readPowerShell(
            windowsExternalUsageScript(externalEmulators.map((entry) => entry.pid)),
          ),
        );
        for (const entry of externalEmulators) {
          const sample = refreshed.get(entry.pid);
          if (!sample) continue;
          const previous = externalUsageCache.get(entry.pid);
          const cpuPercent =
            previous === undefined
              ? 0
              : (cpuPercentSince(
                  previous.rawCpuTimeMs,
                  sample.cpuTimeMs,
                  now - previous.sampledAt,
                ) ?? 0);
          externalUsageCache.set(entry.pid, {
            rawCpuTimeMs: sample.cpuTimeMs,
            cpuPercent,
            memoryBytes: sample.memoryBytes,
            sampledAt: now,
          });
        }
      }

      const externalRows: ReadonlyArray<ProcessRow> = externalEmulators.map((entry) => {
        const usage = externalUsageCache.get(entry.pid);
        return {
          pid: entry.pid,
          ppid: entry.ppid,
          cpuTimeMs: 0,
          cpuPercent: usage?.cpuPercent ?? 0,
          memoryBytes: usage?.memoryBytes ?? 0,
          command: commandCache.get(entry.pid)?.command ?? entry.name,
        };
      });
      return [...trackedRows, ...externalRows];
    });
});

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function simulatorPlistName(plist: string): string | undefined {
  const raw = /<key>name<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1];
  const name = raw
    ?.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => XML_ENTITIES[entity] ?? "")
    .trim();
  return name || undefined;
}
