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

/** Simulator runtime processes whose launchd_sim is gone; launchd (pid 1) adopted them. */
export function orphanedSimulatorProcesses(rows: ReadonlyArray<ProcessRow>): ReadonlyArray<number> {
  return rows
    .filter((row) => row.ppid === 1 && SIMULATOR_RUNTIME_PROCESS.test(row.command))
    .map((row) => row.pid);
}
