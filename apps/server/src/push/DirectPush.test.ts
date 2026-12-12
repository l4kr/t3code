import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  RelayAgentActivityState,
  type RelayAgentAwarenessPhase,
  type RelayDeviceRegistrationRequest,
} from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as DirectPush from "./DirectPush.ts";

interface SentPush {
  readonly url: string;
  readonly topic: string;
  readonly pushType: string;
  readonly body: {
    readonly aps: {
      readonly event?: string;
      readonly alert?: { readonly title: string; readonly body: string };
      readonly "content-state"?: { readonly props: string };
    };
  };
}

const bundleId = "net.genoslab.t3code.9PLQMFXJH4";
const decodeState = Schema.decodeUnknownSync(RelayAgentActivityState);

const makeHarness = (options: {
  readonly configured?: boolean;
  readonly status?: number;
  readonly statusFor?: (url: string) => number;
}) => {
  const sent: SentPush[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const body = request.body;
        sent.push({
          url: request.url,
          topic: request.headers["apns-topic"] ?? "",
          pushType: request.headers["apns-push-type"] ?? "",
          body: JSON.parse(
            body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
          ) as SentPush["body"],
        });
        const status = options.statusFor?.(request.url) ?? options.status ?? 200;
        return HttpClientResponse.fromWeb(
          request,
          new Response(status === 200 ? "" : JSON.stringify({ reason: "Unregistered" }), {
            status,
            headers: { "apns-id": "apns-1" },
          }),
        );
      }),
    ),
  );
  const config = ServerConfig.layerTest(process.cwd(), { prefix: "t3-direct-push-" });
  const prepare = Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    if (options.configured === false) return;
    const pkcs8 = yield* Effect.promise(async () => {
      const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
      ]);
      return Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString(
        "base64",
      );
    });
    yield* fs.writeFileString(
      path.join(stateDir, "AuthKey_TESTKEY123.p8"),
      `-----BEGIN PRIVATE KEY-----\n${pkcs8}\n-----END PRIVATE KEY-----\n`,
    );
    yield* fs.writeFileString(
      path.join(stateDir, "apns.json"),
      JSON.stringify({ teamId: "9PLQMFXJH4", keyId: "TESTKEY123" }),
    );
  }).pipe(Effect.orDie);
  const layer = Layer.unwrap(prepare.pipe(Effect.as(DirectPush.layer))).pipe(
    Layer.provideMerge(DirectPush.apnsLayer(http)),
    Layer.provideMerge(config),
    Layer.provideMerge(NodeServices.layer),
  );
  return { sent, layer };
};

const device = (
  overrides: Partial<RelayDeviceRegistrationRequest> = {},
  preferences: Partial<RelayDeviceRegistrationRequest["preferences"]> = {},
): RelayDeviceRegistrationRequest => ({
  deviceId: "phone-1",
  label: "iPhone",
  platform: "ios",
  iosMajorVersion: 27,
  bundleId,
  apsEnvironment: "sandbox",
  pushToken: "alert-token",
  preferences: {
    liveActivitiesEnabled: false,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
    ...preferences,
  },
  ...overrides,
});

const activity = (phase: RelayAgentAwarenessPhase, threadId = "thread-1") =>
  Effect.map(DateTime.now, (now) =>
    decodeState({
      environmentId: "env-1",
      threadId,
      projectTitle: "t3code",
      threadTitle: "Ship Bad Apple",
      phase,
      headline: "Working",
      modelTitle: "Opus",
      updatedAt: DateTime.formatIso(now),
      deepLink: `/threads/${threadId}`,
    }),
  );

const publish = (phase: RelayAgentAwarenessPhase | null, threadId = "thread-1") =>
  Effect.gen(function* () {
    const push = yield* DirectPush.DirectPush;
    yield* push.publish({
      threadId,
      state: phase === null ? null : yield* activity(phase, threadId),
    });
  });

const startClock = TestClock.setTime(Date.parse("2026-12-12T12:00:00.000Z"));

describe("DirectPush", () => {
  it.effect(
    "alerts an iPhone installed from Bad Apple through the sandbox, under its own topic",
    () => {
      const harness = makeHarness({});
      return Effect.gen(function* () {
        yield* startClock;
        const push = yield* DirectPush.DirectPush;
        assert.isTrue(push.enabled);
        yield* push.registerDevice(device(), "session-1");
        yield* publish("completed");
        assert.deepStrictEqual(
          harness.sent.map(({ url, topic, pushType }) => ({ url, topic, pushType })),
          [
            {
              url: "https://api.sandbox.push.apple.com/3/device/alert-token",
              topic: bundleId,
              pushType: "alert",
            },
          ],
        );
        assert.strictEqual(harness.sent[0]?.body.aps.alert?.title, "Ship Bad Apple");
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("alerts a production install through production", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device({ apsEnvironment: "production" }), "session-1");
      yield* publish("waiting_for_input");
      assert.deepStrictEqual(
        harness.sent.map((sent) => sent.url),
        ["https://api.push.apple.com/3/device/alert-token"],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps quiet when the phone turned notifications off", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device({}, { notificationsEnabled: false }), "session-1");
      yield* publish("completed");
      assert.deepStrictEqual(harness.sent, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect(
    "keeps the live activity current while an agent runs and ends it when the work goes away",
    () => {
      const harness = makeHarness({});
      return Effect.gen(function* () {
        yield* startClock;
        const push = yield* DirectPush.DirectPush;
        yield* push.registerDevice(device({}, { liveActivitiesEnabled: true }), "session-1");
        yield* push.registerLiveActivity(
          { deviceId: "phone-1", activityPushToken: "card-token" },
          "session-1",
        );
        yield* publish("running");
        yield* publish(null);
        assert.deepStrictEqual(
          harness.sent.map(({ url, topic, pushType, body }) => ({
            url,
            topic,
            pushType,
            event: body.aps.event,
            threads: body.aps["content-state"]
              ? (
                  JSON.parse(body.aps["content-state"].props) as {
                    activities: { threadTitle: string }[];
                  }
                ).activities.map((row) => row.threadTitle)
              : [],
          })),
          [
            {
              url: "https://api.sandbox.push.apple.com/3/device/card-token",
              topic: `${bundleId}.push-type.liveactivity`,
              pushType: "liveactivity",
              event: "update",
              threads: ["Ship Bad Apple"],
            },
            {
              url: "https://api.sandbox.push.apple.com/3/device/card-token",
              topic: `${bundleId}.push-type.liveactivity`,
              pushType: "liveactivity",
              event: "end",
              threads: [],
            },
          ],
        );
      }).pipe(Effect.provide(harness.layer));
    },
  );

  it.effect("leaves a card it never filled to the server that did", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(
        device({ pushToken: undefined }, { liveActivitiesEnabled: true }),
        "session-1",
      );
      yield* push.registerLiveActivity(
        { deviceId: "phone-1", activityPushToken: "card-token" },
        "session-1",
      );
      yield* publish(null);
      assert.deepStrictEqual(harness.sent, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("stops pushing to a token Apple says is gone", () => {
    const harness = makeHarness({ status: 410 });
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device(), "session-1");
      yield* publish("completed", "thread-1");
      yield* publish("completed", "thread-2");
      assert.strictEqual(harness.sent.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rings once when the same state is published again", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device(), "session-1");
      const state = yield* activity("completed");
      yield* push.publish({ threadId: "thread-1", state });
      yield* push.publish({ threadId: "thread-1", state });
      assert.strictEqual(harness.sent.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("sends nothing while no APNs key is configured", () => {
    const harness = makeHarness({ configured: false });
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      assert.isFalse(push.enabled);
      yield* push.registerDevice(device(), "session-1");
      yield* publish("completed");
      assert.deepStrictEqual(harness.sent, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("forgets a phone that unregisters", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device(), "session-1");
      yield* push.unregisterDevice({ deviceId: "phone-1" }, "session-1");
      yield* publish("completed");
      assert.deepStrictEqual(harness.sent, []);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("remembers registered phones across a server restart", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device(), "session-1");
      const restarted = yield* DirectPush.make(stateDir);
      yield* restarted.publish({ threadId: "thread-1", state: yield* activity("completed") });
      assert.strictEqual(harness.sent.length, 1);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps alerting after a launch where the push token lookup timed out", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device(), "session-1");
      yield* push.registerDevice(device({ pushToken: undefined }), "session-1");
      yield* publish("completed");
      assert.strictEqual(
        harness.sent[0]?.url,
        "https://api.sandbox.push.apple.com/3/device/alert-token",
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("rings the phone when its live activity has expired, and stops using that card", () => {
    const harness = makeHarness({
      statusFor: (url) => (url.endsWith("/card-token") ? 410 : 200),
    });
    return Effect.gen(function* () {
      yield* startClock;
      const push = yield* DirectPush.DirectPush;
      yield* push.registerDevice(device({}, { liveActivitiesEnabled: true }), "session-1");
      yield* push.registerLiveActivity(
        { deviceId: "phone-1", activityPushToken: "card-token" },
        "session-1",
      );
      yield* publish("waiting_for_input");
      yield* publish("completed", "thread-2");
      assert.deepStrictEqual(
        harness.sent.map((sent) => sent.url.split("/").at(-1)),
        ["card-token", "alert-token", "alert-token"],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("stops pushing to a phone whose pairing was revoked", () => {
    const harness = makeHarness({});
    return Effect.gen(function* () {
      yield* startClock;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      let active = new Set(["session-1"]);
      const push = yield* DirectPush.make(
        stateDir,
        Effect.sync(() => active),
      );
      yield* push.registerDevice(device(), "session-1");
      active = new Set();
      yield* push.publish({ threadId: "thread-1", state: yield* activity("completed") });
      assert.deepStrictEqual(harness.sent, []);
    }).pipe(Effect.provide(harness.layer));
  });
});
