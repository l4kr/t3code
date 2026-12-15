import type { DevicePlatform } from "@t3tools/contracts";

import { deviceUsage, findDevices, type ProcessRow } from "../activity/deviceProcesses.ts";

export interface ForceStopTarget {
  readonly platform: DevicePlatform;
  readonly id: string;
  readonly name?: string | undefined;
}

// A simulator's own processes are children of its launchd_sim; one that died leaves them under launchd.
// Only the executable counts: a host tool can take a runtime path as an argument.
const SIMULATOR_RUNTIME_PROCESS =
  /^(?:\/private\/var\/run\/com\.apple\.security\.cryptexd\/mnt\/[^/]+|\/Library\/Developer\/CoreSimulator\/Volumes\/[^/]+|\/Applications\/[^/]+\.app\/Contents\/Developer\/Platforms\/[^/]+\.platform)?\/Library\/Developer\/CoreSimulator\/Profiles\/Runtimes\/[^/]+\.simruntime\/Contents\/Resources\/RuntimeRoot\//;

const emulatorPort = (serial: string) => /^emulator-(\d+)$/.exec(serial)?.[1];

/** The process roots that keep `target` running: a simulator's launchd_sim, an emulator's qemu. */
export function deviceRoots(
  rows: ReadonlyArray<ProcessRow>,
  target: ForceStopTarget,
): ReadonlyArray<number> {
  const found = findDevices(rows).filter((device) => device.platform === target.platform);
  if (target.platform === "ios") {
    const udid = target.id.toUpperCase();
    return found.filter((device) => device.id.toUpperCase() === udid).map((device) => device.pid);
  }
  const port = emulatorPort(target.id);
  const command = (pid: number) => rows.find((row) => row.pid === pid)?.command ?? "";
  const byPort =
    port === undefined
      ? []
      : found.filter((device) =>
          new RegExp(`(?:^|\\s)-port\\s+${port}(?:\\s|$)`).test(command(device.pid)),
        );
  // An AVD name can match another running copy of the same AVD, so only the serial's port counts.
  return byPort.map((device) => device.pid);
}

/** Every process of the device, roots first, so nothing it starts outlives it. */
export function deviceProcessTree(
  rows: ReadonlyArray<ProcessRow>,
  roots: ReadonlyArray<number>,
): ReadonlyArray<number> {
  const pids = new Set<number>();
  for (const root of roots)
    for (const pid of deviceUsage(rows, root, new Map(), 0).pids) pids.add(pid);
  return [...pids];
}

const DEVICE_HUB = /\/expo-device-hub\/dist\/server\/cli\.mjs(?:\s|$)/;
// l4code's own tools drive simulators only for a Device panel, whose claim already counts.
const T3_DEVICE_TOOL = /\/expo-device-hub\/dist\/server\/cli\.mjs(?:\s|$)|\/agent-device\/dist\//;
const SIMULATOR_APP = /\/Simulator\.app\/Contents\/MacOS\/Simulator(?:\s|$)/;
const TEST_HOST = /(?:^|\/)(?:xcodebuild|xctest)(?:\s|$)/;
const TEST_RUNNER = /\/[^/]+-Runner\.app\/|\/xctest(?:\s|$)/;
const UDID = /[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}/gi;

export interface SimulatorUse {
  /** Each running simulator's UDID, uppercased, and its launchd_sim's pid. */
  readonly booted: ReadonlyMap<string, number>;
  /** Simulators a build, test or other tool is driving. */
  readonly driven: ReadonlySet<string>;
  /** Another l4code's device hub runs here and may be showing any simulator. */
  readonly sharedHost: boolean;
}

/** What uses each running simulator, read from the host's process table. */
export function simulatorUse(rows: ReadonlyArray<ProcessRow>): SimulatorUse {
  const booted = new Map<string, number>();
  for (const device of findDevices(rows))
    if (device.platform === "ios") booted.set(device.id.toUpperCase(), device.pid);
  const treeOf = (roots: ReadonlyArray<number>) => new Set(deviceProcessTree(rows, roots));
  const simulatorTrees = new Map([...booted].map(([udid, pid]) => [udid, treeOf([pid])]));
  const inSimulator = new Set([...simulatorTrees.values()].flatMap((tree) => [...tree]));
  const t3Tools = treeOf(
    rows.filter((row) => T3_DEVICE_TOOL.test(row.command)).map((row) => row.pid),
  );
  const hostTools = rows.filter(
    (row) => !inSimulator.has(row.pid) && !t3Tools.has(row.pid) && !SIMULATOR_APP.test(row.command),
  );
  const named = (row: ProcessRow) =>
    [...row.command.matchAll(UDID)]
      .map((match) => match[0].toUpperCase())
      .filter((udid) => booted.has(udid));
  const driven = new Set(hostTools.flatMap(named));
  const namedByT3 = new Set(rows.filter((row) => t3Tools.has(row.pid)).flatMap(named));
  // A test picked by simulator name drives a runner we cannot tie to its xcodebuild.
  const unnamedTest = hostTools.some(
    (row) => TEST_HOST.test(row.command) && named(row).length === 0,
  );
  if (unnamedTest)
    for (const [udid, tree] of simulatorTrees)
      if (
        !namedByT3.has(udid) &&
        rows.some((row) => tree.has(row.pid) && TEST_RUNNER.test(row.command))
      )
        driven.add(udid);
  return {
    booted,
    driven,
    sharedHost: rows.filter((row) => DEVICE_HUB.test(row.command)).length > 1,
  };
}

/** Simulator runtime processes whose launchd_sim is gone; launchd (pid 1) adopted them. */
export function orphanedSimulatorProcesses(rows: ReadonlyArray<ProcessRow>): ReadonlyArray<number> {
  return rows
    .filter((row) => row.ppid === 1 && SIMULATOR_RUNTIME_PROCESS.test(row.command))
    .map((row) => row.pid);
}
