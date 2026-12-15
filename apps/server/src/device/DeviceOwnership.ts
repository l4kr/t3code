import { DeviceHostId, DeviceId, DevicePlatform, ThreadId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

/**
 * A device l4code started or made. Only these are l4code's to power off or delete;
 * a device someone else booted or created is theirs, even while a thread uses it.
 */
export const OwnedDevice = Schema.Struct({
  hostId: DeviceHostId,
  deviceId: DeviceId,
  platform: DevicePlatform,
  /** l4code booted it; cleared once it is seen off. */
  bootedFor: Schema.optional(ThreadId),
  bootedAt: Schema.optional(Schema.String),
  /** The boot l4code started, such as its launchd_sim's pid; a different one is someone else's. */
  bootInstance: Schema.optional(Schema.String),
  bootInstanceUnverified: Schema.optional(Schema.Boolean),
  /** l4code created it for this thread, which owns its data. */
  createdFor: Schema.optional(ThreadId),
  createdAt: Schema.optional(Schema.String),
  /** Other threads that opened a created device; its data goes only once theirs expires too. */
  usedBy: Schema.optional(Schema.Array(ThreadId)),
});
export type OwnedDevice = typeof OwnedDevice.Type;

const OwnedDevices = Schema.Struct({
  version: Schema.Literal(1),
  devices: Schema.Array(OwnedDevice),
});
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(OwnedDevices));
const encode = Schema.encodeEffect(Schema.fromJsonString(OwnedDevices));

export interface DeviceOwnershipStore {
  readonly load: Effect.Effect<ReadonlyArray<OwnedDevice>>;
  readonly save: (devices: ReadonlyArray<OwnedDevice>) => Effect.Effect<void>;
}

export const memoryOwnershipStore = Effect.fn("DeviceOwnership.memory")(function* (
  initial: ReadonlyArray<OwnedDevice> = [],
) {
  const ref = yield* Ref.make(initial);
  return {
    load: Ref.get(ref),
    save: (devices) => Ref.set(ref, devices),
    current: Ref.get(ref),
  } satisfies DeviceOwnershipStore & {
    readonly current: Effect.Effect<ReadonlyArray<OwnedDevice>>;
  };
});

/** Ownership outlives a restart, which drops every session but leaves devices running. */
export const fileOwnershipStore = Effect.fn("DeviceOwnership.file")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const file = path.join(stateDir, "device", "owned-devices.json");
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );
  return {
    load: fs.readFileString(file).pipe(
      Effect.flatMap(decode),
      Effect.map((value) => value.devices),
      Effect.catch((cause) =>
        fs.exists(file).pipe(
          Effect.orElseSucceed(() => true),
          Effect.flatMap((exists) =>
            exists
              ? Effect.logWarning("Could not read the devices l4code owns", { cause })
              : Effect.void,
          ),
          Effect.as([]),
        ),
      ),
    ),
    save: (devices) =>
      encode({ version: 1, devices }).pipe(
        Effect.flatMap((contents) =>
          provide(writeFileStringAtomically({ filePath: file, contents })),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Could not save the devices l4code owns", { cause }),
        ),
      ),
  } satisfies DeviceOwnershipStore;
});
