import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DeviceHostId, DeviceId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import type { DeviceReadiness } from "../device/DeviceService.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as MachineQueue from "./MachineQueue.ts";

const environmentId = EnvironmentId.make("here");
const threadId = ThreadId.make("player");
const player = { threadId, environmentId, title: "Player" };

it.effect(
  "uses real boot state for games and releases the game when the owning run disappears",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      let running = true;
      let booted = ["Pixel"];
      const queue = yield* MachineQueue.makeWithHost(
        environmentId,
        (id) => Effect.sync(() => (running ? liveThreadShell(id) : null)),
        Effect.sync(() => booted),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      const play = queue.game(player, "local", { action: "acquire", waitMs: 0 });
      expect(yield* play).toMatchObject({ status: "waiting", position: 1 });
      booted = [];
      expect(yield* play).toMatchObject({ status: "granted" });
      yield* queue.game({ ...player, threadId: ThreadId.make("other") }, "local", {
        action: "release",
      });
      expect((yield* queue.snapshot).active).toHaveLength(1);
      running = false;
      yield* TestClock.adjust("30 seconds");
      expect((yield* queue.snapshot).active).toHaveLength(0);
      expect(yield* Effect.flip(play)).toMatchObject({ _tag: "MachineActivityError" });
      expect((yield* queue.snapshot).active).toHaveLength(0);
      running = true;
      const device = {
        id: DeviceId.make("iphone"),
        name: "test",
        platform: "ios" as const,
        physical: false,
        hostId: DeviceHostId.make("local"),
        version: "26.0",
        booted: false,
      };
      const lease = yield* queue.acquireSimulator({
        threadId,
        device,
        ready: { hostId: device.hostId } as DeviceReadiness,
        booted: [],
      });
      expect(yield* play).toMatchObject({ status: "waiting", position: 1 });
      yield* lease.release;
      running = true;
      expect(yield* play).toMatchObject({ status: "granted" });
      yield* queue.game(player, "local", { action: "release" });
      expect((yield* queue.snapshot).active).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
);
