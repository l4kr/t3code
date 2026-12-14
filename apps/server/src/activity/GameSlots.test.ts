import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as GameSlots from "./GameSlots.ts";
import * as MachineQueue from "./MachineQueue.ts";

const environmentId = EnvironmentId.make("here");

type FakeThread = {
  -readonly [
    K in "activeRunId" | "pendingBackgroundTasks" | "archivedAt" | "deletedAt"
  ]: OrchestrationV2ThreadShell[K];
};

const caller = (name: string): GameSlots.GameSlotCaller => ({
  environmentId,
  requestNamespace: `provider:${name}`,
  threadId: ThreadId.make(name),
  title: name,
  providerSessionId: `session:${name}`,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
});

const world = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  let saved: string | undefined;
  const home = yield* fs.makeTempDirectoryScoped();
  const threads = new Map<string, FakeThread>();
  const wakes: Array<Extract<OrchestrationV2Command, { type: "message.dispatch" }>> = [];
  let failedWakes = 0;
  const rejected = new Set<string>();
  const remoteCalls: unknown[] = [];
  let remoteAnswer: (params: GameSlots.GameParams) => GameSlots.GameResult = () => ({
    status: "waiting",
    position: 1,
  });
  const queue = yield* MachineQueue.makeWithHost(
    environmentId,
    () => Effect.succeed(null),
    Effect.succeed([]),
  ).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
  const thread = (name: string, running = true) => {
    const state: FakeThread = {
      activeRunId: running ? RunId.make(`run:${name}`) : null,
      pendingBackgroundTasks: [],
      archivedAt: null,
      deletedAt: null,
    };
    threads.set(name, state);
    return state;
  };
  const start = Effect.fn("test.startGameSlots")(function* (scope: Scope.Scope) {
    const slots = yield* GameSlots.make({
      load: Effect.sync(() => saved),
      save: (text) =>
        Effect.sync(() => {
          saved = text;
        }),
      local: (who, params) => queue.game(who, "local", params),
      remote: (_who, target, params) =>
        Effect.sync(() => {
          remoteCalls.push({ target, ...params });
          return remoteAnswer(params);
        }),
      getThreadShell: (threadId) => Effect.succeed(threads.get(threadId) ?? null),
      dispatch: (command) =>
        Effect.suspend(() => {
          if (failedWakes > 0) {
            failedWakes--;
            rejected.add(command.commandId);
          }
          if (rejected.has(command.commandId))
            return Effect.fail({ message: "The command was rejected." });
          wakes.push(command);
          return Effect.void;
        }),
    }).pipe(Scope.provide(scope));
    yield* slots.resume.pipe(Scope.provide(scope));
    return slots;
  });
  return {
    queue,
    thread,
    wakes,
    remoteCalls,
    failWakes: (count: number) => {
      failedWakes = count;
    },
    answerRemote: (answer: typeof remoteAnswer) => {
      remoteAnswer = answer;
    },
    start,
    snapshot: Effect.map(queue.snapshot, (snapshot) => ({
      active: snapshot.active.map((entry) => entry.threadId),
      waiting: snapshot.waiting.map((entry) => entry.threadId),
    })),
  };
});

it.effect(
  "an agent waits hours behind another agent's game without polling, then is woken once and takes the slot",
  () =>
    Effect.gen(function* () {
      const w = yield* world;
      const slots = yield* w.start(yield* Effect.scope);
      w.thread("holder");
      const holder = yield* slots.acquire(caller("holder"), null);
      expect(holder.status).toBe("granted");
      const waiter = w.thread("waiter");
      const queued = yield* slots.acquire(caller("waiter"), null);
      expect(queued).toMatchObject({ status: "waiting", position: 1 });
      expect(queued.next).toContain("End your turn");
      waiter.activeRunId = null;

      yield* TestClock.adjust("3 hours");
      expect(yield* w.snapshot).toEqual({ active: ["holder"], waiting: ["waiter"] });
      expect(w.wakes).toEqual([]);

      yield* slots.release(caller("holder"), null, holder.leaseId);
      yield* TestClock.adjust("5 seconds");
      expect(yield* w.snapshot).toEqual({ active: ["waiter"], waiting: [] });
      expect(w.wakes).toHaveLength(1);
      expect(w.wakes[0]).toMatchObject({
        threadId: ThreadId.make("waiter"),
        dispatchMode: { type: "queue_after_active" },
        notification: { source: { kind: "system" } },
      });
      expect(w.wakes[0]?.text).toContain("t3_game_slot acquire");

      waiter.activeRunId = RunId.make("run:waiter-woken");
      const taken = yield* slots.acquire(caller("waiter"), null);
      expect(taken.status).toBe("granted");
      yield* TestClock.adjust("1 hour");
      expect(yield* w.snapshot).toEqual({ active: ["waiter"], waiting: [] });
      expect(w.wakes).toHaveLength(1);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a server restart keeps the holder's slot and everyone's place, and the next in line is still woken",
  () =>
    Effect.gen(function* () {
      const w = yield* world;
      const first = yield* Scope.make();
      const before = yield* w.start(first);
      w.thread("holder");
      const holder = yield* before.acquire(caller("holder"), null);
      w.thread("second", false);
      w.thread("third", false);
      yield* before.acquire(caller("second"), null);
      yield* before.acquire(caller("third"), null);
      yield* Scope.close(first, Exit.void);

      yield* TestClock.adjust("2 minutes");
      const after = yield* w.start(yield* Effect.scope);
      yield* TestClock.adjust("10 minutes");
      expect(yield* w.snapshot).toEqual({ active: ["holder"], waiting: ["second", "third"] });

      yield* after.release(caller("holder"), null, holder.leaseId);
      yield* TestClock.adjust("5 seconds");
      expect(yield* w.snapshot).toEqual({ active: ["second"], waiting: ["third"] });
      expect(w.wakes.map((wake) => wake.threadId)).toEqual([ThreadId.make("second")]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "a holder keeps the slot while it waits on background work between turns, and an idle one lets it go",
  () =>
    Effect.gen(function* () {
      const w = yield* world;
      const slots = yield* w.start(yield* Effect.scope);
      const holder = w.thread("holder");
      yield* slots.acquire(caller("holder"), null);
      w.thread("waiter", false);
      yield* slots.acquire(caller("waiter"), null);

      holder.activeRunId = null;
      holder.pendingBackgroundTasks = [{ taskId: "build", kind: "command", awaited: true }];
      yield* TestClock.adjust("2 hours");
      expect(yield* w.snapshot).toEqual({ active: ["holder"], waiting: ["waiter"] });

      holder.pendingBackgroundTasks = [];
      yield* TestClock.adjust("5 minutes");
      expect(yield* w.snapshot).toEqual({ active: ["waiter"], waiting: [] });
      expect(w.wakes.map((wake) => wake.threadId)).toEqual([ThreadId.make("waiter")]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a woken thread that never takes its slot passes it to the next in line", () =>
  Effect.gen(function* () {
    const w = yield* world;
    const slots = yield* w.start(yield* Effect.scope);
    w.thread("holder");
    const holder = yield* slots.acquire(caller("holder"), null);
    w.thread("ignorer", false);
    w.thread("next", false);
    yield* slots.acquire(caller("ignorer"), null);
    yield* slots.acquire(caller("next"), null);
    yield* slots.release(caller("holder"), null, holder.leaseId);
    yield* TestClock.adjust("5 seconds");
    expect(yield* w.snapshot).toEqual({ active: ["ignorer"], waiting: ["next"] });

    yield* TestClock.adjust("5 minutes");
    expect(yield* w.snapshot).toEqual({ active: ["next"], waiting: [] });
    expect(w.wakes.map((wake) => wake.threadId)).toEqual([
      ThreadId.make("ignorer"),
      ThreadId.make("next"),
    ]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a wake that fails to send is sent again while the slot stays reserved", () =>
  Effect.gen(function* () {
    const w = yield* world;
    const slots = yield* w.start(yield* Effect.scope);
    w.thread("holder");
    const holder = yield* slots.acquire(caller("holder"), null);
    w.thread("waiter");
    yield* slots.acquire(caller("waiter"), null);
    w.failWakes(1);
    yield* slots.release(caller("holder"), null, holder.leaseId);
    yield* TestClock.adjust("5 seconds");
    expect(w.wakes).toEqual([]);
    yield* TestClock.adjust("20 seconds");
    expect(w.wakes.map((wake) => wake.threadId)).toEqual([ThreadId.make("waiter")]);
    yield* TestClock.adjust("2 minutes");
    expect(w.wakes).toHaveLength(1);
    expect(yield* w.snapshot).toEqual({ active: ["waiter"], waiting: [] });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a reservation the thread was never told about waits until the wake lands", () =>
  Effect.gen(function* () {
    const w = yield* world;
    const slots = yield* w.start(yield* Effect.scope);
    w.thread("holder");
    const holder = yield* slots.acquire(caller("holder"), null);
    w.thread("waiter", false);
    yield* slots.acquire(caller("waiter"), null);
    w.failWakes(100);
    yield* slots.release(caller("holder"), null, holder.leaseId);
    yield* TestClock.adjust("20 minutes");
    expect(yield* w.snapshot).toEqual({ active: ["waiter"], waiting: [] });
    expect(w.wakes).toEqual([]);
    w.failWakes(0);
    yield* TestClock.adjust("20 seconds");
    expect(w.wakes.map((wake) => wake.threadId)).toEqual([ThreadId.make("waiter")]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("a waiting thread leaves the line when it releases or is archived", () =>
  Effect.gen(function* () {
    const w = yield* world;
    const slots = yield* w.start(yield* Effect.scope);
    w.thread("holder");
    const holder = yield* slots.acquire(caller("holder"), null);
    w.thread("quitter", false);
    const archived = w.thread("archived", false);
    yield* slots.acquire(caller("quitter"), null);
    yield* slots.acquire(caller("archived"), null);
    expect(yield* w.snapshot).toEqual({ active: ["holder"], waiting: ["quitter", "archived"] });

    yield* slots.release(caller("quitter"), null);
    archived.archivedAt = DateTime.makeUnsafe("2026-12-14T12:00:00.000Z");
    yield* TestClock.adjust("2 minutes");
    expect(yield* w.snapshot).toEqual({ active: ["holder"], waiting: [] });
    yield* slots.release(caller("holder"), null, holder.leaseId);
    yield* TestClock.adjust("1 minute");
    expect(w.wakes).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("waits on a linked machine's slot for the agent, then wakes it and keeps the slot", () =>
  Effect.gen(function* () {
    const w = yield* world;
    const slots = yield* w.start(yield* Effect.scope);
    const target = EnvironmentId.make("game-pc");
    const agent = w.thread("remote-agent");
    let free = false;
    w.answerRemote((params) =>
      params.action === "acquire" && !free
        ? { status: "waiting", position: 2 }
        : params.action === "release"
          ? { status: "released", position: 0 }
          : { status: "granted", position: 0, leaseId: "pc-lease" },
    );
    const queued = yield* slots.acquire(caller("remote-agent"), target, {
      status: "waiting",
      position: 2,
    });
    expect(queued.next).toContain("End your turn");
    agent.activeRunId = null;
    yield* TestClock.adjust("4 hours");
    expect(w.wakes).toEqual([]);

    free = true;
    yield* TestClock.adjust("1 minute");
    expect(w.wakes).toHaveLength(1);
    expect(w.wakes[0]?.text).toContain(`environmentId ${target}`);
    agent.activeRunId = RunId.make("run:remote-woken");
    expect((yield* slots.acquire(caller("remote-agent"), target)).status).toBe("granted");
    yield* TestClock.adjust("1 minute");
    expect(w.remoteCalls).toContainEqual({ target, action: "renew", leaseId: "pc-lease" });
    yield* slots.release(caller("remote-agent"), target, "pc-lease");
    expect(w.remoteCalls.at(-1)).toEqual({ target, action: "release", leaseId: "pc-lease" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
