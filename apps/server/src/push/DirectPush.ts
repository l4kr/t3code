import {
  RelayAgentActivityAggregateState,
  RelayAgentAwarenessPreferences,
  RelayApnsEnvironment,
  type RelayAgentActivityState,
  type RelayDeviceRegistrationRequest,
  type RelayDeviceUnregistrationParams,
  type RelayLiveActivityRegistrationRequest,
} from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ApnsClient from "../../../../infra/relay/src/agentActivity/ApnsClient.ts";
import * as ApnsProviderTokens from "../../../../infra/relay/src/agentActivity/ApnsProviderTokens.ts";
import {
  makeAggregateState,
  statusForPhase,
  TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS,
} from "../../../../infra/relay/src/agentActivity/agentActivityAggregate.ts";
import {
  alertForAttentionTransition,
  alertForNewlyTerminal,
  rowPhasesChanged,
  shouldAlertForActivity,
  type AgentActivityAlert,
} from "../../../../infra/relay/src/agentActivity/agentActivityAlerts.ts";
import {
  isExpiredAgentActivityState,
  isTerminalPhase,
  notificationForActivity,
} from "../../../../infra/relay/src/agentActivity/agentActivityPayloads.ts";
import * as ServerConfig from "../config.ts";
import * as Http2Client from "./Http2Client.ts";

const MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS = 15_000;
const DEAD_ACTIVITY_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

const ApnsKeyFile = Schema.Struct({
  teamId: Schema.String,
  keyId: Schema.String,
  keyFile: Schema.optional(Schema.String),
});

const StoredDevice = Schema.Struct({
  deviceId: Schema.String,
  sessionId: Schema.String,
  bundleId: Schema.String,
  apsEnvironment: RelayApnsEnvironment,
  pushToken: Schema.NullOr(Schema.String),
  activityPushToken: Schema.NullOr(Schema.String),
  preferences: RelayAgentAwarenessPreferences,
  lastAggregate: Schema.NullOr(RelayAgentActivityAggregateState),
  lastLiveActivityDeliveryAt: Schema.NullOr(Schema.Number),
});
type StoredDevice = typeof StoredDevice.Type;

const DeviceStore = Schema.fromJsonString(Schema.Struct({ devices: Schema.Array(StoredDevice) }));
const decodeDeviceStore = Schema.decodeUnknownOption(DeviceStore);
const encodeDeviceStore = Schema.encodeSync(DeviceStore);
const decodeApnsKeyFile = Schema.decodeUnknownOption(Schema.fromJsonString(ApnsKeyFile));

interface ApnsKey {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKey: Redacted.Redacted<string>;
}

type LiveActivityDelivery =
  | {
      readonly event: "update";
      readonly aggregate: RelayAgentActivityAggregateState;
      readonly alert: AgentActivityAlert | null;
    }
  | { readonly event: "end"; readonly aggregate: null; readonly alert: null };

export class DirectPush extends Context.Service<
  DirectPush,
  {
    readonly enabled: boolean;
    readonly registerDevice: (
      input: RelayDeviceRegistrationRequest,
      sessionId: string,
    ) => Effect.Effect<void>;
    readonly registerLiveActivity: (
      input: RelayLiveActivityRegistrationRequest,
      sessionId: string,
    ) => Effect.Effect<void>;
    readonly unregisterDevice: (
      input: RelayDeviceUnregistrationParams,
      sessionId: string,
    ) => Effect.Effect<void>;
    readonly publish: (input: {
      readonly threadId: string;
      readonly state: RelayAgentActivityState | null;
    }) => Effect.Effect<void>;
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/push/DirectPush") {}

function aggregateNeedsAttention(aggregate: RelayAgentActivityAggregateState): boolean {
  return aggregate.activities.some(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
}

function shouldUpdateLiveActivity(
  device: StoredDevice,
  next: RelayAgentActivityAggregateState,
  nowMs: number,
): boolean {
  const previous = device.lastAggregate;
  if (previous === null) return true;
  if (JSON.stringify(previous) === JSON.stringify(next)) return false;
  if (previous.activeCount !== next.activeCount) return true;
  if (aggregateNeedsAttention(next) || rowPhasesChanged(previous, next)) return true;
  return (
    device.lastLiveActivityDeliveryAt === null ||
    nowMs - device.lastLiveActivityDeliveryAt >= MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS
  );
}

function chooseLiveActivityDelivery(input: {
  readonly device: StoredDevice;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly nowMs: number;
  readonly replay: boolean;
}): LiveActivityDelivery | "suppressed" | null {
  const { device, aggregate } = input;
  if (!device.preferences.liveActivitiesEnabled || device.activityPushToken === null) return null;
  if (aggregate === null) {
    return device.lastAggregate === null ? null : { event: "end", aggregate: null, alert: null };
  }
  if (!shouldUpdateLiveActivity(device, aggregate, input.nowMs)) return "suppressed";
  const transition = {
    previousAggregate: device.lastAggregate,
    nextAggregate: aggregate,
    preferences: device.preferences,
  };
  return {
    event: "update",
    aggregate,
    alert: input.replay
      ? null
      : (alertForAttentionTransition(transition) ??
        alertForNewlyTerminal({ ...transition, nowMs: input.nowMs, includeUnobserved: true })),
  };
}

function notificationForState(
  device: StoredDevice,
  state: RelayAgentActivityState | null,
  nowMs: number,
) {
  if (device.pushToken === null || state === null || isExpiredAgentActivityState(state, nowMs)) {
    return null;
  }
  if (!shouldAlertForActivity({ ...state, preferences: device.preferences, nowMs })) return null;
  return notificationForActivity({ ...state, status: statusForPhase(state.phase) });
}

function sameState(
  previous: RelayAgentActivityState | null,
  next: RelayAgentActivityState | null,
): boolean {
  return JSON.stringify(previous) === JSON.stringify(next);
}

function isStaleRow(state: RelayAgentActivityState, nowMs: number): boolean {
  return isTerminalPhase(state)
    ? nowMs - Date.parse(state.updatedAt) > TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS
    : isExpiredAgentActivityState(state, nowMs);
}

const readApnsKey = Effect.fn("DirectPush.readApnsKey")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* fs.readFileString(path.join(stateDir, "apns.json")).pipe(
    Effect.map(decodeApnsKeyFile),
    Effect.orElseSucceed(() => undefined),
  );
  if (settings === undefined || settings._tag === "None") return null;
  const { teamId, keyId, keyFile } = settings.value;
  const privateKey = yield* fs
    .readFileString(path.resolve(stateDir, keyFile ?? `AuthKey_${keyId}.p8`))
    .pipe(Effect.orElseSucceed(() => null));
  if (privateKey === null) {
    yield* Effect.logWarning("APNs key file is missing; direct push stays off", { keyId });
    return null;
  }
  return { teamId, keyId, privateKey: Redacted.make(privateKey) } satisfies ApnsKey;
});

export const isConfigured = (stateDir: string) =>
  readApnsKey(stateDir).pipe(Effect.map((key) => key !== null));

export const make = Effect.fn("DirectPush.make")(function* (
  stateDir: string,
  activeSessionIds: Effect.Effect<ReadonlySet<string> | null> = Effect.succeed(null),
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const apns = yield* ApnsClient.ApnsClient;
  const key = yield* readApnsKey(stateDir);
  const storePath = path.join(stateDir, "push-devices.json");
  const lock = yield* Semaphore.make(1);
  const rows = new Map<string, RelayAgentActivityState>();
  const devices = new Map<string, StoredDevice>();

  const stored = yield* fs.readFileString(storePath).pipe(
    Effect.map(decodeDeviceStore),
    Effect.orElseSucceed(() => undefined),
  );
  if (stored !== undefined && stored._tag === "Some") {
    for (const device of stored.value.devices) devices.set(device.deviceId, device);
  }

  const save = Effect.suspend(() =>
    fs.writeFileString(storePath, encodeDeviceStore({ devices: [...devices.values()] })),
  ).pipe(
    Effect.catch((error) => Effect.logWarning("Could not save push registrations", { error })),
  );

  const update = (deviceId: string, patch: Partial<StoredDevice>) => {
    const current = devices.get(deviceId);
    if (current) devices.set(deviceId, { ...current, ...patch });
  };

  const handleResult = Effect.fnUntraced(function* (
    device: StoredDevice,
    kind: "pushToken" | "activityPushToken",
    result: ApnsClient.ApnsDeliveryResult,
  ) {
    if (result.ok) return true;
    yield* Effect.logWarning("APNs refused a push", {
      deviceId: device.deviceId,
      kind,
      status: result.status,
      reason: result.reason,
      bundleId: device.bundleId,
      apsEnvironment: device.apsEnvironment,
    });
    if (kind === "pushToken" && result.status === 410) {
      update(device.deviceId, { pushToken: null });
    }
    if (
      kind === "activityPushToken" &&
      (result.status === 410 ||
        (result.status === 400 && DEAD_ACTIVITY_TOKEN_REASONS.has(result.reason ?? "")))
    ) {
      update(device.deviceId, { activityPushToken: null, lastAggregate: null });
    }
    return false;
  });

  const deliver = Effect.fnUntraced(function* (
    apnsKey: ApnsKey,
    device: StoredDevice,
    state: RelayAgentActivityState | null,
    nowMs: number,
    replay: boolean,
  ) {
    const credentials = {
      ...apnsKey,
      bundleId: device.bundleId,
      environment: device.apsEnvironment,
    };
    const now = DateTime.makeUnsafe(nowMs);
    const issuedAtUnixSeconds = Math.floor(nowMs / 1_000);
    const sendNotification = (notification: NonNullable<ReturnType<typeof notificationForState>>) =>
      device.pushToken === null
        ? Effect.void
        : apns
            .sendPushNotificationRequest({
              credentials,
              issuedAtUnixSeconds,
              request: apns.makePushNotificationRequest({
                token: device.pushToken,
                notification,
              }),
            })
            .pipe(Effect.flatMap((result) => handleResult(device, "pushToken", result)));

    const aggregate =
      device.preferences.liveActivitiesEnabled && device.activityPushToken !== null
        ? makeAggregateState({
            activeStates: [...rows.values()],
            terminalState: state !== null && isTerminalPhase(state) ? state : null,
            nowMs,
          })
        : null;
    const live = chooseLiveActivityDelivery({ device, aggregate, nowMs, replay });
    if (live === "suppressed") return;
    const notification = replay ? null : notificationForState(device, state, nowMs);
    if (live === null || device.activityPushToken === null) {
      if (notification !== null) yield* sendNotification(notification);
      return;
    }
    const alert = live.event === "end" ? null : live.alert;
    const request =
      live.event === "end"
        ? apns.makeLiveActivityRequest({
            token: device.activityPushToken,
            nowEpochSeconds: issuedAtUnixSeconds,
            nowIso: DateTime.formatIso(now),
            event: "end",
            state: null,
            alert,
          })
        : apns.makeLiveActivityRequest({
            token: device.activityPushToken,
            nowEpochSeconds: issuedAtUnixSeconds,
            nowIso: DateTime.formatIso(now),
            event: "update",
            state: live.aggregate,
            alert,
          });
    const result = yield* apns.sendLiveActivityRequest({
      credentials,
      issuedAtUnixSeconds,
      request,
    });
    const delivered = yield* handleResult(device, "activityPushToken", result);
    if (delivered) {
      update(
        device.deviceId,
        live.event === "end"
          ? { activityPushToken: null, lastAggregate: null, lastLiveActivityDeliveryAt: nowMs }
          : { lastAggregate: live.aggregate, lastLiveActivityDeliveryAt: nowMs },
      );
    }
    if ((live.event === "end" || !delivered) && notification !== null) {
      yield* sendNotification(notification);
    }
  });

  const deliverAll = Effect.fnUntraced(function* (
    state: RelayAgentActivityState | null,
    replay: boolean,
    only?: string,
  ) {
    if (key === null) return;
    const active = yield* activeSessionIds;
    if (active !== null) {
      for (const [deviceId, device] of devices) {
        if (!active.has(device.sessionId)) devices.delete(deviceId);
      }
    }
    const nowMs = (yield* DateTime.now).epochMilliseconds;
    for (const [threadId, row] of rows) {
      if (isStaleRow(row, nowMs)) rows.delete(threadId);
    }
    yield* Effect.forEach(
      [...devices.values()].filter((device) => only === undefined || device.deviceId === only),
      (device) =>
        deliver(key, device, state, nowMs, replay).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Direct push failed", { deviceId: device.deviceId, error }),
          ),
        ),
      { concurrency: 4, discard: true },
    );
    yield* save;
  });

  const locked = lock.withPermits(1);

  if (key !== null) {
    yield* Effect.logInfo("Direct push is on", { keyId: key.keyId, teamId: key.teamId });
  }

  const registerDevice = Effect.fn("DirectPush.registerDevice")(function* (
    input: RelayDeviceRegistrationRequest,
    sessionId: string,
  ) {
    if (input.platform !== "ios" || input.bundleId === undefined) return;
    const existing = devices.get(input.deviceId);
    devices.set(input.deviceId, {
      deviceId: input.deviceId,
      sessionId,
      bundleId: input.bundleId,
      apsEnvironment: input.apsEnvironment ?? "production",
      pushToken:
        input.pushToken ??
        (input.preferences.notificationsEnabled ? (existing?.pushToken ?? null) : null),
      activityPushToken: existing?.activityPushToken ?? null,
      preferences: input.preferences,
      lastAggregate: existing?.lastAggregate ?? null,
      lastLiveActivityDeliveryAt: existing?.lastLiveActivityDeliveryAt ?? null,
    });
    yield* save;
  }, locked);

  const registerLiveActivity = Effect.fn("DirectPush.registerLiveActivity")(function* (
    input: RelayLiveActivityRegistrationRequest,
    sessionId: string,
  ) {
    const existing = devices.get(input.deviceId);
    if (existing?.sessionId !== sessionId) return;
    if (existing.activityPushToken === input.activityPushToken) return;
    update(input.deviceId, {
      activityPushToken: input.activityPushToken,
      lastAggregate: null,
      lastLiveActivityDeliveryAt: null,
    });
    yield* deliverAll(null, true, input.deviceId);
  }, locked);

  const unregisterDevice = Effect.fn("DirectPush.unregisterDevice")(function* (
    input: RelayDeviceUnregistrationParams,
    sessionId: string,
  ) {
    if (devices.get(input.deviceId)?.sessionId !== sessionId) return;
    devices.delete(input.deviceId);
    yield* save;
  }, locked);

  const publish = Effect.fn("DirectPush.publish")(function* (input: {
    readonly threadId: string;
    readonly state: RelayAgentActivityState | null;
  }) {
    if (sameState(rows.get(input.threadId) ?? null, input.state)) return;
    if (input.state === null) rows.delete(input.threadId);
    else rows.set(input.threadId, input.state);
    yield* deliverAll(input.state, false);
  }, locked);

  return DirectPush.of({
    enabled: key !== null,
    registerDevice,
    registerLiveActivity,
    unregisterDevice,
    publish,
    sweep: locked(deliverAll(null, true)).pipe(Effect.withSpan("DirectPush.sweep")),
  });
});

export const withDirectPush = (f: (push: DirectPush["Service"]) => Effect.Effect<void>) =>
  Effect.serviceOption(DirectPush).pipe(
    Effect.flatMap((push) => (push._tag === "Some" ? f(push.value) : Effect.void)),
  );

export const liveLayer = <R>(
  activeSessionIds: Effect.Effect<ReadonlySet<string> | null, never, R>,
) => makeLayer(activeSessionIds).pipe(Layer.provide(apnsLayer(Http2Client.layer)));

export const apnsLayer = <E, R>(http: Layer.Layer<HttpClient.HttpClient, E, R>) =>
  ApnsClient.layer.pipe(Layer.provide(ApnsProviderTokens.layer), Layer.provide(http));

export const makeLayer = <R>(
  activeSessionIds: Effect.Effect<ReadonlySet<string> | null, never, R>,
) =>
  Layer.effect(
    DirectPush,
    Effect.gen(function* () {
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const context = yield* Effect.context<R>();
      const push = yield* make(stateDir, activeSessionIds.pipe(Effect.provide(context)));
      if (push.enabled) {
        yield* push.sweep.pipe(Effect.delay("1 minute"), Effect.forever, Effect.forkScoped);
      }
      return push;
    }),
  );

export const layer = makeLayer(Effect.succeed(null));
