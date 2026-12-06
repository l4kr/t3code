import { describe, expect, it } from "@effect/vitest";
import { LOCAL_DEVICE_HOST_ID } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { listApplePhones, makeApplePhones } from "./ApplePhones.ts";
import { runDeviceAction, readDeviceDetail } from "./DeviceActions.ts";
import type { DeviceHostReady } from "./DeviceHost.ts";
import { makeDeviceHubOperations } from "./DeviceHubOperations.ts";

const udid = "00008110-00060C6A0EC0401E";
const iphone = {
  id: udid,
  name: "Test iPhone",
  platform: "ios",
  version: "iOS 27.2.1",
  booted: true,
  physical: true,
} as const;

const listed = (
  overrides: {
    readonly udid?: string;
    readonly reality?: string;
    readonly platform?: string;
    readonly pairingState?: string;
    readonly transportType?: string | undefined;
    readonly tunnelState?: string;
    readonly name?: string;
  } = {},
) => ({
  connectionProperties: {
    pairingState: overrides.pairingState ?? "paired",
    transportType: "transportType" in overrides ? overrides.transportType : "wired",
    tunnelState: overrides.tunnelState ?? "connected",
  },
  deviceProperties: { name: overrides.name ?? iphone.name, osVersionNumber: "27.2.1" },
  hardwareProperties: {
    marketingName: "iPhone 13 mini",
    platform: overrides.platform ?? "iOS",
    reality: overrides.reality ?? "physical",
    udid: overrides.udid ?? udid,
  },
});

const runReturning =
  (stdout: string, code = 0): DeviceHostReady["run"] =>
  () =>
    Effect.succeed({ stdout, stderr: "", code });

const devicectl = (...devices: ReadonlyArray<ReturnType<typeof listed>>) =>
  runReturning(JSON.stringify({ result: { devices } }));

describe("listing connected iPhones", () => {
  it.effect("shows a plugged-in iPhone as a running physical device", () =>
    Effect.gen(function* () {
      expect(yield* listApplePhones(devicectl(listed()))).toEqual([iphone]);
    }),
  );

  it.effect.each([
    { why: "an unplugged iPad", device: listed({ tunnelState: "unavailable" }) },
    { why: "an iPhone on Wi-Fi only", device: listed({ transportType: "localNetwork" }) },
    { why: "an iPhone that does not trust the Mac", device: listed({ pairingState: "unpaired" }) },
    { why: "an Apple Watch", device: listed({ platform: "watchOS" }) },
    {
      why: "a simulator",
      device: listed({ reality: "simulated", udid: "9D79DC25-A031-4D85-968C-0EF10A2C27C2" }),
    },
  ])("leaves out $why", ({ device }) =>
    Effect.gen(function* () {
      expect(yield* listApplePhones(devicectl(device))).toEqual([]);
    }),
  );

  it.effect("keeps simulators listed on a Mac whose Xcode cannot list iPhones", () =>
    Effect.gen(function* () {
      expect(yield* listApplePhones(runReturning("", 72))).toEqual([]);
      expect(yield* listApplePhones(runReturning("unexpected output"))).toEqual([]);
    }),
  );
});

const operationsFor = (run: DeviceHostReady["run"], attach = () => Effect.void) =>
  makeDeviceHubOperations({
    hostId: LOCAL_DEVICE_HOST_ID,
    origin: "http://device.test",
    http: HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          request.url.endsWith("/api/devices")
            ? Response.json({
                simulators: [
                  {
                    ...iphone,
                    id: "9D79DC25-A031-4D85-968C-0EF10A2C27C2",
                    name: "iPhone 18 Pro",
                    physical: false,
                  },
                ],
                emulators: [],
              })
            : new Response("The hub does not know this device", { status: 404 }),
        ),
      ),
    ),
    run,
    platformAvailable: (platform) => Effect.succeed(platform === "ios"),
    phones: { attach, available: Effect.succeed(true) },
  });

describe("the device hub's physical iPhones", () => {
  it.effect("lists the iPhone beside the simulators", () =>
    Effect.gen(function* () {
      const { devices } = yield* operationsFor(devicectl(listed())).list;
      expect(devices.map(({ name, physical }) => ({ name, physical }))).toEqual([
        { name: "Test iPhone", physical: true },
        { name: "iPhone 18 Pro", physical: false },
      ]);
    }),
  );

  it.effect("opens and captures the iPhone without asking the simulator hub", () =>
    Effect.gen(function* () {
      const opened: string[] = [];
      const operations = operationsFor(runReturning("iVBORw=="), () =>
        Effect.sync(() => void opened.push(udid)),
      );
      yield* operations.attach(iphone);
      expect(opened).toEqual([udid]);
      expect(yield* operations.screenshot(iphone)).toEqual(new Uint8Array([137, 80, 78, 71]));
    }),
  );

  it.effect("refuses simulator settings on an iPhone instead of running simctl", () =>
    Effect.gen(function* () {
      const unused = Effect.die("An iPhone must not reach simulator commands");
      const ready: DeviceHostReady = {
        nodePath: "node",
        hub: { origin: "http://device.test" },
        devices: {
          list: unused,
          boot: () => unused,
          attach: () => unused,
          shutdown: () => unused,
          screenshot: () => unused,
        },
        run: () => unused,
        helpers: { serveSimAxSettings: null, serveSimCli: null },
      };
      const failure = yield* runDeviceAction(ready, "ios", {
        type: "setAppearance",
        deviceId: udid,
        value: "dark",
      } as Parameters<typeof runDeviceAction>[2]).pipe(Effect.flip);
      expect(failure).toMatchObject({
        _tag: "DeviceActionUnavailableError",
        reason: "unsupported",
      });
      expect(yield* readDeviceDetail(ready, "ios", udid)).toEqual({
        settings: {},
        foregroundApp: null,
      });
    }),
  );
});

const bridgeFixture = Effect.fn("bridgeFixture")(function* (
  report = '{"ready":true}',
  whileStarting: Effect.Effect<void> = Effect.void,
) {
  const requests: Array<{ udid: string; port: number; token: string }> = [];
  const exits: Array<Deferred.Deferred<ChildProcessSpawner.ExitCode>> = [];
  let installs = 0;
  let released = 0;
  const phones = yield* makeApplePhones({
    hostId: LOCAL_DEVICE_HOST_ID,
    run: () =>
      Effect.sync(() => {
        installs++;
        return { stdout: "/tools/phone", stderr: "", code: 0 };
      }),
    launch: Effect.fn("launch")(function* (command, args, stdin) {
      expect(command).toBe("/tools/phone/venv/bin/python");
      expect(args).toHaveLength(1);
      const first = yield* stdin(4000 + requests.length).pipe(
        Stream.decodeText(),
        Stream.take(1),
        Stream.mkString,
      );
      requests.push(JSON.parse(first));
      const exit = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      exits.push(exit);
      yield* Scope.addFinalizer(
        yield* Scope.Scope,
        Effect.sync(() => {
          released++;
        }),
      );
      return {
        origin: `http://127.0.0.1:${4000 + requests.length - 1}`,
        child: ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          stdout: Stream.fromEffect(
            whileStarting.pipe(Effect.as(new TextEncoder().encode(`starting\n${report}\n`))),
          ),
          stderr: Stream.empty,
          all: Stream.empty,
          exitCode: Deferred.await(exit),
          exitStatus: Deferred.await(exit).pipe(
            Effect.map((code) => ({ _tag: "Exited", code }) as const),
          ),
          isRunning: Effect.succeed(true),
          kill: () => Effect.void,
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        }),
      };
    }),
  });
  return { phones, requests, exits, installs: () => installs, released: () => released };
});

const streamPath = `/vendor/serve-sim/helper/${udid}/stream.avcc`;
const none = new URLSearchParams();
const forDevice = new URLSearchParams({ device: udid });

describe("streaming an iPhone", () => {
  it.effect("routes video and input to the bridge with its own credential", () =>
    Effect.gen(function* () {
      const { phones, requests } = yield* bridgeFixture();
      yield* phones.attach(iphone);
      expect(requests[0]).toMatchObject({ udid, port: 4000 });
      const headers = { authorization: `Bearer ${requests[0]!.token}` };
      expect(yield* phones.upstream(streamPath, none)).toEqual({
        url: "http://127.0.0.1:4000/stream.avcc",
        headers,
        protocols: [],
      });
      expect(yield* phones.upstream("/vendor/serve-sim/helper/ws", forDevice)).toEqual({
        url: "http://127.0.0.1:4000/ws",
        headers,
        protocols: [],
      });
      expect(requests).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves simulators and Android to the hub, and starts nothing for an unopened iPhone",
    () =>
      Effect.gen(function* () {
        const { phones, requests } = yield* bridgeFixture();
        expect(yield* phones.upstream("/api/devices", none)).toBeUndefined();
        expect(
          yield* phones.upstream("/vendor/serve-sim/helper/9D79DC25-A031-4D85/stream.avcc", none),
        ).toBeUndefined();
        expect(yield* phones.upstream("/vendor/serve-emu/ws", forDevice)).toBeUndefined();
        expect(yield* phones.upstream(streamPath, none)).toBeNull();
        expect(requests).toHaveLength(0);
      }).pipe(Effect.scoped),
  );

  it.effect("serves no simulator-only route for an iPhone", () =>
    Effect.gen(function* () {
      const { phones } = yield* bridgeFixture();
      yield* phones.attach(iphone);
      expect(yield* phones.upstream(`/vendor/serve-sim/helper/${udid}/ax`, none)).toBeNull();
      expect(yield* phones.upstream("/vendor/serve-sim/appstate", forDevice)).toBeNull();
      expect(
        yield* phones.upstream(`/vendor/serve-sim/helper/${udid}/panel/1/stream.avcc`, none),
      ).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("reconnects a viewer after the bridge stopped for being idle", () =>
    Effect.gen(function* () {
      const { phones, requests, exits, released } = yield* bridgeFixture();
      yield* phones.attach(iphone);
      yield* Deferred.succeed(exits[0]!, ChildProcessSpawner.ExitCode(0));
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(released()).toBe(1);
      expect(yield* phones.upstream(streamPath, none)).toMatchObject({
        url: "http://127.0.0.1:4001/stream.avcc",
      });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.scoped),
  );

  it.effect("shows why the iPhone could not be opened and leaves nothing running", () =>
    Effect.gen(function* () {
      const { phones, released } = yield* bridgeFixture('{"error":"The device is locked."}');
      const failure = yield* phones.attach(iphone).pipe(Effect.flip);
      expect(failure.reason).toBe("The device is locked.");
      expect(released()).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("names the iOS version an older iPhone needs without installing anything", () =>
    Effect.gen(function* () {
      const { phones, installs } = yield* bridgeFixture();
      const failure = yield* phones.attach({ ...iphone, version: "iOS 26.4" }).pipe(Effect.flip);
      expect(failure.reason).toContain("needs iOS 27 or later");
      expect(installs()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "does not leave an iPhone streaming that was opening when devices were turned off",
    () =>
      Effect.gen(function* () {
        const stopping = yield* Deferred.make<Effect.Effect<void>>();
        const { phones, released } = yield* bridgeFixture(
          '{"ready":true}',
          Effect.flatten(Deferred.await(stopping)),
        );
        yield* Deferred.succeed(stopping, phones.stop);
        const failure = yield* phones.attach(iphone).pipe(Effect.flip);
        expect(failure.reason).toContain("turned off");
        expect(released()).toBe(1);
      }).pipe(Effect.scoped),
  );

  it.effect("stops the bridge when device support is turned off", () =>
    Effect.gen(function* () {
      const { phones, released } = yield* bridgeFixture();
      yield* phones.attach(iphone);
      yield* phones.stop;
      expect(released()).toBe(1);
      expect(yield* phones.upstream(streamPath, none)).toBeNull();
    }).pipe(Effect.scoped),
  );
});
