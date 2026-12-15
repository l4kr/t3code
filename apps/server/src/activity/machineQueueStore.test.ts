import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";

import { hostQueueScript, transact, type QueueCommand } from "./machineQueueStore.ts";

const fixture = () => {
  const db = new NodeSqlite.DatabaseSync(":memory:");
  let now = 0;
  const run = (command: QueueCommand) => transact(db, command, now);
  const acquire = (thread: string, deviceId?: string, booted: string[] = []) =>
    run({
      action: "acquire",
      owner: thread,
      request: {
        threadId: ThreadId.make(thread),
        environmentId: "home",
        title: thread,
        ...(deviceId ? { kind: "simulator", deviceId } : { kind: "game" }),
      },
      booted,
    });
  const release = (owner: string, id?: string) =>
    run({ action: "release", owner, ...(id ? { id } : {}) });
  return {
    run,
    acquire,
    release,
    advance: (ms: number) => {
      now += ms;
    },
    [Symbol.dispose]: () => db.close(),
  };
};

const gameRequest = (thread: string) => ({
  threadId: ThreadId.make(thread),
  environmentId: "home",
  title: thread,
  kind: "game" as const,
});

const decodePosition = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ position: Schema.Int })),
);

describe("one line per machine", () => {
  it.live(
    "serializes independent device hosts and the local server against one machine's limit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const attempts = yield* Effect.forEach(
          ["a", "b", "c", "d", "e"],
          (owner) =>
            Effect.gen(function* () {
              const script = hostQueueScript({
                action: "acquire",
                owner,
                booted: [],
                request: {
                  kind: "simulator",
                  deviceId: owner,
                  threadId: ThreadId.make(owner),
                  environmentId: owner,
                  title: "Agent",
                },
              });
              const stdout = yield* spawner.string(
                ChildProcess.make(process.execPath, ["--experimental-sqlite", "-"], {
                  env: { HOME: home, USERPROFILE: home },
                  extendEnv: true,
                  stdin: Stream.encodeText(Stream.make(script)),
                }),
              );
              return (yield* decodePosition(stdout)).position;
            }),
          { concurrency: "unbounded" },
        );
        expect(attempts.sort()).toEqual([0, 0, 1, 2, 3]);
        using db = new NodeSqlite.DatabaseSync(path.join(home, ".t3", "machine-queue.sqlite"));
        const result = transact(
          db,
          {
            action: "acquire",
            owner: "player",
            request: {
              kind: "game",
              threadId: ThreadId.make("local"),
              environmentId: "target",
              title: "Game",
            },
            booted: [],
          },
          0,
        );
        expect(result.position).toBe(4);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it("makes five threads take turns and blocks later simulators behind a game even with a spare seat", () => {
    using queue = fixture();
    const first = queue.acquire("a", "phone");
    expect(first.position).toBe(0);
    expect(queue.acquire("b", "tablet").position).toBe(0);
    expect(queue.acquire("c").position).toBe(1);
    expect(queue.acquire("d", "other").position).toBe(2);
    expect(queue.acquire("e").position).toBe(3);
    expect(queue.acquire("a", "phone").id).toBe(first.id);
    queue.release("b");
    expect(queue.acquire("d", "other").position).toBe(2);
    queue.release("a");
    expect(queue.acquire("c", undefined, ["user-boot"]).position).toBe(1);
    expect(queue.acquire("c").position).toBe(0);
    expect(queue.acquire("e").position).toBe(2);
    queue.release("c");
    expect(queue.acquire("e").position).toBe(2);
    expect(queue.acquire("d", "other").position).toBe(0);
    expect(queue.acquire("e").position).toBe(1);
    queue.release("d");
    expect(queue.acquire("e").position).toBe(0);
  });

  it("counts external boots once, serializes an individual device, and applies a lower limit without eviction", () => {
    using queue = fixture();
    queue.run({ action: "limit", limit: 3 });
    const boots = ["phone", "user"];
    expect(queue.acquire("a", "phone", boots).position).toBe(0);
    expect(queue.acquire("b", "tablet", boots).position).toBe(0);
    expect(queue.acquire("c", "phone", boots).position).toBe(1);
    expect(queue.run({ action: "limit", limit: 1 }).snapshot.active).toHaveLength(2);
    queue.release("a");
    expect(queue.acquire("c", "phone").position).toBe(1);
    queue.release("b");
    expect(queue.acquire("c", "phone").position).toBe(0);
    expect(queue.acquire("d", "user", boots).position).toBe(1);
    expect(() => queue.run({ action: "limit", limit: -1 })).toThrow();
    expect(queue.run({ action: "snapshot" }).snapshot.simulatorLimit).toBe(1);
    expect(queue.run({ action: "limit", limit: 0 }).snapshot.simulatorLimit).toBe(0);
  });

  it("does not revive a cancelled game when its process scan finishes", () => {
    using queue = fixture();
    const request = {
      request: {
        threadId: ThreadId.make("a"),
        environmentId: "home",
        title: "A",
        kind: "game" as const,
      },
      owner: "a",
      booted: [],
    };
    const first = queue.run({ ...request, action: "join" });
    queue.release("a");
    const later = queue.run({ ...request, action: "acquire", id: first.id! });
    expect(later.position).toBeNull();
    expect(later.snapshot.active).toEqual([]);
  });

  it("admits real devices at once without spending a simulator seat or touching games", () => {
    using queue = fixture();
    queue.run({ action: "limit", limit: 1 });
    const useReal = (owner: string, exclusive?: boolean) =>
      queue.run({
        action: "acquire",
        owner,
        ...(exclusive ? { exclusive } : {}),
        request: {
          kind: "device",
          deviceId: "serial",
          threadId: ThreadId.make(owner),
          environmentId: "home",
          title: owner,
          label: "Pixel",
        },
        booted: [],
      });
    expect(queue.acquire("game").position).toBe(0);
    expect(queue.acquire("sim", "phone").position).toBe(1);
    const real = useReal("a");
    expect(real.position).toBe(0);
    expect(useReal("b").position).toBe(0);
    expect(useReal("c", true)).toMatchObject({ id: null, position: null });
    expect(useReal("a", true)).toMatchObject({ id: real.id, position: 0 });
    expect(real.snapshot.active.map((entry) => entry.kind)).toEqual(["game"]);
    queue.release("game");
    expect(queue.acquire("sim", "phone").position).toBe(0);
    const snapshot = queue.run({ action: "snapshot" }).snapshot;
    expect(snapshot.devices?.map((entry) => entry.threadId)).toEqual(["a", "b"]);
    queue.advance(100_000);
    queue.run({ action: "renew", owner: "a", id: real.id! });
    queue.advance(30_000);
    queue.release("b");
    expect(queue.run({ action: "snapshot" }).snapshot.devices).toEqual([
      expect.objectContaining({ threadId: "a", deviceId: "serial", label: "Pixel" }),
    ]);
    queue.release("a", real.id!);
    expect(queue.run({ action: "snapshot" }).snapshot.devices).toEqual([]);
  });

  it("keeps real-device use written next to a server that predates it", () => {
    using db = new NodeSqlite.DatabaseSync(":memory:");
    db.exec("CREATE TABLE queue (id INTEGER PRIMARY KEY, state TEXT NOT NULL)");
    db.prepare("INSERT INTO queue VALUES(1,?)").run(JSON.stringify({ limit: 2, tickets: [] }));
    const result = transact(
      db,
      {
        action: "acquire",
        owner: "a",
        request: {
          kind: "device",
          deviceId: "serial",
          threadId: ThreadId.make("a"),
          environmentId: "home",
          title: "A",
        },
        booted: [],
      },
      0,
    );
    expect(result.position).toBe(0);
    const stored = JSON.parse(String(db.prepare("SELECT state FROM queue").get()?.state));
    expect(stored.tickets).toEqual([]);
    expect(stored.devices).toHaveLength(1);
  });

  it("lets a thread past one that waits for a simulator another thread holds", () => {
    using queue = fixture();
    expect(queue.acquire("a", "phone").position).toBe(0);
    expect(queue.acquire("b", "phone").position).toBe(1);
    expect(queue.acquire("c", "tablet").position).toBe(0);
    expect(queue.acquire("d", "watch").position).toBe(2);
    expect(queue.acquire("e").position).toBe(3);
    queue.release("a");
    expect(queue.acquire("d", "watch").position).toBe(2);
    expect(queue.acquire("b", "phone").position).toBe(0);
  });

  it("drops a waiting request within a minute once nobody asks for it", () => {
    using queue = fixture();
    queue.run({ action: "limit", limit: 1 });
    const held = queue.acquire("a", "phone");
    expect(queue.acquire("b", "tablet").position).toBe(1);
    expect(queue.acquire("c", "watch").position).toBe(2);
    queue.advance(61_000);
    queue.run({ action: "renew", owner: "a", id: held.id! });
    expect(queue.acquire("c", "watch").position).toBe(1);
  });

  it("keeps a game's slot and its line for five minutes of silence, so a server restart loses neither", () => {
    using queue = fixture();
    const held = queue.acquire("player");
    expect(held.position).toBe(0);
    expect(
      queue.run({ action: "join", owner: "waiter", request: gameRequest("waiter"), booted: [] })
        .position,
    ).toBe(1);
    queue.advance(4 * 60_000);
    const snapshot = queue.run({ action: "snapshot" }).snapshot;
    expect(snapshot.active.map((entry) => entry.threadId)).toEqual(["player"]);
    expect(snapshot.waiting.map((entry) => entry.threadId)).toEqual(["waiter"]);
    queue.advance(2 * 60_000);
    expect(queue.run({ action: "snapshot" }).snapshot).toMatchObject({ active: [], waiting: [] });
  });

  it("expires abandoned requests and protects a replacement from late cleanup or a different owner", () => {
    using queue = fixture();
    const old = queue.acquire("a");
    queue.acquire("b");
    queue.release("b", old.id!);
    expect(queue.acquire("c").position).toBe(2);
    queue.advance(600_000);
    const next = queue.acquire("a");
    expect(next.id).not.toBe(old.id);
    queue.release("a", old.id!);
    expect(queue.acquire("c").position).toBe(1);
    queue.release("c");
    expect(queue.run({ action: "snapshot" }).snapshot.waiting).toEqual([]);
    queue.advance(60_000);
    queue.run({ action: "renew", owner: "a", id: next.id! });
    queue.advance(70_000);
    expect(queue.acquire("b", "phone").position).toBe(1);
  });
});
