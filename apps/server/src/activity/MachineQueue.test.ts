import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DeviceHostId, DeviceId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { DeviceReadiness } from "../device/DeviceService.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as MachineQueue from "./MachineQueue.ts";

const environmentId = EnvironmentId.make("here");
const threadId = ThreadId.make("player");
const player = { threadId, environmentId, title: "Player" };

it.effect(
  "only clients can repair a specific unreadable hold while agent admission stays closed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const queue = yield* MachineQueue.makeWithHost(
        environmentId,
        (id) => Effect.succeed(liveThreadShell(id)),
        Effect.succeed([]),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      const hold = yield* queue.configureReservation({
        action: "reserve",
        scope: "machine",
        minutes: 60,
      });
      const db = new NodeSqlite.DatabaseSync(path.join(home, ".t3", "machine-queue.sqlite"));
      try {
        db.exec("UPDATE reservation SET state='???'");
      } finally {
        db.close();
      }
      const id = yield* queue.unreadableReservation;
      expect(id).toHaveLength(64);
      expect(yield* Effect.isFailure(queue.blocked(threadId))).toBe(true);
      expect(
        yield* Effect.isFailure(queue.configureReservation({ action: "end", id: hold!.id })),
      ).toBe(true);
      expect(
        yield* Effect.isFailure(
          queue.configureReservation({ action: "clearUnreadable", id: "stale" }),
        ),
      ).toBe(true);
      yield* queue.configureReservation({ action: "clearUnreadable", id: id! });
      expect(yield* queue.unreadableReservation).toBeUndefined();
      expect(yield* queue.blocked(threadId)).toBe(false);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "uses real boot state for games and waits for a simulator to end before granting one",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      let booted = ["Pixel"];
      const queue = yield* MachineQueue.makeWithHost(
        environmentId,
        (id) => Effect.succeed(liveThreadShell(id)),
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
      yield* queue.game(player, "local", { action: "release" });
      expect((yield* queue.snapshot).active).toHaveLength(0);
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
      expect(yield* play).toMatchObject({ status: "granted" });
      yield* queue.game(player, "local", { action: "release" });
      expect((yield* queue.snapshot).active).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
);

const holdFromScript = Effect.fn("test.holdFromScript")(function* (home: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const input = yield* Queue.make<Uint8Array, Cause.Done>();
  const lines = yield* Queue.unbounded<string>();
  const child = yield* spawner.spawn(
    ChildProcess.make(
      process.execPath,
      [path.join(home, ".t3", "game-slot.cjs"), "hold", "hsr", "--title", "HSR dailies"],
      { env: { HOME: home, USERPROFILE: home }, extendEnv: true, stdin: Stream.fromQueue(input) },
    ),
  );
  yield* child.stdout.pipe(
    Stream.decodeText,
    Stream.splitLines,
    Stream.runForEach((line) => Queue.offer(lines, line)),
    Effect.forkScoped,
  );
  return {
    next: Queue.take(lines).pipe(Effect.map((line): unknown => JSON.parse(line))),
    end: Queue.end(input).pipe(Effect.andThen(child.exitCode)),
  };
});

it.live("a script outside l4code takes turns on the game slot with agents", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const queue = yield* MachineQueue.makeWithHost(
      environmentId,
      (id) => Effect.succeed(liveThreadShell(id)),
      Effect.succeed([]),
    ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    const play = queue.game(player, "local", { action: "acquire", waitMs: 0 });

    const first = yield* holdFromScript(home);
    expect(yield* first.next).toMatchObject({ status: "granted", position: 0 });
    expect(yield* play).toMatchObject({ status: "waiting", position: 1 });
    expect((yield* queue.snapshot).active.map((entry) => entry.title)).toEqual(["HSR dailies"]);
    yield* first.end;
    expect(yield* play).toMatchObject({ status: "granted" });

    const hold = yield* queue.configureReservation({
      action: "reserve",
      scope: "machine",
      minutes: 60,
    });
    if (!hold) return yield* Effect.die("Missing reservation");
    expect((yield* queue.snapshot).active.map((entry) => entry.threadId)).toEqual([threadId]);
    yield* queue.game(player, "local", { action: "release" });
    const second = yield* holdFromScript(home);
    expect(yield* second.next).toEqual({ status: "waiting", position: 1 });
    expect((yield* queue.snapshot).reservation).toEqual(hold);
    yield* queue.configureReservation({ action: "end", id: hold.id });
    expect(yield* second.next).toMatchObject({ status: "granted", position: 0 });
    yield* second.end;
    expect(yield* queue.snapshot).toMatchObject({ active: [], waiting: [] });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "holds a queued device or game call open until its turn; a cancelled device call leaves the line, a game leaves on release",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const queue = yield* MachineQueue.makeWithHost(
        environmentId,
        (id) => Effect.succeed(liveThreadShell(id)),
        Effect.succeed([]),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      yield* queue.setSimulatorLimit(1);
      const simulator = (id: string) => ({
        id: DeviceId.make(id),
        name: id,
        platform: "ios" as const,
        physical: false,
        hostId: DeviceHostId.make("local"),
        version: "26.0",
        booted: false,
      });
      const ready = {
        hostId: DeviceHostId.make("local"),
        devices: { list: Effect.succeed({ devices: [] }) },
      } as unknown as DeviceReadiness;
      const open = (thread: string, device: string) =>
        queue.acquireSimulator({
          threadId: ThreadId.make(thread),
          device: simulator(device),
          ready,
          booted: [],
          waitMs: MachineQueue.QUEUE_WAIT_MS,
        });
      const first = yield* open("first", "a");
      const second = yield* open("second", "b").pipe(Effect.forkChild({ startImmediately: true }));
      const game = yield* queue
        .game({ ...player, threadId: ThreadId.make("gamer") }, "local", { action: "acquire" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("20 minutes");
      expect((yield* queue.snapshot).waiting.map((e) => e.threadId)).toEqual(["second", "gamer"]);
      yield* Fiber.interrupt(game);
      expect((yield* queue.snapshot).waiting.map((e) => e.threadId)).toEqual(["second", "gamer"]);
      yield* queue.game({ ...player, threadId: ThreadId.make("gamer") }, "local", {
        action: "release",
      });
      expect((yield* queue.snapshot).waiting.map((e) => e.threadId)).toEqual(["second"]);
      yield* first.release;
      yield* TestClock.adjust("2 seconds");
      const lease = yield* Fiber.join(second);
      expect(lease.waited).toBe(true);
      const third = yield* open("third", "c").pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("1 minute");
      expect((yield* queue.snapshot).waiting.map((e) => e.threadId)).toEqual(["third"]);
      yield* Fiber.interrupt(third);
      expect((yield* queue.snapshot).waiting).toEqual([]);
      yield* lease.release;
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("keeps a waiting simulator's place while a slow device listing runs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const queue = yield* MachineQueue.makeWithHost(
      environmentId,
      (id) => Effect.succeed(liveThreadShell(id)),
      Effect.succeed([]),
    ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    yield* queue.setSimulatorLimit(1);
    const ready = {
      hostId: DeviceHostId.make("local"),
      devices: { list: Effect.sleep("90 seconds").pipe(Effect.as({ devices: [] })) },
    } as unknown as DeviceReadiness;
    const open = (thread: string, device: string) =>
      queue.acquireSimulator({
        threadId: ThreadId.make(thread),
        device: {
          id: DeviceId.make(device),
          name: device,
          platform: "ios" as const,
          physical: false,
          hostId: DeviceHostId.make("local"),
          version: "26.0",
          booted: false,
        },
        ready,
        booted: [],
        waitMs: MachineQueue.QUEUE_WAIT_MS,
      });
    yield* open("first", "a");
    yield* open("second", "b").pipe(Effect.forkChild({ startImmediately: true }));
    const [queued] = (yield* queue.snapshot).waiting;
    yield* TestClock.adjust("80 seconds");
    expect((yield* queue.snapshot).waiting).toEqual([queued]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const entry = (deviceId: string, kind: "simulator" | "game" = "simulator") => ({
  id: deviceId,
  kind,
  environmentId: "here",
  threadId,
  title: "Agent",
  since: 0,
  ...(kind === "simulator" ? { deviceId } : {}),
});

it("shuts down the newest simulators that hold no slot once the machine is past its limit", () => {
  const booted = [
    { id: "old", ageMs: 9_000 },
    { id: "newest", ageMs: 1_000 },
    { id: "middle", ageMs: 5_000 },
  ];
  const limit = (simulatorLimit: number, active: ReturnType<typeof entry>[] = []) =>
    MachineQueue.simulatorsOverLimit({ simulatorLimit, active, waiting: [] }, booted);
  expect(limit(3)).toEqual([]);
  expect(limit(2)).toEqual(["newest"]);
  expect(limit(1)).toEqual(["middle", "newest"]);
  expect(limit(2, [entry("newest")])).toEqual(["middle"]);
  expect(limit(2, [entry("newest"), entry("middle")])).toEqual(["old"]);
  expect(limit(2, [entry("elsewhere"), entry("middle")])).toEqual(["old", "newest"]);
  expect(limit(4, [entry("game", "game")])).toEqual(["old", "middle", "newest"]);
});

it.effect("keeps a simulator opened through the queue and stops one booted around it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const queue = yield* MachineQueue.makeWithHost(
      environmentId,
      (id) => Effect.succeed(liveThreadShell(id)),
      Effect.succeed([]),
    ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    yield* queue.setSimulatorLimit(1);
    const device = {
      id: DeviceId.make("held"),
      name: "Held",
      platform: "ios" as const,
      physical: false,
      hostId: DeviceHostId.make("local"),
      version: "26.0",
      booted: false,
    };
    yield* queue.acquireSimulator({
      threadId,
      device,
      ready: { hostId: device.hostId } as DeviceReadiness,
      booted: [],
    });
    const stopped: string[] = [];
    const enforce = MachineQueue.enforceSimulatorLimit({
      snapshot: queue.snapshot,
      booted: Effect.succeed([
        { id: "held", ageMs: 1_000 },
        { id: "script", ageMs: 60_000 },
      ]),
      shutdown: (id) => Effect.sync(() => stopped.push(id) > 0),
    });
    expect(yield* enforce).toEqual(["script"]);
    expect(stopped).toEqual(["script"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("rereads the queue before each shutdown so a simulator taken meanwhile survives", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped();
    const queue = yield* MachineQueue.makeWithHost(
      environmentId,
      (id) => Effect.succeed(liveThreadShell(id)),
      Effect.succeed([]),
    ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
    yield* queue.setSimulatorLimit(1);
    let booted = [
      { id: "old", ageMs: 9_000 },
      { id: "middle", ageMs: 5_000 },
      { id: "newest", ageMs: 1_000 },
    ];
    const take = queue.acquireSimulator({
      threadId,
      device: {
        id: DeviceId.make("middle"),
        name: "Middle",
        platform: "ios",
        physical: false,
        hostId: DeviceHostId.make("local"),
        version: "26.0",
        booted: true,
      },
      ready: { hostId: DeviceHostId.make("local") } as DeviceReadiness,
      booted: [],
    });
    const stopped: string[] = [];
    const enforce = MachineQueue.enforceSimulatorLimit({
      snapshot: queue.snapshot,
      booted: Effect.sync(() => booted),
      shutdown: (id) =>
        Effect.gen(function* () {
          stopped.push(id);
          booted = booted.filter((device) => device.id !== id);
          if (id === "newest") yield* Effect.orDie(take);
          return true;
        }),
    });
    yield* enforce;
    yield* enforce;
    yield* enforce;
    expect(stopped).toEqual(["newest", "old"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("moves on to the next simulator when one will not shut down", () =>
  Effect.gen(function* () {
    const attempts: string[] = [];
    const enforce = MachineQueue.enforceSimulatorLimit({
      snapshot: Effect.succeed({ simulatorLimit: 1, active: [], waiting: [] }),
      booted: Effect.succeed([
        { id: "old", ageMs: 9_000 },
        { id: "middle", ageMs: 5_000 },
        { id: "stuck", ageMs: 1_000 },
      ]),
      shutdown: (id) => Effect.sync(() => attempts.push(id) > 0 && id !== "stuck"),
    });
    yield* enforce;
    yield* enforce;
    yield* TestClock.adjust("6 minutes");
    yield* enforce;
    expect(attempts).toEqual(["stuck", "middle", "stuck"]);
  }),
);

it.effect(
  "reconciles an owned reservation after restart and releases on confirmed completion",
  () =>
    Effect.gen(function* () {
      const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      let done = false;
      const child = ThreadId.make("child");
      const delegated = ThreadId.make("delegated");
      const nested = ThreadId.make("nested");
      const fork = ThreadId.make("fork");
      const remote = ThreadId.make("remote");
      const make = MachineQueue.makeWithHost(
        environmentId,
        (id) =>
          Effect.succeed({
            ...liveThreadShell(id),
            ...(done ? { activeRunId: null } : {}),
            ...(id === delegated || id === remote
              ? {
                  delegatedFrom: {
                    threadId,
                    environmentId: id === remote ? EnvironmentId.make("elsewhere") : environmentId,
                    title: "owner",
                  },
                }
              : {}),
            ...(id === nested || id === child || id === fork
              ? {
                  lineage: {
                    rootThreadId: threadId,
                    parentThreadId: id === nested ? delegated : threadId,
                    relationshipToParent: id === fork ? ("fork" as const) : ("subagent" as const),
                  },
                }
              : {}),
          }),
        Effect.succeed([]),
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
      const first = yield* make;
      const other = ThreadId.make("other");
      yield* first
        .configureReservation({
          action: "reserveRun",
          scope: "machine",
          threadId,
          runId: "superseded",
        })
        .pipe(Effect.flip);
      const initial = yield* first.configureReservation({
        action: "reserveRun",
        scope: "machine",
        threadId,
        runId: liveThreadShell(threadId).activeRunId!,
      });
      yield* TestClock.adjust("4 minutes");
      const second = yield* make;
      expect(yield* second.blocked(threadId)).toBe(false);
      expect((yield* second.snapshot).reservation?.expiresAt).toBeGreaterThan(initial!.expiresAt);
      yield* TestClock.adjust("2 minutes");
      expect(yield* second.blocked(other)).toBe(true);
      expect(yield* second.blocked()).toBe(true);
      expect(yield* second.ancestorsOf(nested)).toEqual([delegated, threadId]);
      for (const id of [child, delegated, nested]) expect(yield* second.blocked(id)).toBe(false);
      for (const id of [fork, remote]) expect(yield* second.blocked(id)).toBe(true);
      expect(
        (yield* second.game({ ...player, threadId: other }, "local", {
          action: "acquire",
          waitMs: 0,
        })).status,
      ).toBe("waiting");
      expect(
        (yield* second.game({ ...player, threadId: nested }, "local", {
          action: "acquire",
          waitMs: 0,
        })).status,
      ).toBe("granted");
      const caller = (id: ThreadId) => ({
        threadId: id,
        runId: liveThreadShell(id).activeRunId!,
        environmentId,
      });
      const end = { action: "end", id: initial!.id } as const;
      for (const identity of [
        caller(fork),
        caller(remote),
        caller(other),
        { ...caller(child), environmentId: EnvironmentId.make("elsewhere") },
      ]) {
        expect(
          (yield* second.controlReservation(end, identity).pipe(Effect.flip)).message,
        ).toContain("own");
      }
      expect((yield* second.reservation)?.id).toBe(initial!.id);
      yield* second.controlReservation(end, caller(nested));
      const timed = yield* first.configureReservation({
        action: "reserve",
        threadId,
        scope: "machine",
        minutes: 5,
      });
      const extend = { action: "extend", id: timed!.id, minutes: 1 } as const;
      yield* second.controlReservation(extend, caller(other)).pipe(Effect.flip);
      expect((yield* second.controlReservation(extend, caller(child)))?.expiresAt).toBe(
        timed!.expiresAt + 60000,
      );
      done = true;
      expect(yield* second.blocked(other)).toBe(false);
      expect(yield* second.blocked()).toBe(false);
      expect((yield* first.snapshot).reservation).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
);
