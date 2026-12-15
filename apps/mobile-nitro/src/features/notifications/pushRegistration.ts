import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";

import { loadOrCreateDeviceId } from "../../connection/backgroundActivity.ts";
import { m } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { loadPreferences, readPreferences, savePreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  type DirectPushRegistration,
  directPushEnvironmentIdsAtom,
  hasDirectPush,
  registerDeviceWithEnvironments,
  registerLiveActivityWithEnvironments,
} from "./directPush.ts";
import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  agentActivityText,
} from "../../widgets/agentActivityWidgetTimeline.ts";

export interface PushRegistrationState {
  readonly status: "unknown" | "registered";
  readonly withPushToken: boolean;
}

export const pushRegistrationAtom = Atom.make<PushRegistrationState>({
  status: "unknown",
  withPushToken: false,
}).pipe(Atom.keepAlive, Atom.withLabel("nitro:push-registration"));

const PUSH_TOKEN_WAIT_MS = 15_000;

let lastPushToken: string | null = null;
let liveActivitiesOverride: boolean | undefined;
let liveActivityTokenListenerInstalled = false;
let registrationQueue: Promise<unknown> = Promise.resolve();

function setState(next: PushRegistrationState): void {
  const current = appAtomRegistry.get(pushRegistrationAtom);
  if (current.status === next.status && current.withPushToken === next.withPushToken) return;
  appAtomRegistry.set(pushRegistrationAtom, next);
}

function readPushToken(): Promise<string | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(lastPushToken), PUSH_TOKEN_WAIT_MS);
    t3Platform()
      .registerForPushNotifications()
      .then(
        (token) => {
          lastPushToken = token;
          resolve(token);
        },
        // A failed lookup must not drop a token the servers already hold.
        () => resolve(lastPushToken),
      )
      .finally(() => clearTimeout(timer));
  });
}

function isLiveActivitiesEnabled(): boolean {
  return liveActivitiesOverride ?? readPreferences().liveActivitiesEnabled !== false;
}

async function buildRegistration(liveActivitiesEnabled: boolean) {
  const build = t3Platform().getAppBuild();
  const permission = await t3Platform().getNotificationPermission();
  const pushToken = permission === "granted" ? await readPushToken() : null;
  const notifyOnCompletion = readPreferences().notificationsOnlyWhenNeeded !== true;
  const parsedMajor = Number.parseInt(build.systemVersion.split(".")[0] ?? "", 10);
  const payload: DirectPushRegistration = {
    deviceId: loadOrCreateDeviceId(),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- stored by the server as the device's name
    label: build.deviceName.trim() || "iOS device",
    platform: "ios",
    iosMajorVersion: Number.isFinite(parsedMajor) ? Math.max(parsedMajor, 18) : 18,
    ...(build.version ? { appVersion: build.version } : {}),
    bundleId: build.bundleId,
    apsEnvironment: build.apsEnvironment === "sandbox" ? "sandbox" : "production",
    ...(pushToken ? { pushToken } : {}),
    preferences: {
      liveActivitiesEnabled,
      notificationsEnabled: permission === "granted",
      notifyOnApproval: true,
      notifyOnInput: true,
      notifyOnCompletion,
      notifyOnFailure: true,
    },
  };
  return { payload, pushToken };
}

let directPushStarted = false;

async function registerWithDirectPushEnvironments(force = false): Promise<boolean> {
  if (Platform.OS !== "ios" || !hasDirectPush()) return false;
  loadPreferences();
  const { payload, pushToken } = await buildRegistration(isLiveActivitiesEnabled());
  if (!(await registerDeviceWithEnvironments(payload, { force }))) return false;
  setState({ status: "registered", withPushToken: Boolean(pushToken) });
  const platform = t3Platform();
  for (const activityId of platform.getActiveAgentLiveActivityIds()) {
    const token = platform.getAgentLiveActivityPushToken(activityId);
    if (token) await registerLiveActivityWithEnvironments(payload.deviceId, token);
  }
  return true;
}

function registerInOrder(force = false): Promise<boolean> {
  const next = registrationQueue.then(() => registerWithDirectPushEnvironments(force));
  registrationQueue = next.catch(() => undefined);
  return next;
}

export function refreshPushRegistration(): Promise<boolean> {
  return registerInOrder().catch(() => false);
}

/** Registers this device with every connected server that sends notifications itself. */
export function startDirectPushRegistration(): void {
  if (directPushStarted || Platform.OS !== "ios") return;
  directPushStarted = true;
  ensureLiveActivityTokenListener();
  const register = (force: boolean) => void registerInOrder(force).catch(() => undefined);
  appAtomRegistry.subscribe(directPushEnvironmentIdsAtom, () => register(false));
  onAppStateChange((state) => {
    if (state === "active") register(true);
  });
  register(false);
}

async function registerLiveActivityToken(activityPushToken: string): Promise<void> {
  if (!activityPushToken || !hasDirectPush()) return;
  await registerLiveActivityWithEnvironments(loadOrCreateDeviceId(), activityPushToken);
}

function ensureLiveActivityTokenListener(): void {
  if (liveActivityTokenListenerInstalled || Platform.OS !== "ios") return;
  liveActivityTokenListenerInstalled = true;
  try {
    t3Platform().setLiveActivityPushTokenListener((_activityId, pushToken) => {
      if (pushToken) void registerLiveActivityToken(pushToken).catch(() => undefined);
    });
  } catch {
    liveActivityTokenListenerInstalled = false;
  }
}

/**
 * Arms a Live Activity on iOS when the user starts local agent work, matching apps/mobile's
 * `armAgentAwarenessLiveActivityForLocalWork`. Never blocks send.
 */
export function armLiveActivityForLocalWork(input: {
  readonly environmentId: EnvironmentId;
  readonly threadTitle: string;
  readonly projectTitle: string;
}): void {
  if (Platform.OS !== "ios" || !isLiveActivitiesEnabled()) return;
  if (!hasDirectPush(input.environmentId)) return;
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(input.environmentId));
  if (config?.environment.capabilities.agentActivityPublishing === false) return;

  void (async () => {
    try {
      const platform = t3Platform();
      if (platform.getActiveAgentLiveActivityIds().length > 0) return;
      const nowIso = new Date().toISOString();
      const props = {
        text: agentActivityText(1, m),
        title: "l4code",
        subtitle: m(msg("Agent work in progress")),
        activeCount: 1,
        updatedAt: nowIso,
        activities: [
          {
            environmentId: "",
            threadId: "",
            projectTitle: input.projectTitle,
            threadTitle: input.threadTitle,
            modelTitle: "",
            phase: "starting" as const,
            status: m(msg({ context: "agent status" })`Connecting`),
            updatedAt: nowIso,
            deepLink: "/",
          },
        ],
      };
      const activityId = await platform.startAgentLiveActivity(
        JSON.stringify(props),
        Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
      );
      if (!activityId) return;
      const token = platform.getAgentLiveActivityPushToken(activityId);
      if (token) await registerLiveActivityToken(token);
    } catch {
      // Non-fatal if Live Activities are disabled or unsupported.
    }
  })();
}

async function applyLiveActivityRegistrationPreference(enabled: boolean): Promise<void> {
  liveActivitiesOverride = enabled;
  if (!enabled && Platform.OS === "ios") {
    try {
      await t3Platform().endAllAgentLiveActivities();
    } catch {}
  }
  await registerInOrder().catch(() => undefined);
}

/** Saves the Live Activity preference and tells every environment that pushes to this device. */
export async function setLiveActivitiesEnabled(input: {
  readonly enabled: boolean;
  readonly previousEnabled: boolean;
}): Promise<void> {
  try {
    await applyLiveActivityRegistrationPreference(input.enabled);
    await savePreferences({ liveActivitiesEnabled: input.enabled });
  } catch (error) {
    await applyLiveActivityRegistrationPreference(input.previousEnabled).catch(() => undefined);
    throw error;
  }
}

export type NotificationPermission = "granted" | "denied" | "undetermined";

function toPermission(value: string): NotificationPermission {
  return value === "granted" || value === "denied" ? value : "undetermined";
}

export async function readNotificationPermission(): Promise<NotificationPermission> {
  return toPermission(await t3Platform().getNotificationPermission());
}

/** Asks for notification access when undetermined, and registers the token once granted. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  const permission = toPermission(await t3Platform().requestNotificationPermission());
  if (permission === "granted") {
    await registerInOrder(true).catch(() => undefined);
  }
  return permission;
}
