import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as MachineQueue from "../src/activity/MachineQueue.ts";

export const reservedHost = Effect.gen(function* () {
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const queue = yield* MachineQueue.makeWithHost(
    EnvironmentId.make("test"),
    () => Effect.succeed(null),
    Effect.succeed([]),
  ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
  const held = yield* queue.configureReservation({
    action: "reserve",
    scope: "machine",
    minutes: 60,
  });
  if (!held) return yield* Effect.die("Missing reservation");
  return { queue, release: queue.configureReservation({ action: "end", id: held.id }) };
}).pipe(Effect.provide(NodeServices.layer));
