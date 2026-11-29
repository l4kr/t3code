import {
  LOCAL_DEVICE_HOST_ID,
  type DeviceSession,
  type DeviceSummary,
  type EnvironmentId,
  type MachineActivity,
  type MachineActivityDevice,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";

export const machineShare = (cpuPercent: number, cpuCount: number) =>
  Math.min(100, Math.round(cpuPercent / Math.max(1, cpuCount)));

export function machineLoad(activity: MachineActivity) {
  const devices = activity.devices.reduce(
    (sum, device) => ({
      cpuPercent: sum.cpuPercent + device.cpuPercent,
      memoryBytes: sum.memoryBytes + device.memoryBytes,
    }),
    { cpuPercent: 0, memoryBytes: 0 },
  );
  return {
    cpuShare: machineShare(activity.t3.cpuPercent + devices.cpuPercent, activity.cpuCount),
    memoryBytes: activity.t3.memoryBytes + devices.memoryBytes,
    deviceCount: activity.devices.length,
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
