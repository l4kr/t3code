import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { DevicePlatform } from "./device.ts";
import { HostPressureLevel } from "./resourceTelemetry.ts";

export const MachineActivityUsage = Schema.Struct({
  cpuPercent: Schema.Number,
  memoryBytes: NonNegativeInt,
});
export type MachineActivityUsage = typeof MachineActivityUsage.Type;

export const MachineActivityProcess = Schema.Struct({
  ...MachineActivityUsage.fields,
  name: TrimmedNonEmptyString,
  count: PositiveInt,
});
export type MachineActivityProcess = typeof MachineActivityProcess.Type;

export const MachineActivityDevice = Schema.Struct({
  ...MachineActivityUsage.fields,
  platform: DevicePlatform,
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  pid: PositiveInt,
});
export type MachineActivityDevice = typeof MachineActivityDevice.Type;

export const MachineActivityDemandLevel = Schema.Literals(["low", "moderate", "high"]);
export type MachineActivityDemandLevel = typeof MachineActivityDemandLevel.Type;

export const MachineActivityResourceKind = Schema.Literals(["cpu", "memory", "gpu"]);
export type MachineActivityResourceKind = typeof MachineActivityResourceKind.Type;

export const MachineActivityThreadSource = Schema.Literals(["agent", "terminal"]);
export type MachineActivityThreadSource = typeof MachineActivityThreadSource.Type;

export const MachineActivityPressure = Schema.Struct({
  memory: HostPressureLevel,
  cpu: HostPressureLevel,
  io: HostPressureLevel,
  disk: HostPressureLevel,
});
export type MachineActivityPressure = typeof MachineActivityPressure.Type;

export const MachineActivityGpu = Schema.Struct({
  utilizationPercent: Schema.NullOr(Schema.Number),
  memoryUsedBytes: NonNegativeInt,
  memoryTotalBytes: NonNegativeInt,
});
export type MachineActivityGpu = typeof MachineActivityGpu.Type;

export const MachineActivityThread = Schema.Struct({
  ...MachineActivityUsage.fields,
  threadId: ThreadId,
  gpuMemoryBytes: Schema.optionalKey(NonNegativeInt),
  processCount: PositiveInt,
  sources: Schema.Array(MachineActivityThreadSource),
  demand: MachineActivityDemandLevel,
  dominantResource: MachineActivityResourceKind,
  topProcesses: Schema.Array(MachineActivityProcess),
});
export type MachineActivityThread = typeof MachineActivityThread.Type;

export const MAX_SIMULATORS = 16;
const SimulatorLimit = NonNegativeInt.check(Schema.isLessThanOrEqualTo(MAX_SIMULATORS));

export const MachineQueueEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literals(["game", "simulator", "device"]),
  environmentId: TrimmedNonEmptyString,
  threadId: ThreadId,
  title: Schema.String,
  since: NonNegativeInt,
  deviceId: Schema.optionalKey(TrimmedNonEmptyString),
  label: Schema.optionalKey(Schema.String),
});
export type MachineQueueEntry = typeof MachineQueueEntry.Type;

export const MachineQueueSnapshot = Schema.Struct({
  simulatorLimit: SimulatorLimit,
  active: Schema.Array(MachineQueueEntry),
  waiting: Schema.Array(MachineQueueEntry),
  devices: Schema.optionalKey(Schema.Array(MachineQueueEntry)),
});
export type MachineQueueSnapshot = typeof MachineQueueSnapshot.Type;

export const MachineActivityRealDevice = Schema.Struct({
  platform: DevicePlatform,
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type MachineActivityRealDevice = typeof MachineActivityRealDevice.Type;

export const MachineActivity = Schema.Struct({
  queue: Schema.optionalKey(MachineQueueSnapshot),
  realDevices: Schema.optionalKey(Schema.Array(MachineActivityRealDevice)),
  cpuCount: PositiveInt,
  memoryTotalBytes: NonNegativeInt,
  memoryAvailableBytes: Schema.optionalKey(NonNegativeInt),
  hostCpuPercent: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  sampledAt: Schema.optionalKey(NonNegativeInt),
  pressure: Schema.optionalKey(MachineActivityPressure),
  gpu: Schema.optionalKey(Schema.NullOr(MachineActivityGpu)),
  t3: MachineActivityUsage,
  threads: Schema.optionalKey(Schema.Array(MachineActivityThread)),
  processes: Schema.Array(MachineActivityProcess),
  devices: Schema.Array(MachineActivityDevice),
});
export type MachineActivity = typeof MachineActivity.Type;

export const MachineActivityStopDeviceInput = Schema.Struct({
  platform: DevicePlatform,
  id: TrimmedNonEmptyString,
  pid: PositiveInt,
});
export type MachineActivityStopDeviceInput = typeof MachineActivityStopDeviceInput.Type;

export class MachineActivityError extends Schema.TaggedError<MachineActivityError>()(
  "MachineActivityError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}
