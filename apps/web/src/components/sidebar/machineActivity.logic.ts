import {
  LOCAL_DEVICE_HOST_ID,
  type DeviceSession,
  type DeviceSummary,
  type EnvironmentId,
  type HostPressureLevel,
  type MachineActivity,
  type MachineActivityDevice,
  type MachineActivityThread,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";

export const machineShare = (cpuPercent: number, cpuCount: number) =>
  Math.min(100, Math.round(cpuPercent / Math.max(1, cpuCount)));

export type PressureTone = "warning" | "error" | null;

const PRESSURE_RANK = { none: 0, elevated: 1, severe: 2 } as const;

const pressureTone = (level: HostPressureLevel | undefined): PressureTone =>
  level === "severe" ? "error" : level === "elevated" ? "warning" : null;

export function machineSummary(activity: MachineActivity) {
  const pressure = activity.pressure;
  const cpuLevel =
    pressure === undefined
      ? undefined
      : PRESSURE_RANK[pressure.io] > PRESSURE_RANK[pressure.cpu]
        ? pressure.io
        : pressure.cpu;
  return {
    cpuPercent: activity.hostCpuPercent ?? null,
    cpuTone: pressureTone(cpuLevel),
    memoryUsedBytes:
      activity.memoryAvailableBytes === undefined
        ? null
        : Math.max(0, activity.memoryTotalBytes - activity.memoryAvailableBytes),
    memoryTotalBytes: activity.memoryTotalBytes,
    memoryTone: pressureTone(pressure?.memory),
    gpu: activity.gpu ?? null,
  };
}

export function threadUsage(thread: MachineActivityThread, cpuCount: number) {
  return {
    cpuShare: machineShare(thread.cpuPercent, cpuCount),
    memoryBytes: thread.memoryBytes,
    gpuMemoryBytes: thread.gpuMemoryBytes ?? null,
  };
}

const hot = (percent: number): PressureTone => (percent >= 90 ? "warning" : null);

export function machineMeters(activity: MachineActivity) {
  const summary = machineSummary(activity);
  const devices = activity.devices.reduce(
    (sum, device) => ({
      cpuPercent: sum.cpuPercent + device.cpuPercent,
      memoryBytes: sum.memoryBytes + device.memoryBytes,
    }),
    { cpuPercent: 0, memoryBytes: 0 },
  );
  const cpuPercent = Math.round(
    summary.cpuPercent ??
      machineShare(activity.t3.cpuPercent + devices.cpuPercent, activity.cpuCount),
  );
  const memoryUsedBytes = summary.memoryUsedBytes ?? activity.t3.memoryBytes + devices.memoryBytes;
  const memoryPercent =
    activity.memoryTotalBytes > 0
      ? Math.min(100, Math.round((memoryUsedBytes / activity.memoryTotalBytes) * 100))
      : 0;
  return {
    cpu: { percent: cpuPercent, tone: summary.cpuTone ?? hot(cpuPercent) },
    memory: {
      percent: memoryPercent,
      usedBytes: memoryUsedBytes,
      totalBytes: activity.memoryTotalBytes,
      tone: summary.memoryTone ?? hot(memoryPercent),
    },
  };
}

export const listedDevice = (
  devices: ReadonlyArray<DeviceSummary>,
  device: Pick<MachineActivityDevice, "platform" | "id">,
) =>
  devices.find(
    (listed) =>
      listed.hostId === LOCAL_DEVICE_HOST_ID &&
      listed.platform === device.platform &&
      !listed.physical &&
      (listed.id === device.id || listed.name === device.id),
  );

export function deviceWindowThread(input: {
  readonly environmentId: EnvironmentId;
  readonly device: { readonly hostId: string; readonly id: string };
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly sessions: ReadonlyArray<DeviceSession>;
  readonly threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly updatedAt: string;
    readonly archivedAt: string | null;
  }>;
}): ScopedThreadRef | null {
  const ref = (threadId: ThreadId) => ({ environmentId: input.environmentId, threadId });
  const active =
    input.activeThreadRef?.environmentId === input.environmentId ? input.activeThreadRef : null;
  const using = input.sessions
    .filter(
      (session) => session.hostId === input.device.hostId && session.deviceId === input.device.id,
    )
    .toSorted((a, b) => b.openedAt.localeCompare(a.openedAt));
  const usedByActive = using.find((session) => session.threadId === active?.threadId);
  if (usedByActive) return ref(usedByActive.threadId);
  if (using[0]) return ref(using[0].threadId);
  if (active) return ref(active.threadId);
  const latest = input.threads
    .filter((thread) => thread.environmentId === input.environmentId && thread.archivedAt === null)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return latest ? ref(latest.id) : null;
}
