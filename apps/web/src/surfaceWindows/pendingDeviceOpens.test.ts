import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { isDeviceOpenPending, whileOpeningDevice } from "./pendingDeviceOpens";
import { surfaceWindowName } from "./surfaceWindow";

const threadRef = { environmentId: "env-1" as EnvironmentId, threadId: "thread-1" as ThreadId };
const phone = { hostId: "host", deviceId: "iphone", platform: "ios", name: "iPhone" } as const;
const name = surfaceWindowName({ threadRef, source: { kind: "device", ...phone } });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("is pending until the last open of a device settles and its announcement had time to arrive", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const opens = [
    whileOpeningDevice(threadRef, phone, first.promise),
    whileOpeningDevice(threadRef, phone, second.promise),
  ];
  first.resolve("opened");
  expect(await opens[0]).toBe("opened");
  vi.advanceTimersByTime(60_000);
  expect(isDeviceOpenPending(name)).toBe(true);
  second.reject(new Error("failed"));
  await expect(opens[1]).rejects.toThrow("failed");
  expect(isDeviceOpenPending(name)).toBe(true);
  vi.advanceTimersByTime(60_000);
  expect(isDeviceOpenPending(name)).toBe(false);
});
