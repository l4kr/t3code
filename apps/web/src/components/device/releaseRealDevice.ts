import type { DeviceCloseInput, DeviceServiceState, ScopedThreadRef } from "@t3tools/contracts";

export function releaseRealDevice(
  state: DeviceServiceState | null,
  ref: ScopedThreadRef,
  target: { readonly hostId: string; readonly deviceId: string } | undefined,
): DeviceCloseInput | null {
  if (!state || !target) return null;
  const session = state.sessions.find(
    (entry) =>
      entry.threadId === ref.threadId &&
      entry.hostId === target.hostId &&
      entry.deviceId === target.deviceId,
  );
  const device = state.devices.find(
    (entry) => entry.hostId === target.hostId && entry.id === target.deviceId,
  );
  if (session?.openedBy !== "user" || device?.physical === false) return null;
  const status = state.hostStatuses[target.hostId];
  if (
    !device &&
    (status?.incompletePlatforms?.includes(session.platform) ||
      (session.platform === "android" && status?.androidDiscoveryIncomplete))
  )
    return null;
  return {
    threadId: ref.threadId,
    hostId: session.hostId,
    deviceId: session.deviceId,
    shutdown: false,
  };
}
