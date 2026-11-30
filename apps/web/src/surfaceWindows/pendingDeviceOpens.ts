import type { ScopedThreadRef } from "@t3tools/contracts";

import type { DeviceTabTarget } from "~/rightPanelStore";

import { surfaceWindowName } from "./surfaceWindow";

const ANNOUNCEMENT_GRACE_MS = 5_000;

const pending = new Map<string, number>();

export const isDeviceOpenPending = (name: string): boolean => pending.has(name);

export async function whileOpeningDevice<A>(
  threadRef: ScopedThreadRef,
  target: DeviceTabTarget,
  opening: Promise<A>,
): Promise<A> {
  const name = surfaceWindowName({ threadRef, source: { kind: "device", ...target } });
  pending.set(name, (pending.get(name) ?? 0) + 1);
  const settle = () => {
    const left = (pending.get(name) ?? 1) - 1;
    if (left > 0) pending.set(name, left);
    else pending.delete(name);
  };
  return opening.finally(() => setTimeout(settle, ANNOUNCEMENT_GRACE_MS));
}
