import {
  LOCAL_DEVICE_HOST_ID,
  type DeviceSession,
  type DeviceSummary,
  type EnvironmentId,
  type MachineActivity,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { processSummary } from "@t3tools/client-runtime/state/machineActivity";
import { describe, expect, it } from "vite-plus/test";

import {
  deviceWindowThread,
  listedDevice,
  machineMeters,
  machineShare,
  machineSummary,
  threadUsage,
} from "./machineActivity.logic";

const activity: MachineActivity = {
  cpuCount: 8,
  memoryTotalBytes: 32 * 1024 ** 3,
  t3: { cpuPercent: 320, memoryBytes: 4 * 1024 ** 3 },
  processes: [{ name: "rustc", count: 12, cpuPercent: 300, memoryBytes: 3 * 1024 ** 3 }],
  devices: [
    {
      platform: "ios",
      id: "8A1A2FED-25E3-4595-9D23-8EE8C512794A",
      name: "iPhone 17 Pro",
      pid: 300,
      cpuPercent: 80,
      memoryBytes: 1024 ** 3,
    },
  ],
};

describe("machineShare", () => {
  it("is the share of the whole machine, not of one core", () => {
    expect(machineShare(320, 8)).toBe(40);
    expect(machineShare(0.4, 8)).toBe(0);
    expect(machineShare(1600, 8)).toBe(100);
    expect(machineShare(50, 0)).toBe(50);
  });
});

describe("machineMeters", () => {
  it("falls back to l4code's own work and its simulators when the host load is unknown", () => {
    expect(machineMeters(activity)).toEqual({
      cpu: { percent: 50, tone: null },
      memory: { percent: 16, usedBytes: 5 * 1024 ** 3, totalBytes: 32 * 1024 ** 3, tone: null },
    });
  });

  it("reads the whole host when it reports its load, and warns near full", () => {
    expect(
      machineMeters({
        ...activity,
        hostCpuPercent: 93.4,
        memoryAvailableBytes: 8 * 1024 ** 3,
        pressure: { cpu: "none", io: "none", memory: "severe", disk: "none" },
      }),
    ).toEqual({
      cpu: { percent: 93, tone: "warning" },
      memory: { percent: 75, usedBytes: 24 * 1024 ** 3, totalBytes: 32 * 1024 ** 3, tone: "error" },
    });
  });
});

describe("machineSummary", () => {
  it("leaves GPU out when the machine reports none", () => {
    expect(machineSummary(activity)).toEqual({
      cpuPercent: null,
      cpuTone: null,
      memoryUsedBytes: null,
      memoryTotalBytes: 32 * 1024 ** 3,
      memoryTone: null,
      gpu: null,
    });
  });

  it("warns on the strained resource and carries storage stalls on the CPU row", () => {
    const gpu = {
      utilizationPercent: 40,
      memoryUsedBytes: 6 * 1024 ** 3,
      memoryTotalBytes: 8 * 1024 ** 3,
    };
    expect(
      machineSummary({
        ...activity,
        hostCpuPercent: 63,
        memoryAvailableBytes: 2 * 1024 ** 3,
        pressure: { memory: "severe", cpu: "none", io: "elevated", disk: "none" },
        gpu,
      }),
    ).toEqual({
      cpuPercent: 63,
      cpuTone: "warning",
      memoryUsedBytes: 30 * 1024 ** 3,
      memoryTotalBytes: 32 * 1024 ** 3,
      memoryTone: "error",
      gpu,
    });
  });
});

describe("thread usage", () => {
  const thread = {
    threadId: "gantry" as ThreadId,
    cpuPercent: 480,
    memoryBytes: 3 * 1024 ** 3,
    processCount: 5,
    sources: ["agent", "terminal"] as const,
    demand: "high" as const,
    dominantResource: "cpu" as const,
    topProcesses: [
      { name: "rustc", count: 3, cpuPercent: 400, memoryBytes: 2 * 1024 ** 3 },
      { name: "cargo", count: 1, cpuPercent: 80, memoryBytes: 1024 ** 3 },
    ],
  };

  it("reads as a share of the machine with the busiest processes by name", () => {
    expect(threadUsage(thread, 8)).toEqual({
      cpuShare: 60,
      memoryBytes: 3 * 1024 ** 3,
      gpuMemoryBytes: null,
    });
    expect(threadUsage({ ...thread, gpuMemoryBytes: 1024 ** 3 }, 8).gpuMemoryBytes).toBe(1024 ** 3);
    expect(processSummary(thread.topProcesses)).toBe("rustc ×3, cargo");
  });
});

describe("listedDevice", () => {
  const listed = (overrides: Partial<DeviceSummary>): DeviceSummary => ({
    hostId: LOCAL_DEVICE_HOST_ID as DeviceSummary["hostId"],
    id: "emulator-5554" as DeviceSummary["id"],
    platform: "android",
    name: "Pixel_9" as DeviceSummary["name"],
    version: "Android 16.0",
    booted: true,
    physical: false,
    ...overrides,
  });

  it("finds the simulator by its UDID and the emulator by its AVD name, on this machine only", () => {
    const simulator = listed({
      id: activity.devices[0]!.id as DeviceSummary["id"],
      platform: "ios",
      name: "iPhone 17 Pro" as DeviceSummary["name"],
    });
    const emulator = listed({});
    const elsewhere = listed({ hostId: "mac-mini" as DeviceSummary["hostId"] });
    const phone = listed({ id: "R5CT" as DeviceSummary["id"], physical: true });
    const devices = [elsewhere, phone, simulator, emulator];
    expect(listedDevice(devices, activity.devices[0]!)).toBe(simulator);
    expect(
      listedDevice(devices, { ...activity.devices[0]!, platform: "android", id: "Pixel_9" }),
    ).toBe(emulator);
    expect(
      listedDevice([elsewhere, phone], {
        ...activity.devices[0]!,
        platform: "android",
        id: "Pixel_9",
      }),
    ).toBeUndefined();
  });
});

describe("deviceWindowThread", () => {
  const environmentId = "kirari" as EnvironmentId;
  const ref = (threadId: string, environment = environmentId): ScopedThreadRef => ({
    environmentId: environment,
    threadId: threadId as ThreadId,
  });
  const thread = (id: string, updatedAt: string, archivedAt: string | null = null) => ({
    environmentId,
    id: id as ThreadId,
    updatedAt,
    archivedAt,
  });
  const session = (threadId: string, openedAt: string, deviceId = "emulator-5554") => ({
    threadId: threadId as ThreadId,
    hostId: LOCAL_DEVICE_HOST_ID as DeviceSession["hostId"],
    deviceId: deviceId as DeviceSession["deviceId"],
    platform: "android" as const,
    openedAt,
  });
  const threads = [
    thread("old", "2026-11-20T00:00:00.000Z"),
    thread("recent", "2026-11-29T10:00:00.000Z"),
    thread("archived", "2026-11-29T12:00:00.000Z", "2026-11-29T12:00:00.000Z"),
    {
      ...thread("other-machine", "2026-11-29T13:00:00.000Z"),
      environmentId: "nikador" as EnvironmentId,
    },
  ];
  const device = { hostId: LOCAL_DEVICE_HOST_ID, id: "emulator-5554" };

  it("opens the device with the thread already using it", () => {
    expect(
      deviceWindowThread({
        environmentId,
        device,
        activeThreadRef: ref("recent"),
        sessions: [
          session("old", "2026-11-29T09:00:00.000Z"),
          session("recent", "2026-11-29T08:00:00.000Z", "emulator-5556"),
        ],
        threads,
      }),
    ).toEqual(ref("old"));
    expect(
      deviceWindowThread({
        environmentId,
        device,
        activeThreadRef: ref("recent"),
        sessions: [
          session("old", "2026-11-29T09:00:00.000Z"),
          session("recent", "2026-11-29T08:00:00.000Z"),
        ],
        threads,
      }),
    ).toEqual(ref("recent"));
  });

  it("otherwise uses the open thread when it runs on that machine", () => {
    expect(
      deviceWindowThread({
        environmentId,
        device,
        activeThreadRef: ref("old"),
        sessions: [],
        threads,
      }),
    ).toEqual(ref("old"));
  });

  it("otherwise uses the machine's latest thread that is not archived", () => {
    for (const activeThreadRef of [null, ref("other-machine", "nikador" as EnvironmentId)]) {
      expect(
        deviceWindowThread({ environmentId, device, activeThreadRef, sessions: [], threads }),
      ).toEqual(ref("recent"));
    }
    expect(
      deviceWindowThread({
        environmentId,
        device,
        activeThreadRef: null,
        sessions: [],
        threads: [threads[2]!, threads[3]!],
      }),
    ).toBeNull();
  });
});
