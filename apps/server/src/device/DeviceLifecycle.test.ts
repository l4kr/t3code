import { describe, expect, it } from "@effect/vitest";
import { DeviceId, LOCAL_DEVICE_HOST_ID, ThreadId } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import type { ProcessRow } from "../activity/deviceProcesses.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DeviceHost from "./DeviceHost.ts";
import { makeDeviceHubOperations } from "./DeviceHubOperations.ts";
import { memoryOwnershipStore, type OwnedDevice } from "./DeviceOwnership.ts";
import * as DeviceService from "./DeviceService.ts";

const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const PHONE = DeviceId.make("11111111-1111-4111-8111-111111111111");
const TABLET = DeviceId.make("22222222-2222-4222-8222-222222222222");
const RUNTIME =
  "/Library/Developer/CoreSimulator/Volumes/iOS/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27.2.simruntime/Contents/Resources/RuntimeRoot";
const agentThread = ThreadId.make("agent-thread");
const otherThread = ThreadId.make("other-thread");

interface FakeSimulator {
  readonly id: DeviceId;
  readonly name: string;
  booted: boolean;
}

const makeMac = Effect.fn("makeMac")(function* (
  options: {
    readonly booted?: ReadonlyArray<DeviceId>;
    readonly owned?: ReadonlyArray<OwnedDevice>;
    /** The hub has not started since l4code did. */
    readonly hubStopped?: boolean;
  } = {},
) {
  const simulators = new Map<DeviceId, FakeSimulator>([
    [PHONE, { id: PHONE, name: "iPhone 18 Pro", booted: false }],
    [TABLET, { id: TABLET, name: "My own iPad", booted: false }],
  ]);
  let rows: Array<ProcessRow> = [];
  let nextPid = 1000;
  const startProcesses = (udid: string) => {
    const root = nextPid++;
    rows.push(
      {
        pid: root,
        ppid: 1,
        cpuTimeMs: 0,
        cpuPercent: 0,
        memoryBytes: 0,
        command: `launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/${udid}/data/var/run/launchd_bootstrap.plist`,
      },
      {
        pid: nextPid++,
        ppid: root,
        cpuTimeMs: 0,
        cpuPercent: 0,
        memoryBytes: 0,
        command: `${RUNTIME}/System/Library/Frameworks/WebKit.framework/com.apple.WebKit.WebContent`,
      },
    );
  };
  const rootOf = (udid: string) =>
    rows.find((row) => row.command.startsWith("launchd_sim") && row.command.includes(udid))?.pid;
  for (const id of options.booted ?? []) {
    simulators.get(id)!.booted = true;
    startProcesses(id);
  }
  const behaviour = {
    shutdown: "ok" as "ok" | "hang" | "reject",
    psFails: false,
    shutdowns: [] as Array<string>,
    kills: [] as Array<number>,
    deleted: [] as Array<string>,
    /** Runs once, during the next device listing. */
    onList: undefined as Effect.Effect<unknown> | undefined,
    onAttach: undefined as Effect.Effect<unknown> | undefined,
    onShutdown: undefined as ((udid: string) => void) | undefined,
  };
  const powerOff = (udid: string) => {
    const simulator = simulators.get(DeviceId.make(udid));
    if (simulator) simulator.booted = false;
    const root = rootOf(udid);
    rows = rows.filter((row) => row.pid !== root && row.ppid !== root);
  };
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const path = new URL(request.url).pathname;
      const body =
        request.body._tag === "Uint8Array"
          ? decodeBody(new TextDecoder().decode(request.body.body))
          : {};
      if (path === "/api/devices" && behaviour.onList) {
        const hook = behaviour.onList;
        behaviour.onList = undefined;
        yield* hook;
      }
      if (path === "/api/devices")
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            emulators: [],
            simulators: [...simulators.values()].map((simulator) => ({
              ...simulator,
              platform: "ios",
              version: "iOS 27.2",
              physical: false,
            })),
          }),
        );
      if (path === "/api/devices/boot") {
        simulators.get(DeviceId.make(body.id!))!.booted = true;
        startProcesses(body.id!);
        return HttpClientResponse.fromWeb(request, Response.json({ ok: true, id: body.id }));
      }
      if (path === "/vendor/serve-sim/grid/api/start") {
        if (behaviour.onAttach) {
          const hook = behaviour.onAttach;
          behaviour.onAttach = undefined;
          yield* hook;
        }
        return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
      }
      if (path === "/vendor/serve-sim/grid/api/shutdown") {
        behaviour.shutdowns.push(body.udid!);
        behaviour.onShutdown?.(body.udid!);
        if (behaviour.shutdown === "hang") return yield* Effect.never;
        if (behaviour.shutdown === "reject")
          return HttpClientResponse.fromWeb(request, Response.json({ ok: false }));
        powerOff(body.udid!);
        return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
      }
      throw new Error(`Unexpected hub path: ${path}`);
    }),
  );
  const run: DeviceHost.DeviceHostReady["run"] = (command, args) =>
    Effect.sync(() => {
      if (command === "ps") {
        if (behaviour.psFails) return { code: 1, stdout: "", stderr: "ps: busy" };
        return {
          code: 0,
          stdout: rows
            .map((row) => `${row.pid} ${row.ppid} 0:00.00 0.0 0 ${row.command}`)
            .join("\n"),
          stderr: "",
        };
      }
      if (command === "kill") {
        const pids = args.slice(1).map(Number);
        behaviour.kills.push(...pids);
        for (const pid of pids) {
          const row = rows.find((candidate) => candidate.pid === pid);
          if (!row) continue;
          const udid = /Devices\/([^/]+)\//.exec(row.command)?.[1];
          rows = rows
            .filter((candidate) => candidate.pid !== pid)
            .map((candidate) => (candidate.ppid === pid ? { ...candidate, ppid: 1 } : candidate));
          if (udid && row.command.startsWith("launchd_sim")) {
            const simulator = simulators.get(DeviceId.make(udid));
            if (simulator) simulator.booted = false;
          }
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (command === "xcrun" && args[1] === "create") {
        const id = DeviceId.make("33333333-3333-4333-8333-333333333333");
        simulators.set(id, { id, name: args[2]!, booted: false });
        return { code: 0, stdout: `${id}\n`, stderr: "" };
      }
      if (command === "xcrun" && args[1] === "delete") {
        behaviour.deleted.push(args[2]!);
        simulators.delete(DeviceId.make(args[2]!));
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });
  const ready: DeviceHost.DeviceHostReady = {
    nodePath: process.execPath,
    hub: { origin: "http://device.test" },
    devices: makeDeviceHubOperations({
      hostId: LOCAL_DEVICE_HOST_ID,
      origin: "http://device.test",
      http,
      run,
      platformAvailable: (platform) => Effect.succeed(platform === "ios"),
      avdsAvailable: Effect.succeed(false),
    }),
    helpers: { serveSimAxSettings: null, serveSimCli: null },
    run,
  };
  let hubStarted = options.hubStopped !== true;
  const host: DeviceHost.DeviceHost["Service"] = {
    id: LOCAL_DEVICE_HOST_ID,
    label: "This Mac",
    summary: Effect.succeed({
      id: LOCAL_DEVICE_HOST_ID,
      kind: "local",
      label: "This Mac",
      platforms: [{ platform: "ios", available: true }],
      hubInstalled: true,
      agentDeviceInstalled: false,
    }),
    platformAvailability: (platform) => Effect.succeed({ platform, available: platform === "ios" }),
    ensureReady: () =>
      Effect.sync(() => {
        hubStarted = true;
        return ready;
      }),
    ensureAgentReady: () => Effect.die("Agent access is not used here"),
    current: Effect.sync(() => (hubStarted ? ready : null)),
    stopAgent: Effect.void,
    stop: Effect.void,
  };
  const ownership = yield* memoryOwnershipStore(options.owned);
  const service = yield* DeviceService.makeWithHosts(
    new Map([[host.id, host]]),
    undefined,
    undefined,
    undefined,
    undefined,
    ownership,
  ).pipe(Effect.provide(NodeCrypto.layer));
  if (hubStarted) yield* service.list;
  /** Someone else restarts the simulator between two listings. */
  const externalReboot = (id: DeviceId) => {
    powerOff(id);
    simulators.get(id)!.booted = true;
    startProcesses(id);
  };
  const isOn = (id: DeviceId) => simulators.get(id)?.booted === true && rootOf(id) !== undefined;
  /** A host process, such as a build naming a simulator; returns a function that ends it. */
  const startHostProcess = (command: string) => {
    const pid = nextPid++;
    rows.push({ pid, ppid: 1, cpuTimeMs: 0, cpuPercent: 0, memoryBytes: 0, command });
    return () => {
      rows = rows.filter((row) => row.pid !== pid);
    };
  };
  return {
    service,
    behaviour,
    rows: () => rows,
    isOn,
    ownership,
    simulators,
    externalReboot,
    startHostProcess,
  };
});

const settings = ServerSettings.layerTest({
  enableDeviceSupport: true,
  enableAgentDeviceAccess: true,
});
const open = (
  service: DeviceService.DeviceService["Service"],
  threadId: ThreadId,
  deviceId: DeviceId,
  openedBy: "user" | "agent",
) => service.open({ threadId, deviceId, platform: "ios" }, { openedBy });

const idleFor = (duration: Duration.Input) =>
  Effect.map(
    Effect.clockWith((clock) => clock.currentTimeMillis),
    (now) => ({
      _tag: "idle" as const,
      since: now - Duration.toMillis(duration),
    }),
  );

/** Runs the release sweep the way the server does: once now, once after the grace. */
const sweep = Effect.fn("sweep")(function* (
  service: DeviceService.DeviceService["Service"],
  use: DeviceService.DeviceUseLookup,
) {
  yield* service.releaseUnused(use);
  yield* TestClock.adjust(DeviceService.UNCLAIMED_DEVICE_GRACE);
  yield* service.releaseUnused(use);
});

describe("device_close with shutdown is honest", () => {
  it.effect("powers off a device this thread never opened", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE] });
      yield* mac.service.close({ threadId: agentThread, deviceId: PHONE, shutdown: true });
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("fails while the device stays on, instead of reporting success", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE] });
      mac.behaviour.shutdown = "reject";
      mac.behaviour.psFails = true;
      const exit = yield* Effect.exit(
        mac.service.close({ threadId: agentThread, deviceId: PHONE, shutdown: true }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(mac.isOn(PHONE)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("refuses to power off a device another thread is using, and changes nothing", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE] });
      yield* open(mac.service, otherThread, PHONE, "agent");
      const exit = yield* Effect.exit(
        mac.service.close({ threadId: agentThread, deviceId: PHONE, shutdown: true }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(mac.isOn(PHONE)).toBe(true);
      expect((yield* mac.service.state).sessions.map((session) => session.threadId)).toEqual([
        otherThread,
      ]);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("powers off a simulator whose graceful shutdown hangs and reaps what it left", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE, TABLET] });
      yield* open(mac.service, agentThread, PHONE, "agent");
      mac.behaviour.shutdown = "hang";
      const closing = yield* Effect.forkChild(
        mac.service.close({ threadId: agentThread, deviceId: PHONE, shutdown: true }),
      );
      yield* TestClock.adjust(Duration.minutes(2));
      expect(Exit.isSuccess(yield* Fiber.await(closing))).toBe(true);
      expect(mac.isOn(PHONE)).toBe(false);
      expect(mac.isOn(TABLET)).toBe(true);
      expect(
        mac.rows().filter((row) => row.ppid === 1 && row.command.includes("RuntimeRoot")),
      ).toEqual([]);
      expect(mac.rows().some((row) => row.command.includes(TABLET))).toBe(true);
    }).pipe(Effect.provide(settings)),
  );
});

describe("devices run only while something needs them", () => {
  it.effect("powers off what l4code booted for an agent once the thread has idled", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      expect(mac.isOn(PHONE)).toBe(true);
      const recent = yield* idleFor(Duration.minutes(5));
      yield* sweep(mac.service, () => Effect.succeed(recent));
      expect(mac.isOn(PHONE)).toBe(true);
      yield* TestClock.adjust(DeviceService.AGENT_DEVICE_IDLE);
      const idle = yield* idleFor(DeviceService.AGENT_DEVICE_IDLE);
      yield* sweep(mac.service, () => Effect.succeed(idle));
      expect((yield* mac.service.state).sessions).toEqual([]);
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps an agent's device while its thread runs", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* TestClock.adjust(Duration.hours(3));
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a device the user opened, however long the thread idles", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "user");
      yield* TestClock.adjust(Duration.days(2));
      const idle = yield* idleFor(Duration.days(2));
      yield* sweep(mac.service, () => Effect.succeed(idle));
      expect(mac.isOn(PHONE)).toBe(true);
      expect((yield* mac.service.state).sessions).toHaveLength(1);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("releases an agent's claim on a device the user booted without turning it off", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [TABLET] });
      yield* open(mac.service, agentThread, TABLET, "agent");
      yield* TestClock.adjust(Duration.days(2));
      const idle = yield* idleFor(Duration.days(2));
      yield* sweep(mac.service, () => Effect.succeed(idle));
      expect((yield* mac.service.state).sessions).toEqual([]);
      expect(mac.isOn(TABLET)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a device l4code booted while another thread still uses it", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* open(mac.service, otherThread, PHONE, "agent");
      yield* TestClock.adjust(DeviceService.AGENT_DEVICE_IDLE);
      const idle = yield* idleFor(DeviceService.AGENT_DEVICE_IDLE);
      yield* sweep(mac.service, (thread) =>
        thread === agentThread ? Effect.succeed(idle) : Effect.succeed({ _tag: "active" }),
      );
      expect(mac.isOn(PHONE)).toBe(true);
      expect((yield* mac.service.state).sessions.map((session) => session.threadId)).toEqual([
        otherThread,
      ]);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("a settled or deleted thread lets go of every device, the user's too", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "user");
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "ended", dataExpired: false }));
      expect((yield* mac.service.state).sessions).toEqual([]);
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("closing the panel powers off what l4code booted after a short grace", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "user");
      yield* mac.service.close({ threadId: agentThread, deviceId: PHONE });
      expect(mac.isOn(PHONE)).toBe(true);
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("remembers across a restart which devices it booted", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({
        booted: [PHONE, TABLET],
        owned: [
          {
            hostId: LOCAL_DEVICE_HOST_ID,
            deviceId: PHONE,
            platform: "ios",
            bootedFor: agentThread,
            bootedAt: "2026-11-20T10:00:00.000Z",
          },
        ],
      });
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(false);
      expect(mac.isOn(TABLET)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("forgets a device someone else powered off, so a later boot stays theirs", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* mac.service.close({ threadId: agentThread, deviceId: PHONE });
      mac.simulators.get(PHONE)!.booted = false;
      yield* mac.service.list;
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      mac.simulators.get(PHONE)!.booted = true;
      yield* mac.service.list;
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.behaviour.shutdowns).toEqual([]);
    }).pipe(Effect.provide(settings)),
  );
});

describe("simulators run only while something uses them, whoever booted them", () => {
  const DEVICE_HUB =
    "node /Users/me/.t3/tools/expo-device-hub/0.26.1/node_modules/expo-device-hub/dist/server/cli.mjs --port";
  const idleSweeps = Effect.fn("idleSweeps")(function* (
    service: DeviceService.DeviceService["Service"],
  ) {
    yield* service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
    yield* TestClock.adjust(DeviceService.IDLE_SIMULATOR_GRACE);
    yield* service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
  });

  it.effect("turns off a simulator a build left behind once nothing has used it for a while", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE, TABLET] });
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      yield* TestClock.adjust(DeviceService.UNCLAIMED_DEVICE_GRACE);
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(true);
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(false);
      expect(mac.isOn(TABLET)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a simulator while a build or test drives it, and turns it off after", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE] });
      const endTest = mac.startHostProcess(
        `/usr/bin/xcodebuild test -destination platform=iOS Simulator,id=${PHONE}`,
      );
      yield* idleSweeps(mac.service);
      yield* TestClock.adjust(Duration.hours(1));
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(true);
      endTest();
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a simulator open in a Device panel, whoever booted it", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [TABLET] });
      yield* open(mac.service, agentThread, TABLET, "user");
      yield* TestClock.adjust(Duration.days(1));
      yield* idleSweeps(mac.service);
      expect(mac.isOn(TABLET)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps what l4code booted while a test drives it after its panel closed", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* mac.service.close({ threadId: agentThread, deviceId: PHONE });
      const endTest = mac.startHostProcess(`xcrun simctl spawn ${PHONE} log stream`);
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(true);
      endTest();
      yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a simulator a test started on while another was turning off", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE, TABLET] });
      let endTest = () => {};
      mac.behaviour.onShutdown = () => {
        endTest = mac.startHostProcess(`/usr/bin/xcodebuild test -destination id=${TABLET}`);
        mac.behaviour.onShutdown = undefined;
      };
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(false);
      expect(mac.isOn(TABLET)).toBe(true);
      endTest();
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(TABLET)).toBe(true);
      yield* TestClock.adjust(DeviceService.IDLE_SIMULATOR_GRACE);
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(TABLET)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("turns off a build's simulator after a restart, before any panel opens", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE], hubStopped: true });
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("leaves other people's simulators alone while another l4code's hub runs there", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac({ booted: [PHONE] });
      mac.startHostProcess(`${DEVICE_HUB} 55972`);
      const endOtherHub = mac.startHostProcess(`${DEVICE_HUB} 60000`);
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(true);
      endOtherHub();
      yield* idleSweeps(mac.service);
      expect(mac.isOn(PHONE)).toBe(false);
    }).pipe(Effect.provide(settings)),
  );
});

describe("simulators l4code creates go with the thread's data", () => {
  it.effect(
    "deletes a simulator created for a thread once its data expires, never the user's",
    () =>
      Effect.gen(function* () {
        const mac = yield* makeMac({ booted: [TABLET] });
        const created = yield* mac.service.create({
          threadId: agentThread,
          platform: "ios",
          model: "iPad Pro 13-inch (M5)",
        });
        yield* open(mac.service, agentThread, created.id, "agent");
        yield* sweep(mac.service, () => Effect.succeed({ _tag: "ended", dataExpired: false }));
        expect(mac.isOn(created.id)).toBe(false);
        expect(mac.behaviour.deleted).toEqual([]);
        yield* sweep(mac.service, () => Effect.succeed({ _tag: "ended", dataExpired: true }));
        expect(mac.behaviour.deleted).toEqual([created.id]);
        expect(mac.isOn(TABLET)).toBe(true);
        expect(yield* mac.ownership.current).toEqual([]);
      }).pipe(Effect.provide(settings)),
  );

  it.effect(
    "keeps a created simulator another thread opened until that thread's data expires too",
    () =>
      Effect.gen(function* () {
        const mac = yield* makeMac();
        const created = yield* mac.service.create({
          threadId: agentThread,
          platform: "ios",
          model: "iPad Pro 13-inch (M5)",
        });
        yield* open(mac.service, otherThread, created.id, "agent");
        yield* mac.service.close({ threadId: otherThread, deviceId: created.id });
        const ending = (expiredOther: boolean) => (thread: ThreadId) =>
          Effect.succeed({
            _tag: "ended" as const,
            dataExpired: thread === agentThread || expiredOther,
          });
        yield* sweep(mac.service, ending(false));
        expect(mac.behaviour.deleted).toEqual([]);
        yield* sweep(mac.service, ending(true));
        expect(mac.behaviour.deleted).toEqual([created.id]);
      }).pipe(Effect.provide(settings)),
  );
});

describe("releasing never takes a device back from someone using it", () => {
  it.effect("keeps a session the user opened while the sweep was deciding", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* TestClock.adjust(DeviceService.AGENT_DEVICE_IDLE);
      const idle = yield* idleFor(DeviceService.AGENT_DEVICE_IDLE);
      yield* mac.service.releaseUnused(() =>
        open(mac.service, agentThread, PHONE, "user").pipe(Effect.orDie, Effect.as(idle)),
      );
      const sessions = (yield* mac.service.state).sessions;
      expect(sessions.map((session) => session.openedBy)).toEqual(["user"]);
      expect(mac.isOn(PHONE)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );

  it.effect("keeps a device reopened while the sweep was listing devices", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      yield* mac.service.close({ threadId: agentThread, deviceId: PHONE });
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      yield* TestClock.adjust(DeviceService.UNCLAIMED_DEVICE_GRACE);
      mac.behaviour.onList = open(mac.service, otherThread, PHONE, "user").pipe(Effect.orDie);
      yield* mac.service.releaseUnused(() => Effect.succeed({ _tag: "active" }));
      expect(mac.isOn(PHONE)).toBe(true);
      expect((yield* mac.service.state).sessions.map((session) => session.threadId)).toEqual([
        otherThread,
      ]);
    }).pipe(Effect.provide(settings)),
  );

  it.effect.each(["closed", "cancelled", "cancelled-unverified"] as const)(
    "leaves alone a simulator someone else restarted after l4code booted it (%s open)",
    (mode) =>
      Effect.gen(function* () {
        const mac = yield* makeMac();
        if (mode === "closed") {
          yield* open(mac.service, agentThread, PHONE, "agent");
          yield* mac.service.close({ threadId: agentThread, deviceId: PHONE });
        } else {
          if (mode === "cancelled-unverified") mac.behaviour.psFails = true;
          const attaching = yield* Deferred.make<void>();
          mac.behaviour.onAttach = Deferred.succeed(attaching, undefined).pipe(
            Effect.andThen(Effect.never),
          );
          const opening = yield* Effect.forkChild(open(mac.service, agentThread, PHONE, "agent"));
          yield* Deferred.await(attaching);
          yield* Fiber.interrupt(opening);
          mac.behaviour.psFails = false;
        }
        mac.externalReboot(PHONE);
        yield* sweep(mac.service, () => Effect.succeed({ _tag: "active" }));
        expect(mac.behaviour.shutdowns).toEqual([]);
        expect(mac.isOn(PHONE)).toBe(true);
      }).pipe(Effect.provide(settings)),
  );

  it.effect("a shutdown that names no open device fails instead of succeeding", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac();
      yield* open(mac.service, agentThread, PHONE, "agent");
      const exit = yield* Effect.exit(
        mac.service.close({
          threadId: otherThread,
          shutdown: true,
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(mac.isOn(PHONE)).toBe(true);
    }).pipe(Effect.provide(settings)),
  );
});
