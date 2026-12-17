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
  kind: Schema.Literals(["game", "simulator"]),
  environmentId: TrimmedNonEmptyString,
  threadId: ThreadId,
  title: Schema.String,
  since: NonNegativeInt,
  deviceId: Schema.optionalKey(TrimmedNonEmptyString),
  label: Schema.optionalKey(Schema.String),
});
export type MachineQueueEntry = typeof MachineQueueEntry.Type;

const ReservationScope = Schema.Literals(["machine", "simulators"]);
const ReservationMinutes = PositiveInt.check(Schema.isLessThanOrEqualTo(1440));

export const MachineReservationChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("reserveRun"),
    scope: ReservationScope,
    threadId: ThreadId,
    runId: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("reserve"),
    scope: ReservationScope,
    threadId: Schema.optionalKey(ThreadId),
    minutes: ReservationMinutes,
  }),
  Schema.Struct({
    action: Schema.Literal("extend"),
    id: TrimmedNonEmptyString,
    minutes: ReservationMinutes,
  }),
  Schema.Struct({ action: Schema.Literal("end"), id: TrimmedNonEmptyString }),
  Schema.Struct({ action: Schema.Literal("clearUnreadable"), id: TrimmedNonEmptyString }),
]);
export type MachineReservationChange = typeof MachineReservationChange.Type;

export const MachineReservation = Schema.Struct({
  id: TrimmedNonEmptyString,
  environmentId: TrimmedNonEmptyString,
  scope: ReservationScope,
  threadId: Schema.optionalKey(ThreadId),
  title: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(TrimmedNonEmptyString),
  untilRunEnds: Schema.optionalKey(Schema.Boolean),
  expiresAt: NonNegativeInt,
});
export type MachineReservation = typeof MachineReservation.Type;

export const MachineQueueSnapshot = Schema.Struct({
  supportsReservations: Schema.optionalKey(Schema.Boolean),
  waitingRuns: Schema.optionalKey(Schema.Array(ThreadId)),
  reservation: Schema.optionalKey(MachineReservation),
  simulatorLimit: SimulatorLimit,
  active: Schema.Array(MachineQueueEntry),
  waiting: Schema.Array(MachineQueueEntry),
});
export type MachineQueueSnapshot = typeof MachineQueueSnapshot.Type;

export const MachineActivity = Schema.Struct({
  queue: Schema.optionalKey(MachineQueueSnapshot),
  queueUnavailable: Schema.optionalKey(Schema.Boolean),
  knownReservation: Schema.optionalKey(MachineReservation),
  unreadableReservation: Schema.optionalKey(TrimmedNonEmptyString),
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
