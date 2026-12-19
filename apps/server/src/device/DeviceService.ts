import {
  type DeviceActionInput,
  type DeviceCloseInput,
  type DeviceConfigureInput,
  type DeviceDetail,
  type DeviceDetailInput,
  type DeviceError,
  DeviceHostId,
  DeviceId,
  DeviceHostUnavailableError,
  DeviceInUseError,
  DeviceNotFoundError,
  DeviceOperationError,
  type DeviceOpenInput,
  type DevicePlatform,
  DevicePlatformUnavailableError,
  type DeviceServiceState,
  type MachineQueueSnapshot,
  type DeviceSession,
  type DeviceShutdownInput,
  type DeviceSummary,
  type DeviceEasAccount,
  DeviceEasAccountError,
  type DeviceEasAccountInput,
  type DeviceSimlockIdentity,
  DeviceSimlockIdentityError,
  type DeviceSimlockIdentityInput,
  type DeviceHostConfig,
  type EasDeviceHostConfig,
  type SimlockDeviceHostConfig,
  type SshDeviceHostConfig,
  type DeviceHostSummary,
  LOCAL_DEVICE_HOST_ID,
  LOCAL_DEVICE_HOST_LABEL,
  type ThreadId,
} from "@t3tools/contracts";
import { extractPng } from "@t3tools/shared/png";
import { SshCommandError } from "@t3tools/ssh/errors";
import * as FileSystem from "effect/FileSystem";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import * as Path from "effect/Path";
import {
  DeviceToolchainInstallError,
  ensureAgentDevice,
  ensureDeviceHub,
} from "./DeviceToolchain.ts";
import {
  agentDeviceCloseOutcome,
  bindAgentDeviceLauncher,
  launcherInUse,
  retireAtDeviceBoundary,
  ensureAgentDeviceShim,
  pruneAgentDeviceLaunchers,
} from "./AgentDeviceShim.ts";
import { isApplePhoneId } from "./ApplePhones.ts";
import * as ServerConfig from "../config.ts";
import * as MachineQueue from "../activity/MachineQueue.ts";
import {
  agentDeviceConfigPath,
  agentDeviceSession,
  writeAgentDeviceConfig,
} from "./AgentDeviceTarget.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerSettings from "../serverSettings.ts";
import { isLocalSshDeviceHost, remoteSshDeviceHosts } from "./localSshDeviceHost.ts";

import { readDeviceDetail, runDeviceAction } from "./DeviceActions.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as DeviceHost from "./DeviceHost.ts";
import * as SshDeviceHost from "./SshDeviceHost.ts";
import * as EasDeviceHost from "./EasDeviceHost.ts";
import * as SimlockDeviceHost from "./SimlockDeviceHost.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { makeExpoApi } from "./ExpoApi.ts";
import * as Exit from "effect/Exit";
import * as LocalDeviceHost from "./LocalDeviceHost.ts";
import {
  type DeviceOwnershipStore,
  fileOwnershipStore,
  memoryOwnershipStore,
  type OwnedDevice,
} from "./DeviceOwnership.ts";
import type { SimulatorUse } from "./deviceForceStop.ts";

export const DEVICE_HUB_ROUTE_PREFIX = "/api/device-hub";

/** How long an agent's device outlives its thread's last activity. */
export const AGENT_DEVICE_IDLE = Duration.minutes(15);

const formFactor = (name: string) =>
  /ipad|tablet|\btab\b/i.test(name)
    ? "tablet"
    : /watch|\btv\b|vision/i.test(name)
      ? "other"
      : "phone";
/** How long a device l4code started stays on with nothing open on it, so a reopen does not reboot it. */
export const UNCLAIMED_DEVICE_GRACE = Duration.minutes(2);
/** How long a simulator someone else booted may sit unused, so a build between two steps keeps it. */
export const IDLE_SIMULATOR_GRACE = Duration.minutes(5);
// The hub gives simctl 30 s and emulators 45 s; past this the device is killed instead.
const GRACEFUL_SHUTDOWN_TIMEOUT = Duration.seconds(60);
const STOP_GRACE_MS = 10_000;
// A forced stop reaps at once; this catches simulators that died on their own.
const ORPHAN_REAP_INTERVAL_MS = 10 * 60_000;

/** What a thread still needs from its devices. */
export type DeviceUse =
  | { readonly _tag: "active" }
  | { readonly _tag: "idle"; readonly since: number }
  /** Settled, archived or deleted. `dataExpired` once its data's retention has passed. */
  | { readonly _tag: "ended"; readonly dataExpired: boolean };
export type DeviceUseLookup = (threadId: ThreadId) => Effect.Effect<DeviceUse>;

const isSshCommandError = Schema.is(SshCommandError);

// Only these lines, printed by the bootstrap script itself, are safe to expose from stderr.
const sshProbePrerequisites = new Map([
  [
    "Node is missing from the non-interactive SSH PATH",
    "Connected over SSH, but Node is not on this host's PATH for non-interactive SSH commands.",
  ],
  [
    "Node 22.12 or newer is required on the device host.",
    "Connected over SSH, but this host's Node is older than 22.12. Install Node 22.12 or newer.",
  ],
  [
    "npm is missing from the non-interactive SSH PATH.",
    "Connected over SSH, but npm is not on this host's PATH for non-interactive SSH commands.",
  ],
]);

const sshProbeFailureMessage = (error: DeviceHost.DeviceHostError): string => {
  if (SshDeviceHost.isSshConnectError(error.cause)) return error.cause.message;
  const windows = SshDeviceHost.isSshWindowsHostError(error.cause) ? error.cause : null;
  const cause = windows ? windows.cause : error.cause;
  if (
    !isSshCommandError(cause) ||
    cause.exitCode === null ||
    cause.exitCode < 1 ||
    (cause.exitCode > 254 && cause.exitCode !== 9009)
  )
    return "Could not connect to this host over SSH.";

  const prerequisite =
    cause.exitCode === 1
      ? cause.stderr
          .split(/\r?\n/u)
          .map((line) => sshProbePrerequisites.get(line.trim()))
          .find((message) => message !== undefined)
      : undefined;
  if (prerequisite) return prerequisite;
  if (windows) return windows.message;

  return `Connected over SSH, but the device host check failed (exit code ${cause.exitCode}).`;
};

const isToolchainInstallError = Schema.is(DeviceToolchainInstallError);

const actionableHostFailure = (error: DeviceHost.DeviceHostError): string | undefined => {
  if (error.step === "probe") return sshProbeFailureMessage(error);
  if (isToolchainInstallError(error.cause) && error.cause.reason === "npm_not_found")
    return error.cause.message;
  return undefined;
};

export interface DeviceScreenshot {
  readonly device: DeviceSummary;
  readonly png: Uint8Array;
}

export interface DeviceReadiness extends DeviceHost.DeviceHostReady {
  readonly hostId: DeviceHostId;
}

export interface DeviceAgentReadiness extends DeviceReadiness {
  /** Null when each device has its own daemon; see `DeviceOperations.agentEndpoint`. */
  readonly agentDevice: DeviceHost.AgentDeviceEndpoint | null;
}

const DeviceHostName = Schema.Struct({ id: DeviceHostId, label: Schema.optional(Schema.String) });
const hostName = (host: typeof DeviceHostName.Type) => host.label ?? `host ${host.id}`;

export class DeviceHostAmbiguousError extends Schema.TaggedError<DeviceHostAmbiguousError>()(
  "DeviceHostAmbiguousError",
  { deviceId: DeviceId, hosts: Schema.Array(DeviceHostName) },
) {
  override get message(): string {
    return `Device ${this.deviceId} is on more than one host: ${this.hosts.map(hostName).join(", ")}.`;
  }
}

export class DeviceOnOtherHostError extends Schema.TaggedError<DeviceOnOtherHostError>()(
  "DeviceOnOtherHostError",
  { deviceId: DeviceId, host: DeviceHostName, hosts: Schema.Array(DeviceHostName) },
) {
  override get message(): string {
    return `Device ${this.deviceId} is not on ${hostName(this.host)}. It is on ${this.hosts.map(hostName).join(", ")}.`;
  }
}

export class DeviceListFailedError extends Schema.TaggedError<DeviceListFailedError>()(
  "DeviceListFailedError",
  {
    deviceId: DeviceId,
    hosts: Schema.Array(Schema.Struct({ ...DeviceHostName.fields, detail: Schema.String })),
  },
) {
  override get message(): string {
    return `Device ${this.deviceId} is not in the last device list, and listing devices failed on ${this.hosts.map((host) => `${hostName(host)} (${host.detail})`).join(", ")}.`;
  }
}

export const isDeviceListFailedError = Schema.is(DeviceListFailedError);

export class DeviceService extends Context.Service<
  DeviceService,
  {
    readonly testHost: (
      config: SshDeviceHostConfig,
    ) => Effect.Effect<DeviceHostSummary, DeviceError>;
    /** Who an Expo credential signs in as and which Expo projects it can run sessions under. */
    readonly easAccount: (
      input: DeviceEasAccountInput,
    ) => Effect.Effect<DeviceEasAccount, DeviceEasAccountError>;
    /** Who a Simlock agent token is; without a gateway or token, this machine's agent-device's. */
    readonly simlockIdentity: (
      input: DeviceSimlockIdentityInput,
    ) => Effect.Effect<DeviceSimlockIdentity, DeviceSimlockIdentityError>;
    /**
     * The agent-device flags that reach the device: its config and session,
     * and the id agent-device selects it by, which can differ from its id here.
     */
    readonly agentTarget: (input: {
      threadId: ThreadId;
      hostId: DeviceHostId;
      deviceId: DeviceId;
    }) => Effect.Effect<
      {
        readonly agentDeviceId: string | null;
        readonly session: string;
        readonly args: ReadonlyArray<string>;
        readonly installDirectory?: string | undefined;
      },
      DeviceError
    >;
    /**
     * The command agents run for one agent-device session; it is removed when the session ends.
     * None when the session closed before it could be bound.
     */
    readonly agentLauncher: (input: {
      readonly exclusive?: boolean;
      readonly daemonSession?: string;
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
      readonly targetArgs: ReadonlyArray<string>;
    }) => Effect.Effect<Option.Option<string>, DeviceError>;
    readonly state: Effect.Effect<DeviceServiceState>;
    readonly subscribe: Effect.Effect<PubSub.Subscription<DeviceServiceState>, never, Scope.Scope>;
    readonly configure: (
      input: DeviceConfigureInput,
    ) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly list: Effect.Effect<DeviceServiceState, DeviceError>;
    readonly updateTool: (tool: "hub" | "agent") => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly inspect: Effect.Effect<DeviceServiceState>;
    readonly retryHost: (hostId: DeviceHostId) => Effect.Effect<DeviceServiceState, DeviceError>;
    readonly open: (
      input: DeviceOpenInput,
      context?: DeviceHost.DeviceOpenContext,
    ) => Effect.Effect<DeviceSession, DeviceError>;
    readonly close: (input: DeviceCloseInput) => Effect.Effect<void, DeviceError>;
    readonly preferRealDevice: (
      device: DeviceSummary,
      threadId: ThreadId,
    ) => Effect.Effect<DeviceSummary>;
    readonly routeDevice: (input: {
      readonly platform: DevicePlatform;
      readonly hostId?: DeviceHostId | undefined;
    }) => Effect.Effect<DeviceSummary | undefined>;
    /** Creates a simulator that belongs to the thread; l4code deletes it with the thread's data. */
    readonly create: (input: {
      readonly threadId: ThreadId;
      readonly hostId?: DeviceHostId | undefined;
      readonly platform: DevicePlatform;
      readonly model: string;
      readonly runtime?: string | undefined;
    }) => Effect.Effect<DeviceSummary, DeviceError>;
    /**
     * Ends sessions nothing needs any more, powers off the devices l4code started once
     * nothing has them open, and deletes the ones it created whose thread's data expired.
     */
    readonly releaseUnused: (use: DeviceUseLookup) => Effect.Effect<void>;
    readonly stopLocalHelpers: Effect.Effect<void>;
    readonly shutdown: (input: DeviceShutdownInput) => Effect.Effect<void, DeviceError>;
    readonly detail: (input: DeviceDetailInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly action: (input: DeviceActionInput) => Effect.Effect<DeviceDetail, DeviceError>;
    readonly screenshot: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<DeviceScreenshot, DeviceError>;
    /**
     * The device an id names in the last listing. Ids are unique per host, not across hosts (an
     * Android AVD name can exist on two), so a hostId decides, and without one it must be on a
     * single host. Missing ids fall back to a lone running AVD unless Android discovery failed.
     */
    readonly locateDevice: (input: {
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSummary>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError | DeviceListFailedError
    >;
    /** As `locateDevice`, among the devices a thread has open. */
    readonly locateSession: (input: {
      readonly threadId: ThreadId;
      readonly hostId?: DeviceHostId | undefined;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<
      Option.Option<DeviceSession>,
      DeviceHostAmbiguousError | DeviceOnOtherHostError
    >;
    readonly readiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness, DeviceError>;
    readonly readinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceReadiness | null, DeviceError>;
    readonly agentReadinessIfSupported: (
      hostId?: DeviceHostId,
    ) => Effect.Effect<DeviceAgentReadiness | null, DeviceError>;
    readonly currentReadiness: (hostId?: DeviceHostId) => Effect.Effect<DeviceReadiness | null>;
    readonly sessionsForThread: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<DeviceSession>>;
    /**
     * Other threads' sessions on a device that were handed their own agent-device session, so
     * they may hold the daemon's claim on it. A session the host leases to every thread never is.
     */
    readonly agentClaims: (input: {
      readonly threadId: ThreadId;
      readonly hostId: DeviceHostId;
      readonly deviceId: DeviceId;
    }) => Effect.Effect<ReadonlyArray<DeviceSession>, DeviceHostUnavailableError>;
    readonly releaseIdleClaim: (
      claim: DeviceSession,
      idle: Effect.Effect<boolean | "resumable">,
      requester?: ThreadId,
    ) => Effect.Effect<boolean, DeviceError>;
  }
>()("t3/device/DeviceService") {}

// Opening one pool model or AVD twice gives two devices; then the opened-as id names neither.
const sessionsOpenedBy = (sessions: ReadonlyArray<DeviceSession>, deviceId: DeviceId) => {
  const exact = sessions.filter((session) => session.deviceId === deviceId);
  if (exact.length > 0) return exact;
  const aliased = sessions.filter((session) => session.openedAs === deviceId);
  return aliased.filter((session) =>
    aliased.every(
      (other) => other.hostId !== session.hostId || other.deviceId === session.deviceId,
    ),
  );
};

interface ServiceState {
  readonly state: DeviceServiceState;
}

export interface AgentDeviceLaunchers {
  readonly retireAtBoundary?: (
    launcher: string,
    since: number | null,
  ) => Effect.Effect<boolean | "recent">;
  readonly inUse?: (launcher: string, since: number) => Effect.Effect<boolean>;
  readonly bind: (input: {
    readonly managed?: boolean;
    readonly revalidate?: boolean;
    readonly session: string;
    readonly targetArgs: ReadonlyArray<string>;
  }) => Effect.Effect<string, DeviceError>;
  /** Removes every launcher whose session is not in `live`. */
  readonly prune: (live: ReadonlySet<string>) => Effect.Effect<void>;
  /** Ends the agent-device session behind a launcher, which releases its claim on the device. */
  readonly release?: (launcher: string) => Effect.Effect<void>;
}

export const makeWithHosts = Effect.fn("DeviceService.makeWithHosts")(function* (
  hosts: ReadonlyMap<DeviceHostId, DeviceHost.DeviceHost["Service"]>,
  testHost: DeviceService["Service"]["testHost"] = (host) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId: host.id,
        hostLabel: host.label,
        reason: "SSH probing is unavailable in this device service.",
      }),
    ),
  configureAgent: (
    hostId: DeviceHostId,
    endpoint: DeviceHost.AgentDaemonEndpoint & { readonly stateDir?: string | undefined },
    deviceId?: DeviceId,
  ) => Effect.Effect<string, DeviceError> = (hostId) =>
    Effect.fail(
      new DeviceHostUnavailableError({
        hostId,
        reason: "Agent configuration is unavailable in this device service.",
      }),
    ),
  installTool?: (tool: "hub" | "agent") => Effect.Effect<unknown, DeviceError>,
  launchers?: AgentDeviceLaunchers,
  ownershipStore?: DeviceOwnershipStore,
) {
  const machineQueue = Option.getOrUndefined(
    yield* Effect.serviceOption(MachineQueue.MachineQueue),
  );
  const reservations = new Map<DeviceSession, MachineQueue.SimulatorLease>();
  const agentBoots = new WeakSet<DeviceSession>();
  const lastScreenshot = new WeakMap<DeviceSession, number>();
  const releaseReservations = (sessions: readonly DeviceSession[]) =>
    Effect.forEach(
      sessions,
      (session) => {
        const reservation = reservations.get(session);
        reservations.delete(session);
        return reservation?.release ?? Effect.void;
      },
      { discard: true, concurrency: "unbounded" },
    );
  yield* Effect.addFinalizer(() => releaseReservations([...reservations.keys()]));
  const settings = yield* ServerSettings.ServerSettingsService;
  const digest = yield* Digest.Digest;
  const lifecycleLock = yield* Semaphore.make(1);
  const readDeviceSettings = settings.getSettings.pipe(
    Effect.map((value) => ({
      enabled: value.enableDeviceSupport,
      agentAccessEnabled: value.enableAgentDeviceAccess,
      onboardingCompleted: value.deviceOnboardingCompleted,
    })),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({ operation: "settings", reason: "settings_failed", cause }),
    ),
  );
  const initialSettings = yield* readDeviceSettings;

  const ownership = ownershipStore ?? (yield* memoryOwnershipStore());
  const deviceKey = (hostId: string, deviceId: string) => `${hostId}\u0000${deviceId}`;
  const owned = new Map(
    (yield* ownership.load).map((record) => [deviceKey(record.hostId, record.deviceId), record]),
  );
  const ownershipLock = yield* Semaphore.make(1);
  /** When each device l4code owns was last seen with nothing open on it. */
  const unclaimedSince = new Map<string, number>();
  /** When each running simulator, by boot, was last seen with nothing using it. */
  const idleSimulatorSince = new Map<string, number>();
  const inProgressBooted = new Map<symbol, string>();
  const lastReapAt = new Map<DeviceHostId, number>();
  /** Bumped on every change, so a listing acts only on records it started with. */
  const ownedVersions = new Map<string, number>();
  const updateOwned = (
    hostId: string,
    deviceId: string,
    update: (current: OwnedDevice | undefined) => OwnedDevice | undefined,
    expectedVersion?: number,
  ) =>
    ownershipLock.withPermit(
      Effect.suspend(() => {
        const key = deviceKey(hostId, deviceId);
        if (expectedVersion !== undefined && (ownedVersions.get(key) ?? 0) !== expectedVersion)
          return Effect.void;
        const current = owned.get(key);
        const next = update(current);
        if (next === current) return Effect.void;
        ownedVersions.set(key, (ownedVersions.get(key) ?? 0) + 1);
        if (next === undefined || (!next.bootedFor && !next.createdFor)) owned.delete(key);
        else owned.set(key, next);
        return ownership.save([...owned.values()]);
      }),
    );
  const forgetBoot = (hostId: string, deviceId: string, expectedVersion?: number) =>
    updateOwned(
      hostId,
      deviceId,
      (current) => {
        if (!current?.bootedFor) return current;
        const {
          bootedFor: _bootedFor,
          bootedAt: _bootedAt,
          bootInstance: _bootInstance,
          bootInstanceUnverified: _bootInstanceUnverified,
          ...rest
        } = current;
        return rest;
      },
      expectedVersion,
    );

  const statePubSub = yield* PubSub.unbounded<DeviceServiceState>();
  const initialHosts = yield* Effect.forEach(hosts.values(), (host) => host.summary);
  let publishedHosts = new Map(hosts);
  const stateRef = yield* SynchronizedRef.make<ServiceState>({
    state: {
      supportsHostRetry: true,
      supportsToolUpdate: installTool !== undefined,
      supportsToolInspection: true,
      supportsEasHosts: true,
      supportsSimlockHosts: true,
      hosts: initialHosts,
      hostStatus: initialSettings.enabled ? "idle" : "disabled",
      hostStatuses: {},
      devices: [],
      sessions: [],
      onboardingCompleted: initialSettings.onboardingCompleted,
      agentAccessEnabled: initialSettings.agentAccessEnabled,
      hubBasePath: DEVICE_HUB_ROUTE_PREFIX,
      revision: 0,
    },
  });

  const launcherLock = yield* Semaphore.make(1);
  /** Launchers bound since startup, by agent-device session. */
  const sharedDevices = new Set<string>();
  const boundLaunchers = new Map<string, { launcher: string; daemonSession: string }>();
  const lastDriverSession = (name: string) => {
    const daemon = boundLaunchers.get(name)?.daemonSession ?? name;
    for (const [owner, active] of boundLaunchers) {
      if (owner !== name && active.daemonSession === daemon) return null;
    }
    return daemon;
  };
  /** Launchers on a session the host leases to every thread; the host ends it, not a retiring thread. */
  const hostSessionLaunchers = new Set<string>();
  // Binding and pruning read sessions under the lock, so neither acts on a session list the other has outdated.
  // A retired session's agent-device session ends before its launcher goes, and a reopen of the same
  // device waits for the lock, so the close cannot end the reopened session.
  const pruneLaunchers = launcherLock.withPermit(
    Effect.gen(function* () {
      if (!launchers) return;
      const { state } = yield* SynchronizedRef.get(stateRef);
      const live = new Set(
        yield* Effect.forEach(state.sessions, (session) =>
          agentDeviceSession(session.threadId, session.hostId, session.deviceId),
        ).pipe(Effect.provideService(Digest.Digest, digest)),
      );
      const retired = [...boundLaunchers].filter(([session]) => !live.has(session));
      const ending = retired.filter(([session]) => {
        const last = lastDriverSession(session) !== null;
        boundLaunchers.delete(session);
        return !hostSessionLaunchers.delete(session) && last;
      });
      const release = launchers.release;
      if (release)
        yield* Effect.forEach(ending, ([, binding]) => release(binding.launcher), {
          concurrency: "unbounded",
          discard: true,
        });
      yield* launchers.prune(live);
    }),
  );

  const releaseLaunchers = (sessions: ReadonlyArray<DeviceSession>, prune = false) =>
    launcherLock.withPermit(
      Effect.gen(function* () {
        yield* Effect.forEach(
          sessions,
          (session) =>
            Effect.gen(function* () {
              const name = yield* agentDeviceSession(
                session.threadId,
                session.hostId,
                session.deviceId,
              ).pipe(Effect.provideService(Digest.Digest, digest));
              const launcher = boundLaunchers.get(name)?.launcher;
              if (!launcher || hostSessionLaunchers.has(name)) return;
              if (launchers?.release && lastDriverSession(name) !== null)
                yield* launchers.release(launcher);
              boundLaunchers.delete(name);
            }),
          { discard: true },
        );
        if (prune && launchers) {
          yield* launchers.prune(new Set(boundLaunchers.keys()));
        }
      }),
    );

  // Uninterruptible so a committed retirement always prunes, even if its caller is cancelled.
  const publish = (
    update: (state: DeviceServiceState) => DeviceServiceState,
    defer?: DeviceSession[],
  ) =>
    SynchronizedRef.modifyEffect(stateRef, ({ state }) => {
      const next = { ...update(state), revision: state.revision + 1 };
      const retired = state.sessions.filter((session) => !next.sessions.includes(session));
      if (defer) defer.push(...retired);
      return PubSub.publish(statePubSub, next).pipe(
        Effect.as([{ next, retired }, { state: next }] as const),
      );
    }).pipe(
      Effect.tap(({ retired }) =>
        retired.length
          ? pruneLaunchers.pipe(Effect.andThen(defer ? Effect.void : releaseReservations(retired)))
          : Effect.void,
      ),
      Effect.map(({ next }) => next),
      Effect.uninterruptible,
    );

  const resolveHost = Effect.fn("DeviceService.resolveHost")(function* (
    hostId: DeviceHostId | undefined,
  ) {
    const id = hostId ?? LOCAL_DEVICE_HOST_ID;
    const host = hosts.get(id);
    if (!host) {
      return yield* new DeviceHostUnavailableError({ hostId: id, reason: "Unknown host." });
    }
    return host;
  });

  interface ListingFailure {
    readonly detail: string;
    readonly androidIncomplete: boolean;
  }

  // Readiness phases replace the shown detail; this restores an incomplete listing's cause once ready.
  const discoveryDetails = new Map<DeviceHostId, string>();
  // Tracks the last failed or incomplete device listing per host separately from readiness so a
  // later readiness check or agent-config error cannot mask a stale device list.
  const failedListings = new Map<DeviceHostId, ListingFailure>();
  const listingRevisions = new Map<DeviceHostId, number>();
  // A listing that started before the last published one must not replace it: it can
  // predate a boot and show the booted emulator as its stopped AVD again.
  let listingStarts = 0;
  const publishedListingStarts = new Map<DeviceHostId, number>();

  const recordListingFailure = (
    host: DeviceHost.DeviceHost["Service"],
    detail: string,
    startedAt: number,
  ) =>
    lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (
          (yield* readDeviceSettings).enabled &&
          hosts.get(host.id) === host &&
          (listingRevisions.get(host.id) ?? 0) === startedAt
        ) {
          failedListings.set(host.id, { detail, androidIncomplete: true });
        }
      }),
    );

  const setHostStatus = (
    hostId: DeviceHostId,
    status: DeviceServiceState["hostStatuses"][string],
  ) =>
    Effect.suspend(() =>
      !hosts.has(hostId)
        ? SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state))
        : publish((state) => {
            const previous = state.hostStatuses[hostId];
            const detail =
              status.detail ??
              (status.status === "ready" &&
              (previous?.incompletePlatforms || previous?.androidDiscoveryIncomplete)
                ? discoveryDetails.get(hostId)
                : undefined);
            return {
              ...state,
              ...(hostId === LOCAL_DEVICE_HOST_ID
                ? { hostStatus: status.status, hostStatusDetail: detail }
                : {}),
              hostStatuses: {
                ...state.hostStatuses,
                [hostId]: {
                  ...(previous?.androidDiscoveryIncomplete
                    ? { androidDiscoveryIncomplete: true }
                    : {}),
                  ...(previous?.incompletePlatforms
                    ? { incompletePlatforms: previous.incompletePlatforms }
                    : {}),
                  ...status,
                  ...(detail ? { detail } : {}),
                },
              },
            };
          }),
    );

  const readiness: DeviceService["Service"]["readiness"] = Effect.fn("DeviceService.readiness")(
    function* (hostId) {
      const host = yield* resolveHost(hostId);
      if (!(yield* applySettings).enabled) {
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          hostLabel: host.label,
          reason:
            "Device support is off. Enable it in the Device panel before installing or starting device tools.",
        });
      }
      const ready = yield* host
        .ensureReady((status, detail) =>
          setHostStatus(host.id, { status, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail:
                (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
            }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : (actionableHostFailure(error) ??
                      `Device support failed during ${error.step}.`),
                cause: error,
              }),
          ),
        );
      if (hosts.get(host.id) !== host)
        return yield* new DeviceHostUnavailableError({
          hostId: host.id,
          hostLabel: host.label,
          reason: "Host configuration changed. Retry the operation.",
        });
      const { state } = yield* SynchronizedRef.get(stateRef);
      if (state.hostStatuses[host.id]?.status !== "ready") {
        yield* setHostStatus(host.id, { status: "ready" });
      }
      return { hostId: host.id, ...ready };
    },
    lifecycleLock.withPermit,
  );

  const readinessIfSupported: DeviceService["Service"]["readinessIfSupported"] = Effect.fn(
    "DeviceService.readinessIfSupported",
  )(function* (hostId) {
    if (!(yield* readDeviceSettings).enabled) return null;
    const host = yield* resolveHost(hostId);
    const summary = yield* host.summary;
    if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
      return null;
    return yield* readiness(host.id);
  });

  const agentReadinessIfSupported: DeviceService["Service"]["agentReadinessIfSupported"] =
    Effect.fn("DeviceService.agentReadinessIfSupported")(function* (hostId) {
      const deviceSettings = yield* applySettings;
      if (!deviceSettings.enabled || !deviceSettings.agentAccessEnabled) return null;
      const host = yield* resolveHost(hostId);
      const summary = yield* host.summary;
      if (summary.kind === "local" && !summary.platforms.some((platform) => platform.available))
        return null;
      const ready = yield* host
        .ensureAgentReady((phase, detail) =>
          setHostStatus(host.id, { status: phase, detail }).pipe(Effect.asVoid),
        )
        .pipe(
          Effect.tapError((error) =>
            setHostStatus(host.id, {
              status: "failed",
              detail:
                (error._tag === "DeviceHostError" && actionableHostFailure(error)) || error.message,
            }),
          ),
          Effect.mapError(
            (error) =>
              new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason:
                  error._tag === "NodeRuntimeUnavailableError"
                    ? nodeRuntimeUnavailableMessage("Local device support")
                    : error._tag === "DeviceHostTimeoutError"
                      ? `Agent tools did not start within ${error.timeoutMs} ms.`
                      : error._tag === "AgentDeviceStartError"
                        ? error.message
                        : (actionableHostFailure(error) ??
                          `Device support failed during ${error.step}.`),
                cause: error,
              }),
          ),
        );
      const hostSummaries = yield* Effect.forEach(hosts.values(), (candidate) => candidate.summary);
      yield* publish((state) => ({ ...state, hosts: hostSummaries }));
      yield* setHostStatus(host.id, { status: "ready" });
      return { hostId: host.id, ...ready };
    }, lifecycleLock.withPermit);

  const currentReadiness: DeviceService["Service"]["currentReadiness"] = (hostId) =>
    resolveHost(hostId).pipe(
      Effect.flatMap((host) =>
        host.current.pipe(Effect.map((ready) => (ready ? { hostId: host.id, ...ready } : null))),
      ),
      Effect.orElseSucceed(() => null),
    );

  const fetchDevices = Effect.fn("DeviceService.fetchDevices")(function* (ready: DeviceReadiness) {
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* ready.devices.list;
    return {
      devices: devices.map((device): DeviceSummary => ({ ...device, hostId: ready.hostId })),
      detail,
      androidDiscoveryIncomplete,
      incompletePlatforms: incompletePlatforms ?? [],
    };
  });

  const refresh = Effect.fn("DeviceService.refresh")(function* (ready: DeviceReadiness) {
    const host = hosts.get(ready.hostId);
    // A session opened while the listing ran is on a device the listing could
    // not have seen yet; only sessions from before it can be pruned by it.
    const sessionKey = (session: DeviceSession) =>
      `${session.hostId}\u0000${session.deviceId}\u0000${session.threadId}\u0000${session.openedAt}`;
    const before = new Set((yield* SynchronizedRef.get(stateRef)).state.sessions.map(sessionKey));
    const versionsAtStart = new Map(ownedVersions);
    const startedAt = listingRevisions.get(ready.hostId) ?? 0;
    const listingStart = ++listingStarts;
    const { devices, detail, androidDiscoveryIncomplete, incompletePlatforms } =
      yield* fetchDevices(ready).pipe(
        Effect.tapError((error) =>
          host ? recordListingFailure(host, error.message, startedAt) : Effect.void,
        ),
      );
    // A record that changed while this listing ran is newer than what it saw.
    for (const record of owned.values()) {
      const key = deviceKey(record.hostId, record.deviceId);
      const version = versionsAtStart.get(key);
      if (
        version === undefined ||
        record.hostId !== ready.hostId ||
        incompletePlatforms.includes(record.platform) ||
        (record.platform === "android" && androidDiscoveryIncomplete)
      )
        continue;
      const listed = devices.find((device) => device.id === record.deviceId);
      if (!listed && record.platform === "ios")
        yield* updateOwned(record.hostId, record.deviceId, () => undefined, version);
      else if (record.bootedFor && !listed?.booted)
        yield* forgetBoot(record.hostId, record.deviceId, version);
    }
    const hostSummaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
    return yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        if (!(yield* readDeviceSettings).enabled || !host || hosts.get(ready.hostId) !== host)
          return (yield* SynchronizedRef.get(stateRef)).state;
        if (listingStart < (publishedListingStarts.get(ready.hostId) ?? 0))
          return (yield* SynchronizedRef.get(stateRef)).state;
        publishedListingStarts.set(ready.hostId, listingStart);
        listingRevisions.set(ready.hostId, (listingRevisions.get(ready.hostId) ?? 0) + 1);
        if (incompletePlatforms.length > 0 || androidDiscoveryIncomplete) {
          failedListings.set(ready.hostId, {
            detail: detail ?? "Device listing was incomplete.",
            androidIncomplete:
              incompletePlatforms.includes("android") || androidDiscoveryIncomplete === true,
          });
          if (detail) discoveryDetails.set(ready.hostId, detail);
          else discoveryDetails.delete(ready.hostId);
        } else {
          failedListings.delete(ready.hostId);
          discoveryDetails.delete(ready.hostId);
        }
        return yield* publish((state) => ({
          ...state,
          hosts: hostSummaries,
          ...(ready.hostId === LOCAL_DEVICE_HOST_ID ? { hostStatusDetail: detail } : {}),
          devices: [
            ...state.devices.filter(
              (device) =>
                device.hostId !== ready.hostId || incompletePlatforms.includes(device.platform),
            ),
            ...devices.filter((device) => !incompletePlatforms.includes(device.platform)),
          ],
          // A host that ends devices itself (Expo stops sessions at their limits)
          // leaves sessions on devices it no longer lists with nothing to stream.
          // Other hosts can miss a device for one listing, so theirs stay.
          sessions: ready.devices.endsDevices
            ? state.sessions.filter(
                (session) =>
                  session.hostId !== ready.hostId ||
                  !before.has(sessionKey(session)) ||
                  devices.some((device) => device.id === session.deviceId),
              )
            : state.sessions,
          hostStatuses: {
            ...state.hostStatuses,
            [ready.hostId]: {
              status: "ready",
              ...(detail ? { detail } : {}),
              ...(androidDiscoveryIncomplete ? { androidDiscoveryIncomplete } : {}),
              ...(incompletePlatforms.length > 0 ? { incompletePlatforms } : {}),
            },
          },
        }));
      }),
    );
  });

  let appliedSettings = initialSettings;
  const applySettings = Effect.gen(function* () {
    const next = yield* readDeviceSettings;
    const previous = appliedSettings;
    if (
      previous.enabled === next.enabled &&
      previous.agentAccessEnabled === next.agentAccessEnabled &&
      previous.onboardingCompleted === next.onboardingCompleted
    )
      return next;
    if (previous.enabled === next.enabled) {
      if (previous.agentAccessEnabled && !next.agentAccessEnabled) {
        yield* Effect.forEach(hosts.values(), (host) => host.stopAgent, { discard: true });
      }
      yield* publish((state) => ({
        ...state,
        agentAccessEnabled: next.agentAccessEnabled,
        onboardingCompleted: next.onboardingCompleted,
      }));
    } else {
      if (!next.enabled) {
        yield* Effect.forEach(hosts.values(), (host) => host.stop, { discard: true });
        failedListings.clear();
        discoveryDetails.clear();
      }
      yield* publish((state) => ({
        ...state,
        hostStatus: next.enabled ? "idle" : "disabled",
        hostStatusDetail: undefined,
        hostStatuses: {},
        devices: next.enabled ? state.devices : [],
        sessions: next.enabled ? state.sessions : [],
        bootingDevices: next.enabled ? state.bootingDevices : [],
        agentAccessEnabled: next.agentAccessEnabled,
        onboardingCompleted: next.onboardingCompleted,
      }));
    }
    appliedSettings = next;
    return next;
  });
  const syncSettings = lifecycleLock.withPermit(applySettings);

  const list: DeviceService["Service"]["list"] = Effect.gen(function* () {
    if (!(yield* syncSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
    yield* Effect.forEach(
      hosts.values(),
      (host) => {
        const startedAt = listingRevisions.get(host.id) ?? 0;
        return Effect.gen(function* () {
          const ready = yield* readinessIfSupported(host.id);
          if (ready) yield* refresh(ready);
        }).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              const detail =
                error._tag === "DeviceHostUnavailableError" ? error.reason : error.message;
              if (error._tag === "DeviceHostUnavailableError") {
                yield* recordListingFailure(host, detail, startedAt);
              }
              return yield* setHostStatus(host.id, { status: "failed", detail });
            }),
          ),
        );
      },
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  }).pipe(Effect.withSpan("DeviceService.list"));

  const inspect = Effect.gen(function* () {
    yield* Effect.forEach(
      hosts.values(),
      (host) =>
        Effect.gen(function* () {
          const result = yield* (host.inspect ?? host.summary).pipe(Effect.result);
          if (hosts.get(host.id) !== host) return;
          if (result._tag === "Failure") {
            yield* publish((state) => ({
              ...state,
              hosts: state.hosts.map((value) =>
                value.id === host.id
                  ? {
                      ...value,
                      toolInspectionError:
                        "Cannot check versions. Reconnect the host and check again. Installed tools have not been changed.",
                    }
                  : value,
              ),
            }));
            return;
          }
          yield* publish((state) => ({
            ...state,
            hosts: state.hosts.map((value) => (value.id === host.id ? result.success : value)),
          }));
        }),
      { concurrency: 4 },
    );
    return (yield* SynchronizedRef.get(stateRef)).state;
  });

  const retryHost: DeviceService["Service"]["retryHost"] = Effect.fn("DeviceService.retryHost")(
    function* (hostId) {
      const host = yield* resolveHost(hostId);
      if (!(yield* readDeviceSettings).enabled) return (yield* SynchronizedRef.get(stateRef)).state;
      let agentFailed = false;
      const startedAt = listingRevisions.get(hostId) ?? 0;
      yield* Effect.gen(function* () {
        const ready =
          (yield* agentReadinessIfSupported(hostId).pipe(
            Effect.tapError(() =>
              Effect.sync(() => {
                agentFailed = true;
              }),
            ),
          )) ?? (yield* readinessIfSupported(hostId));
        if (ready) yield* refresh(ready);
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const detail =
              error._tag === "DeviceHostUnavailableError" ? error.reason : error.message;
            if (!agentFailed && error._tag === "DeviceHostUnavailableError") {
              yield* recordListingFailure(host, detail, startedAt);
            }
            return yield* setHostStatus(hostId, { status: "failed", detail });
          }),
        ),
      );
      return (yield* SynchronizedRef.get(stateRef)).state;
    },
  );

  const configure: DeviceService["Service"]["configure"] = Effect.fn("DeviceService.configure")(
    function* (input) {
      const next = yield* lifecycleLock.withPermit(
        Effect.gen(function* () {
          yield* settings
            .updateSettings({
              ...(input.enabled === undefined ? {} : { enableDeviceSupport: input.enabled }),
              ...(input.agentAccessEnabled === undefined
                ? {}
                : { enableAgentDeviceAccess: input.agentAccessEnabled }),
              ...(input.onboardingCompleted === undefined
                ? {}
                : { deviceOnboardingCompleted: input.onboardingCompleted }),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new DeviceOperationError({
                    operation: "configure",
                    reason: "settings_failed",
                    cause,
                  }),
              ),
            );
          return yield* applySettings;
        }),
      );
      if (next.enabled && next.agentAccessEnabled && input.agentAccessEnabled === true) {
        yield* agentReadinessIfSupported();
      }
      return yield* list;
    },
  );

  const findDevice = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
  ): DeviceSummary | undefined =>
    state.devices.find((device) => device.hostId === hostId && device.id === deviceId);

  const namedHost = (state: DeviceServiceState, id: DeviceHostId) => ({
    id,
    label: state.hosts.find((host) => host.id === id)?.label,
  });

  const incompletePlatformDetail = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    platform: DevicePlatform,
  ): string | undefined => {
    const status = state.hostStatuses[hostId];
    if (
      status?.incompletePlatforms?.includes(platform) ||
      (platform === "android" && status?.androidDiscoveryIncomplete === true)
    ) {
      return status.detail ?? "Device listing was incomplete.";
    }
    return undefined;
  };

  const missingAfterRefresh = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ) => {
    const detail = incompletePlatformDetail(state, hostId, platform);
    return Effect.fail(
      detail === undefined
        ? new DeviceNotFoundError({ hostId, deviceId })
        : new DeviceOperationError({
            operation: "list",
            reason: "request_failed",
            cause: new DeviceListFailedError({
              deviceId,
              hosts: [{ ...namedHost(state, hostId), detail }],
            }),
          }),
    );
  };

  const findDeviceOrBootedAvd = (
    state: DeviceServiceState,
    hostId: DeviceHostId,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ): DeviceSummary | undefined => {
    const exact = findDevice(state, hostId, deviceId);
    if (exact || platform !== "android") return exact;
    if (incompletePlatformDetail(state, hostId, "android") !== undefined) {
      return undefined;
    }
    const byAvdName = state.devices.filter(
      (device) =>
        device.hostId === hostId &&
        device.platform === "android" &&
        !device.physical &&
        device.booted &&
        device.name === deviceId,
    );
    return byAvdName.length === 1 ? byAvdName[0] : undefined;
  };

  const ensurePlatform = Effect.fn("DeviceService.ensurePlatform")(function* (
    host: DeviceHost.DeviceHost["Service"],
    platform: DevicePlatform,
  ) {
    const availability = yield* host.platformAvailability(platform);
    if (!availability.available) {
      return yield* new DevicePlatformUnavailableError({
        hostId: host.id,
        platform,
        reason: availability.reason ?? "Platform toolchain missing.",
      });
    }
  });

  const isOpening =
    (hostId: DeviceHostId, deviceId: DeviceId, threadId: ThreadId) =>
    (entry: NonNullable<DeviceServiceState["bootingDevices"]>[number]) =>
      entry.hostId === hostId && entry.id === deviceId && entry.threadId === threadId;

  const queuedOpens = new Set<string>();
  const queuedKey = (entry: { hostId: DeviceHostId; id: DeviceId; threadId: ThreadId }) =>
    JSON.stringify([entry.hostId, entry.id, entry.threadId]);
  const bootingOn = (state: DeviceServiceState, hostId: DeviceHostId) =>
    (state.bootingDevices ?? []).some(
      (entry) => entry.hostId === hostId && !queuedOpens.has(queuedKey(entry)),
    );

  const publishOpening = (device: DeviceSummary, threadId: ThreadId) => {
    const opening = isOpening(device.hostId, device.id, threadId);
    return publish((state) => ({
      ...state,
      bootingDevices: [
        ...(state.bootingDevices ?? []).filter((entry) => !opening(entry)),
        { ...device, threadId },
      ],
    }));
  };

  const settleOpening = Effect.fn("DeviceService.settleOpening")(function* (
    hostId: DeviceHostId,
    deviceId: DeviceId,
    threadId: ThreadId,
  ) {
    const opening = isOpening(hostId, deviceId, threadId);
    if (!(yield* SynchronizedRef.get(stateRef)).state.bootingDevices?.some(opening)) return;
    yield* publish((state) => ({
      ...state,
      bootingDevices: (state.bootingDevices ?? []).filter((entry) => !opening(entry)),
    }));
  });

  const open: DeviceService["Service"]["open"] = Effect.fn("DeviceService.open")(
    function* (input, context) {
      const openToken = Symbol();
      let reservation: MachineQueue.SimulatorLease | undefined;
      let listed: DeviceSummary | undefined;
      return yield* Effect.gen(function* () {
        const host = yield* resolveHost(input.hostId);
        const known = findDevice(
          (yield* SynchronizedRef.get(stateRef)).state,
          host.id,
          input.deviceId,
        );
        if (known) yield* publishOpening(known, input.threadId);
        yield* ensurePlatform(host, input.platform);
        const ready = yield* readiness(host.id);
        let state = yield* refresh(ready);
        let device = findDeviceOrBootedAvd(state, host.id, input.deviceId, input.platform);
        if (!device) {
          return yield* missingAfterRefresh(state, host.id, input.deviceId, input.platform);
        }
        if (machineQueue && device.physical && context?.openedBy === "agent") {
          const { kind } = yield* host.summary;
          if (
            (kind === "local" || kind === "ssh") &&
            (yield* machineQueue
              .blocked(input.threadId, ready)
              .pipe(Effect.orElseSucceed(() => true)))
          ) {
            return yield* new DeviceHostUnavailableError({
              hostId: host.id,
              reason: "The machine is reserved or its queue is unavailable.",
            });
          }
        }
        listed = device;
        yield* publishOpening(device, input.threadId);
        // Hosts that route their own streams never encode emulator video with serve-emu's ffmpeg.
        if (device.platform === "android" && !device.physical && !ready.upstream) {
          // Resolve the override on the device host the way its hub does.
          const encoders = yield* ready.run(ready.nodePath, [
            "-e",
            `const { spawnSync } = require("node:child_process");
  const result = spawnSync(process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg", ["-hide_banner", "-encoders"], {
    stdio: "inherit", timeout: 10000, killSignal: "SIGKILL",
  });
  process.exitCode = result.error ? 1 : (result.status ?? 1);`,
          ]);
          if (encoders.code !== 0) {
            return yield* new DevicePlatformUnavailableError({
              hostId: host.id,
              platform: "android",
              reason:
                "Android emulator video needs working ffmpeg with the libx264 encoder. Install it on the device host's PATH or set SERVE_EMU_FFMPEG there, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
            });
          }
          if (!/^\s*V\S*[ \t]+libx264(?:[ \t]|$)/m.test(`${encoders.stdout}\n${encoders.stderr}`)) {
            return yield* new DevicePlatformUnavailableError({
              hostId: host.id,
              platform: "android",
              reason:
                "Android emulator video needs the libx264 encoder. Install an ffmpeg build that includes libx264 on the device host, then retry opening the emulator. After changing PATH or SERVE_EMU_FFMPEG, turn device support off and on for SSH hosts, or restart the local environment server.",
            });
          }
        }
        if (machineQueue && !device.physical && (device.booted || input.boot !== false)) {
          const { kind } = yield* host.summary;
          if (kind === "local" || kind === "ssh") {
            const acquire = machineQueue.acquireSimulator({
              threadId: input.threadId,
              device,
              ready,
              booted: state.devices.filter((other) => other.hostId === host.id),
              ...(context?.openedBy === "agent"
                ? { waitMs: MachineQueue.QUEUE_WAIT_MS }
                : { manual: true }),
            });
            const queued = [device.id, input.deviceId].map((id) =>
              queuedKey({ hostId: host.id, id, threadId: input.threadId }),
            );
            for (const key of queued) queuedOpens.add(key);
            const lease = yield* Effect.uninterruptibleMask((restore) =>
              restore(acquire).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    for (const key of queued) queuedOpens.delete(key);
                  }),
                ),
                Effect.tap((value) =>
                  Effect.sync(() => {
                    reservation = value;
                  }),
                ),
              ),
            );
            if (lease.waited) {
              const queuedFor = device;
              state = yield* refresh(ready);
              const avds =
                queuedFor.platform === "android" && !queuedFor.physical
                  ? state.devices.filter(
                      (other) =>
                        other.hostId === host.id &&
                        other.platform === "android" &&
                        !other.physical &&
                        other.name === queuedFor.name,
                    )
                  : undefined;
              device = !avds
                ? findDeviceOrBootedAvd(state, host.id, input.deviceId, input.platform)
                : avds.length === 1 &&
                    incompletePlatformDetail(state, host.id, "android") === undefined
                  ? avds[0]
                  : undefined;
              if (!device)
                return yield* missingAfterRefresh(state, host.id, input.deviceId, input.platform);
            }
          }
        }
        if (!device.booted && input.boot !== false) {
          const platform = device.platform;
          const deviceName = device.name;
          const recorded: {
            current?: {
              readonly id: DeviceId;
              readonly bootedAt: string;
              readonly bootInstance: string | null;
            };
          } = {};
          const captureInstance = (id: DeviceId) =>
            ready.devices.instance
              ? ready.devices.instance({ id, platform, name: deviceName }).pipe(
                  Effect.map((value) =>
                    value ? { _tag: "verified" as const, value } : { _tag: "missing" as const },
                  ),
                  Effect.orElseSucceed(() => ({ _tag: "failed" as const })),
                )
              : Effect.succeed({ _tag: "unsupported" as const });
          const recordBooted = (rawId: string) =>
            Effect.uninterruptible(
              Effect.gen(function* () {
                const id = DeviceId.make(rawId);
                inProgressBooted.set(openToken, deviceKey(host.id, id));
                const bootedAt = DateTime.formatIso(yield* DateTime.now);
                const captured = yield* captureInstance(id);
                const bootInstance = captured._tag === "verified" ? captured.value : null;
                const bootInstanceUnverified =
                  captured._tag === "failed" || (captured._tag === "missing" && platform === "ios");
                yield* updateOwned(host.id, id, (current) => {
                  const base = current ?? { hostId: host.id, deviceId: id, platform };
                  const {
                    bootInstance: _previous,
                    bootInstanceUnverified: _previousUnverified,
                    ...rest
                  } = base;
                  return {
                    ...rest,
                    bootedFor: input.threadId,
                    bootedAt,
                    ...(bootInstance ? { bootInstance } : {}),
                    ...(bootInstanceUnverified ? { bootInstanceUnverified: true } : {}),
                  };
                });
                const entry = { id, bootedAt, bootInstance };
                recorded.current = entry;
                return entry;
              }),
            );
          const bootedId = DeviceId.make(
            yield* ready.devices.boot(device, {
              ...context,
              onBooted: (rawId) => Effect.asVoid(recordBooted(rawId)),
            }),
          );
          const currentRecorded =
            recorded.current && recorded.current.id === bootedId
              ? recorded.current
              : yield* recordBooted(bootedId);
          if (!currentRecorded.bootInstance) {
            const captured = yield* captureInstance(bootedId);
            if (captured._tag === "verified") {
              yield* updateOwned(host.id, bootedId, (current) => {
                if (current?.bootedAt !== currentRecorded.bootedAt) return current;
                const { bootInstanceUnverified: _previousUnverified, ...rest } = current;
                return { ...rest, bootInstance: captured.value };
              });
            }
          }
          state = yield* refresh(ready);
          const bootedPlatform = device.platform;
          const status = state.hostStatuses[host.id];
          // Retained entries predate the boot, so only a complete listing confirms the booted device.
          device = status?.incompletePlatforms?.includes(bootedPlatform)
            ? undefined
            : bootedPlatform === "android" && status?.androidDiscoveryIncomplete === true
              ? findDevice(state, host.id, bootedId)
              : (findDevice(state, host.id, bootedId) ?? findDevice(state, host.id, device.id));
          if (!device) {
            return yield* missingAfterRefresh(state, host.id, bootedId, bootedPlatform);
          }
        } else if (device.booted) {
          yield* ready.devices.attach(device);
        }
        if (hosts.get(host.id) !== host)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            hostLabel: host.label,
            reason: "Host configuration changed. Retry the operation.",
          });
        const openedAt = DateTime.formatIso(yield* DateTime.now);
        // A running emulator is listed by its serial; the AVD it runs is owned under its name.
        const avd = device.platform === "android" && !device.physical ? [device.name] : [];
        for (const id of new Set([input.deviceId, device.id, ...avd]))
          yield* updateOwned(host.id, id, (current) =>
            !current?.createdFor ||
            current.createdFor === input.threadId ||
            current.usedBy?.includes(input.threadId)
              ? current
              : { ...current, usedBy: [...(current.usedBy ?? []), input.threadId] },
          );
        const opened = {
          threadId: input.threadId,
          hostId: host.id,
          deviceId: device.id,
          ...(device.id === input.deviceId ? {} : { openedAs: input.deviceId }),
          platform: device.platform,
          openedAt,
        };
        return yield* lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (!(yield* readDeviceSettings).enabled)
              return yield* new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason: "Device support was turned off while the device was opening.",
              });
            const same = (existing: DeviceSession) =>
              existing.threadId === opened.threadId &&
              existing.hostId === opened.hostId &&
              existing.deviceId === opened.deviceId;
            const { state: latest } = yield* SynchronizedRef.get(stateRef);
            const session: DeviceSession = {
              ...opened,
              // A user's claim stands until they close it, even when an agent opens the same device.
              openedBy:
                latest.sessions.find(same)?.openedBy === "user"
                  ? "user"
                  : (context?.openedBy ?? "user"),
            };
            let published = session;
            yield* publish((current) => {
              const replaced = current.sessions.find(same);
              // Reopening by the booted id keeps the id the device was first opened as.
              const openedAs = session.openedAs ?? replaced?.openedAs;
              published = openedAs === session.openedAs ? session : { ...session, openedAs };
              if (reservation) {
                reservations.set(published, reservation);
                reservation = undefined;
                if (
                  published.openedBy === "agent" &&
                  (inProgressBooted.has(openToken) || (replaced && agentBoots.has(replaced)))
                ) {
                  agentBoots.add(published);
                }
              }
              return {
                ...current,
                sessions: [
                  ...current.sessions.filter((existing) => existing !== replaced),
                  published,
                ],
              };
            });
            return published;
          }),
        );
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            inProgressBooted.delete(openToken);
            const release = reservation?.release ?? Effect.void;
            return listed === undefined || listed.id === input.deviceId
              ? release
              : release.pipe(
                  Effect.andThen(settleOpening(listed.hostId, listed.id, input.threadId)),
                );
          }),
        ),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.ensuring(
          settleOpening(input.hostId ?? LOCAL_DEVICE_HOST_ID, input.deviceId, input.threadId),
        ),
      ),
  );

  const refreshAfterShutdown = (ready: DeviceReadiness) =>
    refresh(ready).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Device discovery unavailable after shutdown", { cause }),
      ),
    );

  // A graceful shutdown can hang for half an hour on a thrashing Mac, and reports
  // success while a device sits in Shutting Down; the processes decide.
  const shutdownDevice = Effect.fn("DeviceService.shutdownDevice")(function* (
    ready: DeviceReadiness,
    deviceId: DeviceId,
    platform: DevicePlatform,
  ) {
    const name = (yield* SynchronizedRef.get(stateRef)).state.devices.find(
      (device) => device.hostId === ready.hostId && device.id === deviceId,
    )?.name;
    const graceful = yield* ready.devices
      .shutdown({ id: deviceId, platform })
      .pipe(Effect.timeoutOption(GRACEFUL_SHUTDOWN_TIMEOUT), Effect.result);
    const failure =
      graceful._tag === "Failure"
        ? graceful.failure
        : Option.isNone(graceful.success)
          ? new DeviceOperationError({
              operation: "shutdown",
              reason: "request_failed",
              cause: `The device did not shut down within ${Duration.format(GRACEFUL_SHUTDOWN_TIMEOUT)}.`,
            })
          : undefined;
    if (!ready.devices.ensureStopped) {
      if (failure) return yield* failure;
    } else {
      const { killed } = yield* ready.devices.ensureStopped(
        { id: deviceId, platform, ...(name ? { name } : {}) },
        failure ? 0 : STOP_GRACE_MS,
      );
      if (failure && killed === 0) {
        // No process was left to kill, so the listing has to agree the device is off.
        const listed = yield* ready.devices.list.pipe(Effect.option);
        const still =
          Option.isNone(listed) ||
          listed.value.devices.find((device) => device.id === deviceId)?.booted !== false;
        if (still) return yield* failure;
      }
      if (failure)
        yield* Effect.logWarning("Device was forced off after its shutdown failed", {
          hostId: ready.hostId,
          deviceId,
          killed,
          cause: failure,
        });
    }
    yield* forgetBoot(ready.hostId, deviceId);
    yield* publish((state) => ({
      ...state,
      devices: state.devices.map((device) =>
        device.hostId === ready.hostId && device.id === deviceId
          ? { ...device, booted: false }
          : device,
      ),
    }));
  });

  const refusePluggedInShutdown = Effect.fn("DeviceService.refusePluggedInShutdown")(function* (
    state: DeviceServiceState,
    target: { readonly hostId: DeviceHostId; readonly deviceId: DeviceId },
  ) {
    const device = state.devices.find(
      (candidate) => candidate.hostId === target.hostId && candidate.id === target.deviceId,
    );
    if (!(device ? device.physical : isApplePhoneId(target.deviceId))) return;
    if ((yield* (yield* resolveHost(target.hostId)).summary).kind === "simlock") return;
    return yield* new DevicePlatformUnavailableError({
      hostId: target.hostId,
      platform: device?.platform ?? "ios",
      reason: "A physical device cannot be shut down from l4code.",
    });
  });

  const sameDevice =
    (target: { readonly hostId: DeviceHostId; readonly deviceId: DeviceId }) =>
    (session: { readonly hostId: DeviceHostId; readonly deviceId: DeviceId }) =>
      session.hostId === target.hostId && session.deviceId === target.deviceId;

  /** `only` narrows the close to sessions still as they were when a caller chose them. */
  const closeSessions = Effect.fn("DeviceService.close")(function* (
    input: DeviceCloseInput,
    only?: (session: DeviceSession) => boolean,
  ) {
    // Open publishes under the same lock; an old close must not release a reopened claim.
    const powered = yield* lifecycleLock.withPermit(
      Effect.gen(function* () {
        const { state } = yield* SynchronizedRef.get(stateRef);
        const inScope = state.sessions.filter(
          (session) =>
            session.threadId === input.threadId &&
            (input.hostId === undefined || session.hostId === input.hostId) &&
            (only?.(session) ?? true),
        );
        const closing =
          input.deviceId === undefined ? inScope : sessionsOpenedBy(inScope, input.deviceId);
        // A shutdown names devices, open here or not; only the ones this thread alone has open go off.
        const targets: Array<{
          readonly hostId: DeviceHostId;
          readonly deviceId: DeviceId;
          readonly platform: DevicePlatform;
        }> = [];
        if (input.shutdown === undefined) {
          for (const session of closing) {
            if (
              !agentBoots.has(session) ||
              state.sessions.some((other) => other !== session && sameDevice(session)(other))
            )
              continue;
            const record = owned.get(deviceKey(session.hostId, session.deviceId));
            if (record?.bootedFor !== session.threadId || record.bootInstanceUnverified) continue;
            if (record.bootInstance) {
              const ready = yield* currentReadiness(session.hostId);
              const device = findDevice(state, session.hostId, session.deviceId);
              if (!device || !ready?.devices.instance) continue;
              const instance = yield* ready.devices.instance({
                id: device.id,
                name: device.name,
                platform: device.platform,
              });
              if (instance !== record.bootInstance) continue;
            }
            targets.push(session);
          }
        }
        if (input.shutdown) {
          for (const session of closing)
            if (!targets.some(sameDevice(session))) targets.push(session);
          if (closing.length === 0 && input.deviceId !== undefined) {
            const listed = state.devices.filter(
              (device) =>
                device.id === input.deviceId &&
                (input.hostId === undefined || device.hostId === input.hostId),
            );
            const device = listed.length === 1 ? listed[0] : undefined;
            if (!device)
              return yield* new DeviceNotFoundError({
                hostId: input.hostId ?? LOCAL_DEVICE_HOST_ID,
                deviceId: input.deviceId,
              });
            if (device.physical)
              return yield* new DevicePlatformUnavailableError({
                hostId: device.hostId,
                platform: device.platform,
                reason: "A physical device cannot be shut down from l4code.",
              });
            targets.push({
              hostId: device.hostId,
              deviceId: device.id,
              platform: device.platform,
            });
          }
          if (targets.length === 0)
            return yield* new DeviceHostUnavailableError({
              hostId: input.hostId ?? LOCAL_DEVICE_HOST_ID,
              reason:
                "No device is open in this thread, so nothing was turned off. Name the device to turn off.",
            });
          for (const target of targets) {
            yield* refusePluggedInShutdown(state, target);
            const others = state.sessions.filter(
              (session) => session.threadId !== input.threadId && sameDevice(target)(session),
            );
            if (others.length > 0)
              return yield* new DeviceInUseError({
                hostId: target.hostId,
                deviceId: target.deviceId,
                threadIds: [...new Set(others.map((session) => session.threadId))],
              });
          }
        }
        for (const session of closing) {
          const host = yield* resolveHost(session.hostId);
          const ready = yield* host.current;
          // A lost SSH tunnel does not establish that the remote daemon stopped.
          if (!ready && (yield* host.summary).kind === "ssh")
            return yield* new DeviceHostUnavailableError({
              hostId: session.hostId,
              hostLabel: host.label,
              reason: "Device host is reconnecting. Retry close after it reconnects.",
            });
          if (ready?.releaseAgentSession) {
            const name = yield* agentDeviceSession(
              session.threadId,
              session.hostId,
              session.deviceId,
            ).pipe(Effect.provideService(Digest.Digest, digest));
            const daemon = lastDriverSession(name);
            if (daemon !== null) yield* ready.releaseAgentSession(daemon, session.deviceId);
          }
        }
        if (targets.length) yield* releaseLaunchers(closing);
        const powered: Array<DeviceReadiness> = [];
        for (const target of targets) {
          const ready = yield* currentReadiness(target.hostId);
          if (!ready)
            return yield* new DeviceHostUnavailableError({
              hostId: target.hostId,
              reason: "Device host is not running. Reconnect before retrying close.",
            });
          if (
            findDevice(state, target.hostId, target.deviceId)?.booted === false &&
            closing.length === 0
          )
            continue;
          yield* shutdownDevice(ready, target.deviceId, target.platform);
          powered.push(ready);
        }
        yield* publish((current) => ({
          ...current,
          sessions: current.sessions.filter((session) => !closing.includes(session)),
        }));
        return powered;
      }),
    );
    yield* Effect.forEach(powered, refreshAfterShutdown, { discard: true });
  });
  const close: DeviceService["Service"]["close"] = (input) => closeSessions(input);

  // Sessions retire before the power-off, while their agent-device sessions can still close the app;
  // agent-device keeps a claim whose app close fails.
  const shutdown: DeviceService["Service"]["shutdown"] = Effect.fn("DeviceService.shutdown")(
    function* (input) {
      const host = yield* resolveHost(input.hostId);
      yield* refusePluggedInShutdown((yield* SynchronizedRef.get(stateRef)).state, {
        hostId: host.id,
        deviceId: input.deviceId,
      });
      const retired: DeviceSession[] = [];
      yield* Effect.gen(function* () {
        yield* publish(
          (current) => ({
            ...current,
            sessions: current.sessions.filter(
              (session) => !(session.hostId === host.id && session.deviceId === input.deviceId),
            ),
          }),
          retired,
        );
        const ready = yield* readiness(host.id);
        yield* shutdownDevice(ready, input.deviceId, input.platform);
        yield* refreshAfterShutdown(ready);
      }).pipe(Effect.ensuring(Effect.suspend(() => releaseReservations(retired))));
    },
  );

  const create: DeviceService["Service"]["create"] = Effect.fn("DeviceService.create")(
    function* (input) {
      const host = yield* resolveHost(input.hostId);
      yield* ensurePlatform(host, input.platform);
      const ready = yield* readiness(host.id);
      if (machineQueue) {
        const { kind } = yield* host.summary;
        if (
          (kind === "local" || kind === "ssh") &&
          (yield* machineQueue
            .blocked(input.threadId, ready, true)
            .pipe(Effect.orElseSucceed(() => true)))
        )
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            reason: "Simulator creation waits for the machine reservation to clear.",
          });
      }
      if (!ready.devices.create)
        return yield* new DevicePlatformUnavailableError({
          hostId: host.id,
          platform: input.platform,
          reason: "This host cannot create devices. Open one it lists.",
        });
      const id = DeviceId.make(
        yield* ready.devices.create({
          platform: input.platform,
          name: `${input.model} (l4code)`,
          model: input.model,
          runtime: input.runtime,
        }),
      );
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      yield* updateOwned(host.id, id, () => ({
        hostId: host.id,
        deviceId: id,
        platform: input.platform,
        createdFor: input.threadId,
        createdAt,
      }));
      const device = findDevice(yield* refresh(ready), host.id, id);
      if (!device) return yield* new DeviceNotFoundError({ hostId: host.id, deviceId: id });
      return device;
    },
  );

  /** Whether anything has the device open or opening; an AVD by any emulator running it. */
  const claimedIn = (state: DeviceServiceState, record: OwnedDevice, ignoreQueued = false) => {
    const key = deviceKey(record.hostId, record.deviceId);
    for (const openingKey of inProgressBooted.values()) {
      if (openingKey === key) return true;
    }
    const isRecord = (deviceId: string, name?: string) =>
      deviceId === record.deviceId || (record.platform === "android" && name === record.deviceId);
    return (
      state.sessions.some(
        (session) =>
          session.hostId === record.hostId &&
          isRecord(session.deviceId, findDevice(state, session.hostId, session.deviceId)?.name),
      ) ||
      (state.bootingDevices ?? []).some(
        (entry) =>
          entry.hostId === record.hostId &&
          isRecord(entry.id, entry.name) &&
          !(ignoreQueued && queuedOpens.has(queuedKey(entry))),
      )
    );
  };

  const readSimulatorUse = (hostId: DeviceHostId, ready: DeviceHost.DeviceHostReady) =>
    ready.devices.simulatorUse
      ? ready.devices.simulatorUse.pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not tell which simulators are in use", {
              hostId,
              cause,
            }).pipe(Effect.as(undefined)),
          ),
        )
      : Effect.undefined;

  // Simulators a build, test or script booted outside l4code go off too once nothing uses them.
  // What l4code booted follows its own records instead, and another l4code's hub may be showing any.
  const releaseIdleSimulators = Effect.fn("DeviceService.releaseIdleSimulators")(function* (
    uses: ReadonlyMap<DeviceHostId, SimulatorUse>,
    now: number,
  ) {
    const seen = new Set<string>();
    for (const [hostId, use] of uses) {
      if (use.sharedHost) continue;
      const { state } = yield* SynchronizedRef.get(stateRef);
      if (bootingOn(state, hostId)) continue;
      const due: Array<{
        readonly deviceId: DeviceId;
        readonly udid: string;
        readonly instance: number;
        readonly key: string;
      }> = [];
      for (const [udid, instance] of use.booted) {
        const deviceId = DeviceId.make(
          state.devices.find(
            (device) => device.hostId === hostId && device.id.toUpperCase() === udid,
          )?.id ?? udid,
        );
        const record = { hostId, deviceId, platform: "ios" as const };
        if (
          owned.get(deviceKey(hostId, deviceId))?.bootedFor ||
          use.driven.has(udid) ||
          claimedIn(state, record, true)
        )
          continue;
        const key = `${deviceKey(hostId, deviceId)}\u0000${instance}`;
        seen.add(key);
        const since = idleSimulatorSince.get(key) ?? now;
        idleSimulatorSince.set(key, since);
        if (now - since >= Duration.toMillis(IDLE_SIMULATOR_GRACE))
          due.push({ deviceId, udid, instance, key });
      }
      if (due.length === 0) continue;
      yield* Effect.gen(function* () {
        const ready = yield* readinessIfSupported(hostId);
        if (!ready) return;
        for (const { deviceId, udid, instance, key } of due)
          yield* lifecycleLock
            .withPermit(
              Effect.gen(function* () {
                const current = (yield* SynchronizedRef.get(stateRef)).state;
                if (claimedIn(current, { hostId, deviceId, platform: "ios" }, true)) {
                  idleSimulatorSince.delete(key);
                  return;
                }
                // Earlier shutdowns can take minutes, so the snapshot that made it due may be stale.
                const latest = yield* readSimulatorUse(hostId, ready);
                if (!latest) return;
                if (
                  latest.sharedHost ||
                  latest.driven.has(udid) ||
                  latest.booted.get(udid) !== instance
                ) {
                  idleSimulatorSince.delete(key);
                  return;
                }
                yield* Effect.logInfo("Turning off a simulator nothing uses", {
                  hostId,
                  deviceId,
                });
                yield* shutdownDevice(ready, deviceId, "ios");
              }),
            )
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not turn off an unused simulator", {
                  hostId,
                  deviceId,
                  cause,
                }),
              ),
            );
        yield* refreshAfterShutdown(ready);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Device host unavailable for turning off simulators", {
            hostId,
            cause,
          }),
        ),
      );
    }
    for (const key of idleSimulatorSince.keys()) if (!seen.has(key)) idleSimulatorSince.delete(key);
  });

  const releaseUnused: DeviceService["Service"]["releaseUnused"] = Effect.fn(
    "DeviceService.releaseUnused",
  )(function* (use) {
    if (!(yield* readDeviceSettings.pipe(Effect.orElseSucceed(() => ({ enabled: false })))).enabled)
      return;
    const now = yield* Clock.currentTimeMillis;
    const { state } = yield* SynchronizedRef.get(stateRef);
    const threadIds = new Set<ThreadId>(state.sessions.map((session) => session.threadId));
    const owners = (record: OwnedDevice) =>
      record.createdFor ? [record.createdFor, ...(record.usedBy ?? [])] : [];
    for (const record of owned.values()) for (const owner of owners(record)) threadIds.add(owner);
    const uses = new Map<ThreadId, DeviceUse>();
    for (const threadId of threadIds) uses.set(threadId, yield* use(threadId));
    const dataExpired = (record: OwnedDevice) =>
      owners(record).length > 0 &&
      owners(record).every((owner) => {
        const ownerUse = uses.get(owner);
        return ownerUse?._tag === "ended" && ownerUse.dataExpired;
      });
    const idleMs = Duration.toMillis(AGENT_DEVICE_IDLE);
    for (const session of state.sessions) {
      const threadUse = uses.get(session.threadId);
      if (threadUse?._tag !== "ended") {
        if (session.openedBy !== "agent") continue;
        const opened = Date.parse(session.openedAt);
        if (reservations.has(session)) {
          if (threadUse?._tag !== "idle") {
            const since = now - Duration.toMillis(IDLE_SIMULATOR_GRACE);
            if (Math.max(opened, lastScreenshot.get(session) ?? opened) > since) continue;
            const name = yield* agentDeviceSession(
              session.threadId,
              session.hostId,
              session.deviceId,
            ).pipe(Effect.provideService(Digest.Digest, digest));
            const launcher = boundLaunchers.get(name)?.launcher;
            if (launcher && launchers?.inUse && (yield* launchers.inUse(launcher, since))) continue;
          }
          const ready = yield* readinessIfSupported(session.hostId).pipe(
            Effect.orElseSucceed(() => null),
          );
          const use = ready ? yield* readSimulatorUse(session.hostId, ready) : undefined;
          if (use?.driven.has(session.deviceId.toUpperCase())) continue;
        } else if (threadUse?._tag !== "idle" || now - Math.max(threadUse.since, opened) < idleMs) {
          continue;
        }
      }
      yield* closeSessions(
        { threadId: session.threadId, hostId: session.hostId, deviceId: session.deviceId },
        (current) => current === session,
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not release an unused device", { session, cause }),
        ),
      );
    }
    const latest = (yield* SynchronizedRef.get(stateRef)).state;
    const simulatorUses = new Map<DeviceHostId, SimulatorUse>();
    for (const host of hosts.values()) {
      const summary = yield* host.summary;
      if (!summary.platforms.some((p) => p.platform === "ios" && p.available)) continue;
      // This machine's hub starts so a build's simulator goes off even before any panel opens.
      const ready =
        (yield* host.current) ??
        (summary.kind === "local"
          ? yield* readinessIfSupported(host.id).pipe(Effect.orElseSucceed(() => null))
          : null);
      const use = ready ? yield* readSimulatorUse(host.id, ready) : undefined;
      if (use) simulatorUses.set(host.id, use);
    }
    const driven = (record: { readonly hostId: DeviceHostId; readonly deviceId: string }) =>
      simulatorUses.get(record.hostId)?.driven.has(record.deviceId.toUpperCase()) === true;
    const due = new Map<DeviceHostId, Array<OwnedDevice>>();
    for (const record of owned.values()) {
      const key = deviceKey(record.hostId, record.deviceId);
      const expired = dataExpired(record);
      if (
        claimedIn(latest, record, !expired) ||
        (!record.bootedFor && !expired) ||
        driven(record)
      ) {
        unclaimedSince.delete(key);
        continue;
      }
      const since = unclaimedSince.get(key) ?? now;
      unclaimedSince.set(key, since);
      if (now - since < Duration.toMillis(UNCLAIMED_DEVICE_GRACE)) continue;
      due.set(record.hostId, [...(due.get(record.hostId) ?? []), record]);
    }
    for (const [hostId, records] of due) {
      yield* Effect.gen(function* () {
        // Starting the hub is how a device left on before a restart gets turned off.
        const ready = yield* readinessIfSupported(hostId);
        if (!ready) return;
        const listed = yield* refresh(ready);
        const status = listed.hostStatuses[hostId];
        for (const record of records) {
          // A listing that missed a platform cannot show what is running there.
          if (
            status?.incompletePlatforms?.includes(record.platform) ||
            (record.platform === "android" && status?.androidDiscoveryIncomplete)
          )
            continue;
          const key = deviceKey(record.hostId, record.deviceId);
          const device = findDevice(listed, hostId, record.deviceId);
          // An open can start while the host lists devices, so claims are read again under its lock.
          yield* lifecycleLock
            .withPermit(
              Effect.gen(function* () {
                const current = owned.get(key);
                if (!current) return;
                if (
                  claimedIn(
                    (yield* SynchronizedRef.get(stateRef)).state,
                    current,
                    !dataExpired(current),
                  )
                ) {
                  unclaimedSince.delete(key);
                  return;
                }
                const expired = dataExpired(current);
                if (device?.booted && current.bootedFor) {
                  if (current.bootInstanceUnverified) {
                    yield* Effect.logInfo("Could not verify who booted a running device", {
                      hostId,
                      deviceId: record.deviceId,
                    });
                    yield* forgetBoot(hostId, record.deviceId);
                    return;
                  }
                  const instance =
                    current.bootInstance && ready.devices.instance
                      ? yield* ready.devices.instance({
                          id: record.deviceId,
                          platform: record.platform,
                          name: device.name,
                        })
                      : current.bootInstance;
                  if (instance !== current.bootInstance) {
                    yield* Effect.logInfo("A device l4code booted was restarted by someone else", {
                      hostId,
                      deviceId: record.deviceId,
                    });
                    yield* forgetBoot(hostId, record.deviceId);
                    return;
                  }
                  if (record.platform === "ios") {
                    const latest = yield* readSimulatorUse(hostId, ready);
                    if (latest?.driven.has(record.deviceId.toUpperCase())) {
                      unclaimedSince.delete(key);
                      return;
                    }
                  }
                  yield* Effect.logInfo("Turning off a device nothing needs", {
                    hostId,
                    deviceId: record.deviceId,
                  });
                  yield* shutdownDevice(ready, record.deviceId, record.platform);
                }
                // A created device someone else turned on is in use; it goes once they turn it off.
                // A running emulator is listed by its serial, under its AVD's name.
                const running =
                  (device?.booted && !current.bootedFor) ||
                  (record.platform === "android" &&
                    listed.devices.some(
                      (candidate) =>
                        candidate.hostId === hostId &&
                        candidate.booted &&
                        candidate.name === record.deviceId,
                    ));
                if (!expired || running || !ready.devices.remove) return;
                yield* Effect.logInfo("Deleting a device whose threads' data expired", {
                  hostId,
                  deviceId: record.deviceId,
                  threadId: current.createdFor,
                });
                yield* ready.devices.remove({ id: record.deviceId, platform: record.platform });
                yield* updateOwned(hostId, record.deviceId, () => undefined);
                unclaimedSince.delete(key);
              }),
            )
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not release a device l4code started", {
                  hostId,
                  deviceId: record.deviceId,
                  cause,
                }),
              ),
            );
        }
        yield* refreshAfterShutdown(ready);
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Device host unavailable for releasing devices", { hostId, cause }),
        ),
      );
    }
    yield* releaseIdleSimulators(simulatorUses, now);
    for (const host of hosts.values()) {
      const ready = yield* host.current;
      const booting = bootingOn(latest, host.id);
      const runsSimulators = (yield* host.summary).platforms.some(
        (platform) => platform.platform === "ios" && platform.available,
      );
      if (!ready?.devices.reapOrphans || booting || !runsSimulators) continue;
      if (now - (lastReapAt.get(host.id) ?? -Infinity) < ORPHAN_REAP_INTERVAL_MS) continue;
      lastReapAt.set(host.id, now);
      yield* ready.devices.reapOrphans.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not reap orphaned simulator processes", {
            hostId: host.id,
            cause,
          }),
        ),
      );
    }
  });

  const screenshot: DeviceService["Service"]["screenshot"] = Effect.fn("DeviceService.screenshot")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      const now = yield* Clock.currentTimeMillis;
      for (const session of reservations.keys()) {
        if (session.hostId === device.hostId && session.deviceId === device.id)
          lastScreenshot.set(session, now);
      }
      const bytes = yield* ready.devices.screenshot(device);
      const png = extractPng(bytes);
      if (png === undefined) {
        return yield* new DeviceOperationError({
          operation: "screenshot",
          reason: "hub_rejected",
          cause: `The hub returned ${bytes.length} bytes without a complete PNG.`,
        });
      }
      return { device, png };
    },
  );

  const resolveDevice = Effect.fn("DeviceService.resolveDevice")(function* (
    hostId: DeviceHostId | undefined,
    deviceId: DeviceId,
  ) {
    const host = yield* resolveHost(hostId);
    const ready = yield* readiness(host.id);
    const { state } = yield* SynchronizedRef.get(stateRef);
    const device =
      findDevice(state, host.id, deviceId) ?? findDevice(yield* refresh(ready), host.id, deviceId);
    if (!device) return yield* new DeviceNotFoundError({ hostId: host.id, deviceId });
    return { ready, device };
  });

  const detail: DeviceService["Service"]["detail"] = Effect.fn("DeviceService.detail")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      const read = yield* readDeviceDetail(ready, device.platform, device.id);
      return {
        hostId: ready.hostId,
        deviceId: device.id,
        settings: read.settings,
        foregroundApp: read.foregroundApp,
        readAt: DateTime.formatIso(yield* DateTime.now),
      };
    },
  );

  const action: DeviceService["Service"]["action"] = Effect.fn("DeviceService.action")(
    function* (input) {
      const { ready, device } = yield* resolveDevice(input.hostId, input.deviceId);
      yield* runDeviceAction(ready, device.platform, input);
      return yield* detail({ hostId: ready.hostId, deviceId: device.id });
    },
  );

  const queueSnapshots = () => {
    const cached = new Map<DeviceHostId, MachineQueueSnapshot | undefined>();
    return Effect.fn("DeviceService.queueSnapshot")(function* (hostId: DeviceHostId) {
      if (cached.has(hostId)) return cached.get(hostId);
      const ready = machineQueue ? yield* currentReadiness(hostId) : null;
      const snapshot =
        machineQueue && ready
          ? yield* machineQueue.hostSnapshot(ready).pipe(
              Effect.map((value): MachineQueueSnapshot | undefined => value),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      cached.set(hostId, snapshot);
      return snapshot;
    });
  };
  const queued = (state: DeviceServiceState, hostId: DeviceHostId) => {
    const kind = state.hosts.find((host) => host.id === hostId)?.kind;
    return kind === "local" || kind === "ssh";
  };
  const opened = (state: DeviceServiceState, device: DeviceSummary) =>
    state.sessions.some(
      (session) => session.hostId === device.hostId && session.deviceId === device.id,
    );
  const queueKey = (device: DeviceSummary) =>
    device.platform === "android" && !device.physical ? device.name : device.id;
  const freeRealDevice = (
    state: DeviceServiceState,
    input: {
      readonly platform: DevicePlatform;
      readonly shapes: ReadonlyArray<string>;
      readonly near?: DeviceHostId | undefined;
      readonly only?: DeviceHostId | undefined;
    },
  ) => {
    const rank = (device: DeviceSummary) =>
      (device.hostId === input.near ? 0 : device.hostId === LOCAL_DEVICE_HOST_ID ? 1 : 2) * 10 +
      input.shapes.indexOf(formFactor(device.name));
    return state.devices
      .filter(
        (device) =>
          device.physical &&
          device.platform === input.platform &&
          input.shapes.includes(formFactor(device.name)) &&
          (input.only === undefined || device.hostId === input.only) &&
          queued(state, device.hostId) &&
          !opened(state, device),
      )
      .toSorted((a, b) => rank(a) - rank(b))[0];
  };

  const preferRealDevice: DeviceService["Service"]["preferRealDevice"] = Effect.fn(
    "DeviceService.preferRealDevice",
  )(function* (device, threadId) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    if (device.physical || !queued(state, device.hostId)) return device;
    const holdsOne = state.sessions.some(
      (session) =>
        session.threadId === threadId &&
        findDevice(state, session.hostId, session.deviceId)?.physical === true &&
        session.platform === device.platform,
    );
    if (holdsOne) return device;
    const real = freeRealDevice(state, {
      platform: device.platform,
      shapes: [formFactor(device.name)],
      near: device.hostId,
    });
    if (!real) return device;
    if (
      real.hostId !== device.hostId &&
      !(yield* agentReadinessIfSupported(real.hostId).pipe(
        Effect.map((ready) => ready !== null),
        Effect.orElseSucceed(() => false),
      ))
    )
      return device;
    const ready = machineQueue ? yield* currentReadiness(device.hostId) : undefined;
    if (machineQueue && ready)
      yield* machineQueue.withdraw({ threadId, device, ready }).pipe(Effect.ignore);
    return real;
  });

  const routeDevice: DeviceService["Service"]["routeDevice"] = Effect.fn(
    "DeviceService.routeDevice",
  )(function* ({ platform, hostId }) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    const shapes = ["phone", "tablet"];
    const real = freeRealDevice(state, { platform, shapes, only: hostId });
    if (real) return real;
    const simulators = state.devices.filter(
      (device) =>
        !device.physical &&
        device.platform === platform &&
        shapes.includes(formFactor(device.name)) &&
        (hostId === undefined || device.hostId === hostId) &&
        queued(state, device.hostId),
    );
    const snapshot = queueSnapshots();
    const admits = new Map<DeviceSummary, boolean>();
    const held = new Map<DeviceSummary, boolean>();
    for (const device of simulators) {
      const queue = yield* snapshot(device.hostId);
      const key = queueKey(device);
      if (!queue) {
        admits.set(device, !machineQueue);
        held.set(device, false);
        continue;
      }
      if (queue.simulatorLimit === 0) continue;
      const running = queue.active;
      const used = new Set(
        state.devices
          .filter((d) => d.hostId === device.hostId && d.booted && !d.physical)
          .map(queueKey),
      );
      for (const entry of running) if (entry.deviceId) used.add(entry.deviceId);
      const taken = running.some((entry) => entry.deviceId === key);
      held.set(device, taken);
      admits.set(
        device,
        queue.waiting.every(
          (entry) =>
            entry.deviceId !== undefined &&
            running.some((active) => active.deviceId === entry.deviceId),
        ) &&
          running.length < queue.simulatorLimit &&
          !running.some((entry) => entry.kind === "game") &&
          !taken &&
          (used.has(key) || used.size < queue.simulatorLimit),
      );
    }
    const rank = (device: DeviceSummary) =>
      (admits.get(device) ? 0 : 1000) +
      (device.hostId === LOCAL_DEVICE_HOST_ID ? 0 : 100) +
      (opened(state, device) || held.get(device) ? 20 : device.booted ? 0 : 10) +
      shapes.indexOf(formFactor(device.name));
    return simulators
      .filter((device) => admits.has(device))
      .toSorted((a, b) => rank(a) - rank(b))[0];
  });

  const sessionsForThread: DeviceService["Service"]["sessionsForThread"] = (threadId) =>
    SynchronizedRef.get(stateRef).pipe(
      Effect.map(({ state }) => state.sessions.filter((session) => session.threadId === threadId)),
    );

  const ancestors = (hostId: DeviceHostId, threadId: ThreadId) =>
    machineQueue
      ? machineQueue.ancestorsOf(threadId).pipe(
          Effect.mapError(
            (cause) =>
              new DeviceHostUnavailableError({
                hostId,
                reason: "Could not verify device ownership.",
                cause,
              }),
          ),
        )
      : Effect.succeed([]);

  const agentClaims: DeviceService["Service"]["agentClaims"] = Effect.fn(
    "DeviceService.agentClaims",
  )(function* (input) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    const claims = yield* Effect.filter(
      state.sessions.filter(
        (session) =>
          session.threadId !== input.threadId &&
          session.hostId === input.hostId &&
          session.deviceId === input.deviceId,
      ),
      (session) =>
        agentDeviceSession(session.threadId, session.hostId, session.deviceId).pipe(
          Effect.provideService(Digest.Digest, digest),
          Effect.map((name) => boundLaunchers.has(name) && !hostSessionLaunchers.has(name)),
        ),
    );
    if (
      !claims.length ||
      !machineQueue ||
      !findDevice(state, input.hostId, input.deviceId)?.physical
    )
      return claims;
    const parents = yield* ancestors(input.hostId, input.threadId);
    return yield* Effect.filter(claims, (claim) =>
      parents.includes(claim.threadId)
        ? Effect.succeed(false)
        : ancestors(input.hostId, claim.threadId).pipe(
            Effect.map((ids) => !ids.includes(input.threadId)),
          ),
    );
  });

  const releaseIdleClaim: DeviceService["Service"]["releaseIdleClaim"] = Effect.fn(
    "DeviceService.releaseIdleClaim",
  )(function* (claim, idle, requester) {
    const grace = 15_000;
    const attempt = lifecycleLock.withPermit(
      Effect.gen(function* () {
        const { state } = yield* SynchronizedRef.get(stateRef);
        // Identity, not thread/host/device: a reopened session is a new claim.
        if (!state.sessions.includes(claim)) return false;
        const disposition = yield* idle;
        if (!disposition) return false;
        const host = yield* resolveHost(claim.hostId);
        const ready = yield* host.current;
        if (!ready && (yield* host.summary).kind === "ssh") return false;
        const name = yield* agentDeviceSession(claim.threadId, claim.hostId, claim.deviceId).pipe(
          Effect.provideService(Digest.Digest, digest),
        );
        const daemon = lastDriverSession(name);
        const physical = findDevice(state, claim.hostId, claim.deviceId)?.physical;
        if (physical && requester && machineQueue && ready) {
          const { kind } = yield* host.summary;
          if (
            (kind === "local" || kind === "ssh") &&
            (yield* machineQueue
              .blocked(requester, { ...ready, hostId: claim.hostId })
              .pipe(Effect.orElseSucceed(() => true)))
          )
            return false;
        }
        const launcher = boundLaunchers.get(name)?.launcher;
        const managed =
          physical && launcher && launchers?.retireAtBoundary && !hostSessionLaunchers.has(name);
        if (
          disposition === "resumable" &&
          (!managed || claim.openedBy !== "agent" || !ready?.releaseAgentSession || daemon === null)
        )
          return false;
        if (managed) {
          const cutoff =
            disposition === "resumable" ? (yield* Clock.currentTimeMillis) - grace : null;
          if (cutoff !== null && (lastScreenshot.get(claim) ?? -Infinity) > cutoff)
            return "recent" as const;
          const retired = yield* launchers.retireAtBoundary(launcher, cutoff);
          if (retired !== true) return retired;
        }
        if (physical) sharedDevices.add(deviceKey(claim.hostId, claim.deviceId));
        if (ready?.releaseAgentSession) {
          if (daemon !== null) yield* ready.releaseAgentSession(daemon, claim.deviceId);
        }
        if (claim.openedBy === "user") {
          yield* releaseLaunchers([claim], true);
          return true;
        }
        yield* publish((current) => ({
          ...current,
          sessions: current.sessions.filter((session) => session !== claim),
        }));
        return true;
      }),
    );
    const first = yield* attempt;
    if (first !== "recent") return first;
    yield* Effect.sleep(grace + 1);
    return (yield* attempt) === true;
  });

  const locate = <T extends { readonly hostId: DeviceHostId }>(
    state: DeviceServiceState,
    input: { readonly hostId?: DeviceHostId | undefined; readonly deviceId: DeviceId },
    matches: ReadonlyArray<T>,
  ): Effect.Effect<Option.Option<T>, DeviceHostAmbiguousError | DeviceOnOtherHostError> => {
    const named = (id: DeviceHostId) => namedHost(state, id);
    const onHost = matches.filter(
      (match) => input.hostId === undefined || match.hostId === input.hostId,
    );
    const hostIds = [...new Set(onHost.map((match) => match.hostId))];
    if (hostIds.length === 1) return Effect.succeedSome(onHost.at(-1)!);
    if (hostIds.length > 1) {
      return Effect.fail(
        new DeviceHostAmbiguousError({ deviceId: input.deviceId, hosts: hostIds.map(named) }),
      );
    }
    const elsewhere = [...new Set(matches.map((match) => match.hostId))];
    return input.hostId !== undefined && elsewhere.length > 0
      ? Effect.fail(
          new DeviceOnOtherHostError({
            deviceId: input.deviceId,
            host: named(input.hostId),
            hosts: elsewhere.map(named),
          }),
        )
      : Effect.succeedNone;
  };

  const locateDevice: DeviceService["Service"]["locateDevice"] = Effect.fn(
    "DeviceService.locateDevice",
  )(function* (input) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    const byId = state.devices.filter((device) => device.id === input.deviceId);
    if (byId.some((device) => input.hostId === undefined || device.hostId === input.hostId)) {
      return yield* locate(state, input, byId);
    }
    const scopeHosts =
      input.hostId === undefined ? state.hosts.map((host) => host.id) : [input.hostId];
    const failed = scopeHosts.flatMap((id) => {
      const failure = failedListings.get(id);
      return failure !== undefined ? [{ ...namedHost(state, id), failure }] : [];
    });
    // A shut-down AVD is listed by its name and a running one by its adb serial.
    const byAvdName = failed.some(({ failure }) => failure.androidIncomplete)
      ? []
      : state.devices.filter(
          (device) =>
            device.platform === "android" &&
            !device.physical &&
            device.booted &&
            device.name === input.deviceId,
        );
    const avdInScope = byAvdName.filter(
      (device) => input.hostId === undefined || device.hostId === input.hostId,
    );
    if (avdInScope.length > 0) {
      const located = yield* locate(state, input, avdInScope);
      // Several emulators running one AVD: its name picks none of them.
      return Option.filter(
        located,
        (device) => avdInScope.filter((other) => other.hostId === device.hostId).length === 1,
      );
    }
    // A failed or incomplete refresh keeps the previous devices, so the device may be there unlisted.
    if (failed.length > 0) {
      return yield* new DeviceListFailedError({
        deviceId: input.deviceId,
        hosts: failed.map(({ id, label, failure }) => ({ id, label, detail: failure.detail })),
      });
    }
    return yield* locate(state, input, [...byId, ...byAvdName]);
  });

  const locateSession: DeviceService["Service"]["locateSession"] = Effect.fn(
    "DeviceService.locateSession",
  )(function* (input) {
    const { state } = yield* SynchronizedRef.get(stateRef);
    return yield* locate(
      state,
      input,
      sessionsOpenedBy(
        state.sessions.filter((session) => session.threadId === input.threadId),
        input.deviceId,
      ),
    );
  });

  // Sessions live in memory, so this removes every launcher a previous run left behind.
  yield* pruneLaunchers;

  return {
    ...DeviceService.of({
      testHost,
      updateTool: Effect.fn("DeviceService.updateTool")(function (tool) {
        return lifecycleLock.withPermit(
          Effect.gen(function* () {
            if (!installTool)
              return yield* new DeviceOperationError({
                operation: "update device tool",
                reason: "request_failed",
                cause: new Error("Tool installation is unavailable in this device service."),
              });
            yield* installTool(tool);
            return yield* inspect;
          }),
        );
      }),
      retryHost,
      inspect,
      easAccount: Effect.fn("DeviceService.easAccount")(function () {
        return Effect.fail(
          new DeviceEasAccountError({
            reason: "Expo accounts are unavailable in this device service.",
          }),
        );
      }),
      simlockIdentity: Effect.fn("DeviceService.simlockIdentity")(function () {
        return Effect.fail(
          new DeviceSimlockIdentityError({
            reason: "Simlock hosts are unavailable in this device service.",
          }),
        );
      }),
      agentTarget: Effect.fn("DeviceService.agentTarget")(function* (input) {
        const host = yield* resolveHost(input.hostId);
        const ready = yield* agentReadinessIfSupported(input.hostId);
        if (!ready)
          return yield* new DeviceHostUnavailableError({
            hostId: host.id,
            hostLabel: host.label,
            reason:
              "Agent device access requires enabled device support, agent access, and an available simulator platform on this host.",
          });
        const { configPath, agentDeviceId, boundSession, installDirectory } =
          yield* lifecycleLock.withPermit(
            Effect.gen(function* () {
              if (hosts.get(host.id) !== host)
                return yield* new DeviceHostUnavailableError({
                  hostId: host.id,
                  hostLabel: host.label,
                  reason: "Host configuration changed. Retry the operation.",
                });
              if (ready.devices.agentEndpoint) {
                const endpoint = yield* ready.devices.agentEndpoint(input.deviceId);
                return {
                  configPath: yield* configureAgent(input.hostId, endpoint, input.deviceId),
                  agentDeviceId: endpoint.agentDeviceId,
                  boundSession: endpoint.session,
                  installDirectory: endpoint.installDirectory,
                };
              }
              if (!ready.agentDevice)
                return yield* new DeviceHostUnavailableError({
                  hostId: host.id,
                  hostLabel: host.label,
                  reason: "This host has no agent-device daemon.",
                });
              return {
                configPath: yield* configureAgent(input.hostId, ready.agentDevice),
                agentDeviceId: input.deviceId,
                boundSession: undefined,
                installDirectory: undefined,
              };
            }),
          );
        const ownSession = yield* agentDeviceSession(
          input.threadId,
          input.hostId,
          input.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        if (boundSession) hostSessionLaunchers.add(ownSession);
        const { state } = yield* SynchronizedRef.get(stateRef);
        const owner =
          !boundSession && machineQueue && findDevice(state, input.hostId, input.deviceId)?.physical
            ? (yield* ancestors(input.hostId, input.threadId)).at(-1)
            : undefined;
        const session =
          boundSession ??
          (owner
            ? yield* agentDeviceSession(owner, input.hostId, input.deviceId).pipe(
                Effect.provideService(Digest.Digest, digest),
              )
            : ownSession);
        return {
          agentDeviceId,
          session,
          args: ["--config", configPath, "--session", session],
          installDirectory,
        };
      }),
      agentLauncher: Effect.fn("DeviceService.agentLauncher")(function* ({
        targetArgs,
        exclusive,
        daemonSession,
        ...target
      }) {
        if (!launchers)
          return yield* new DeviceHostUnavailableError({
            hostId: target.hostId,
            reason: "Agent launchers are unavailable in this device service.",
          });
        const session = yield* agentDeviceSession(
          target.threadId,
          target.hostId,
          target.deviceId,
        ).pipe(Effect.provideService(Digest.Digest, digest));
        const bind = launcherLock.withPermit(
          Effect.gen(function* () {
            const { state } = yield* SynchronizedRef.get(stateRef);
            if (
              !state.sessions.some(
                (live) =>
                  live.threadId === target.threadId &&
                  live.hostId === target.hostId &&
                  live.deviceId === target.deviceId,
              )
            )
              return Option.none();
            if (exclusive && (yield* agentClaims(target)).length)
              return yield* new DeviceHostUnavailableError({
                hostId: target.hostId,
                reason:
                  "Another agent has this device. Choose a free device or reopen this one after the current session ends.",
              });
            const managed =
              !!exclusive &&
              !hostSessionLaunchers.has(session) &&
              findDevice(state, target.hostId, target.deviceId)?.physical === true;
            const launcher = yield* launchers.bind({
              session,
              targetArgs,
              ...(managed
                ? {
                    managed,
                    revalidate: sharedDevices.has(deviceKey(target.hostId, target.deviceId)),
                  }
                : {}),
            });
            boundLaunchers.set(session, {
              launcher,
              daemonSession: hostSessionLaunchers.has(session)
                ? session
                : (daemonSession ?? session),
            });
            return Option.some(launcher);
          }),
        );
        return yield* exclusive ? lifecycleLock.withPermit(bind) : bind;
      }),
      state: SynchronizedRef.get(stateRef).pipe(Effect.map(({ state }) => state)),
      subscribe: PubSub.subscribe(statePubSub),
      configure,
      list,
      open,
      close,
      create,
      releaseUnused,
      stopLocalHelpers: lifecycleLock.withPermit(
        hosts.get(LOCAL_DEVICE_HOST_ID)?.stop ?? Effect.void,
      ),
      shutdown,
      detail,
      action,
      screenshot,
      locateDevice,
      locateSession,
      readiness,
      readinessIfSupported,
      agentReadinessIfSupported,
      currentReadiness,
      sessionsForThread,
      preferRealDevice,
      routeDevice,
      agentClaims,
      releaseIdleClaim,
    }),
    setHostStatus,
    syncSettings,
    withLifecycleLock: lifecycleLock.withPermit,
    refreshHosts: Effect.gen(function* () {
      const summaries = yield* Effect.forEach(hosts.values(), (host) => host.summary);
      const unchanged = (id: DeviceHostId) =>
        hosts.has(id) && hosts.get(id) === publishedHosts.get(id);
      for (const id of failedListings.keys()) {
        if (!unchanged(id)) failedListings.delete(id);
      }
      for (const id of listingRevisions.keys()) {
        if (!unchanged(id)) listingRevisions.delete(id);
      }
      for (const id of publishedListingStarts.keys()) {
        if (!unchanged(id)) publishedListingStarts.delete(id);
      }
      for (const id of discoveryDetails.keys()) {
        if (!unchanged(id)) discoveryDetails.delete(id);
      }
      yield* publish((state) => ({
        ...state,
        hosts: summaries,
        hostStatuses: Object.fromEntries(
          Object.entries(state.hostStatuses).filter(([id]) => unchanged(id)),
        ),
        devices: state.devices.filter((device) => unchanged(device.hostId)),
        sessions: state.sessions.filter((session) => unchanged(session.hostId)),
      }));
      publishedHosts = new Map(hosts);
    }),
  };
});

/** @public */
/** @public */
export const make = Effect.gen(function* () {
  const localHost = yield* DeviceHost.DeviceHost;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const ownershipStore = yield* fileOwnershipStore(config.stateDir);
  const runner = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const scope = yield* Scope.Scope;
  const hosts = new Map<DeviceHostId, DeviceHost.DeviceHost["Service"]>([
    [localHost.id, localHost],
  ]);
  const digest = yield* Digest.Digest;
  const configPath = (hostId: DeviceHostId, deviceId?: DeviceId) =>
    agentDeviceConfigPath(config.stateDir, hostId, path, deviceId).pipe(
      Effect.provideService(Digest.Digest, digest),
    );
  const configureAgent = Effect.fn("DeviceService.configureAgent")(
    function* (
      hostId: DeviceHostId,
      endpoint: DeviceHost.AgentDaemonEndpoint & { readonly stateDir?: string | undefined },
      deviceId?: DeviceId,
    ) {
      const file = yield* configPath(hostId, deviceId);
      yield* writeAgentDeviceConfig(config.stateDir, file, endpoint);
      return file;
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.mapError(
      (cause) =>
        new DeviceOperationError({
          operation: "configure agent",
          reason: "settings_failed",
          cause,
        }),
    ),
  );
  const agentCli = resolveNodeExecutable("Device automation").pipe(
    Effect.andThen(ensureAgentDevice(config.baseDir)),
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.map((tool) => tool.entryPath),
    Effect.mapError((error) =>
      error._tag === "NodeRuntimeUnavailableError"
        ? new DeviceHostUnavailableError({
            hostId: LOCAL_DEVICE_HOST_ID,
            hostLabel: LOCAL_DEVICE_HOST_LABEL,
            reason: nodeRuntimeUnavailableMessage("Device automation"),
            cause: error,
          })
        : new DeviceOperationError({
            operation: "install agent CLI",
            reason: "command_failed",
            cause: error,
          }),
    ),
  );
  const launchers: AgentDeviceLaunchers = {
    retireAtBoundary: (launcher, since) =>
      retireAtDeviceBoundary(launcher, since).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    inUse: (launcher, since) =>
      launcherInUse(launcher, since).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => true),
      ),
    bind: Effect.fn("DeviceService.bindLauncher")(
      function* (input) {
        const entryPath = yield* agentCli;
        // The unbound launcher stays current for agents that still call it with flags.
        yield* ensureAgentDeviceShim({ entryPath, stateDir: config.stateDir });
        return yield* bindAgentDeviceLauncher({ entryPath, stateDir: config.stateDir, ...input });
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.catchTags({
        NodeRuntimeUnavailableError: (cause) =>
          Effect.fail(
            new DeviceHostUnavailableError({
              hostId: LOCAL_DEVICE_HOST_ID,
              hostLabel: LOCAL_DEVICE_HOST_LABEL,
              reason: nodeRuntimeUnavailableMessage("Device automation"),
              cause,
            }),
          ),
        PlatformError: (cause) =>
          Effect.fail(
            new DeviceHostUnavailableError({
              hostId: LOCAL_DEVICE_HOST_ID,
              hostLabel: LOCAL_DEVICE_HOST_LABEL,
              reason: "Could not prepare the agent-device launcher.",
              cause,
            }),
          ),
      }),
    ),
    prune: (live) =>
      pruneAgentDeviceLaunchers({ stateDir: config.stateDir, live }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      ),
    // Best effort: an unreachable host fails fast in the launcher's connection check, and the
    // launcher goes either way. Only a failed or timed-out close can leave the device claimed.
    release: (launcher) =>
      resolveNodeExecutable("Device automation").pipe(
        Effect.flatMap((node) =>
          runner.run({
            command: node,
            args: [path.join(path.dirname(launcher), "agent-device-launcher.mjs"), "close"],
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
            timeout: "15 seconds",
            timeoutBehavior: "timedOutResult",
          }),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.flatMap((result) => {
          const outcome = agentDeviceCloseOutcome(result);
          return outcome === "failed" || outcome === "timed-out"
            ? Effect.logWarning("Could not end the agent-device session", {
                launcher,
                outcome,
                stderr: result.stderr.slice(-500),
              })
            : Effect.void;
        }),
        Effect.tapError((cause) =>
          Effect.logWarning("Could not end the agent-device session", { launcher, cause }),
        ),
        Effect.ignore,
      ),
  };
  const probeContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.probe>>>();
  const localTargetContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof isLocalSshDeviceHost>>>();
  const service = yield* makeWithHosts(
    hosts,
    (host) =>
      Effect.gen(function* () {
        if (yield* isLocalSshDeviceHost(host).pipe(Effect.provide(localTargetContext))) {
          return yield* localHost.summary;
        }
        return yield* SshDeviceHost.probe(host).pipe(Effect.provide(probeContext));
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "DeviceHostError" &&
          (isSshCommandError(error.cause) ||
            SshDeviceHost.isSshConnectError(error.cause) ||
            SshDeviceHost.isSshWindowsHostError(error.cause))
            ? new DeviceHostUnavailableError({
                hostId: host.id,
                hostLabel: host.label,
                reason: sshProbeFailureMessage(error),
                cause: error,
              })
            : new DeviceOperationError({
                operation: "probe host",
                reason: "request_failed",
                cause: error,
              }),
        ),
      ),
    configureAgent,
    (tool) =>
      (tool === "hub" ? ensureDeviceHub(config.baseDir) : ensureAgentDevice(config.baseDir)).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ProcessRunner.ProcessRunner, runner),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "update device tool",
              reason:
                cause.reason === "npm_not_found" ? "package_manager_missing" : "command_failed",
              // npm's stderr can carry registry credentials; expose only the reason and exit code.
              ...(cause.exitCode !== undefined ? { exitCode: cause.exitCode } : {}),
              cause,
            }),
        ),
      ),
    launchers,
    ownershipStore,
  );
  const hostContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SshDeviceHost.make>>>();
  const easContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof EasDeviceHost.make>>>();
  const simlockContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof SimlockDeviceHost.make>>>();
  const simlockAgentCli = Effect.fn("DeviceService.simlockAgentCli")(
    function* (hostId: string) {
      const nodePath = yield* resolveNodeExecutable("Device automation");
      const tool = yield* ensureAgentDevice(config.baseDir).pipe(
        Effect.mapError(
          (cause) =>
            new DeviceHost.DeviceHostError({ hostId, step: "installing agent tools", cause }),
        ),
      );
      return { nodePath, entryPath: tool.entryPath };
    },
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
  );
  const configured = new Map<string, { config: DeviceHostConfig; scope: Scope.Closeable }>();
  const unchanged = (current: DeviceHostConfig, previous: DeviceHostConfig) =>
    current.kind === "ssh" && previous.kind === "ssh"
      ? current.label === previous.label &&
        current.target === previous.target &&
        current.port === previous.port &&
        current.identityFile === previous.identityFile
      : JSON.stringify(current) === JSON.stringify(previous);
  const reconcile = Effect.fn("DeviceService.reconcile")(function* (
    configuredHosts: ReadonlyArray<DeviceHostConfig>,
  ) {
    const next = yield* remoteSshDeviceHosts(configuredHosts).pipe(
      Effect.provide(localTargetContext),
    );
    const removed = yield* service.withLifecycleLock(
      Effect.gen(function* () {
        const removed: Array<{ id: string; scope: Scope.Closeable }> = [];
        for (const [id, previous] of configured) {
          if (next.some((host) => host.id === id && unchanged(host, previous.config))) continue;
          hosts.delete(id);
          configured.delete(id);
          removed.push({ id, scope: previous.scope });
        }
        if (removed.length > 0) yield* service.refreshHosts;
        return removed;
      }),
    );
    // Stop old writers before deleting config files or publishing replacements, without blocking healthy hosts.
    yield* Effect.forEach(
      removed,
      ({ id, scope }) =>
        Effect.gen(function* () {
          yield* Scope.close(scope, Exit.void);
          yield* fs.remove(yield* configPath(id), { force: true }).pipe(Effect.ignore);
        }),
      { concurrency: 4, discard: true },
    );
    yield* service.withLifecycleLock(
      Effect.gen(function* () {
        let added = false;
        for (const host of next) {
          if (configured.has(host.id)) continue;
          added = true;
          const hostScope = yield* Scope.fork(scope);
          if (host.kind === "simlock") {
            // Closing this scope releases the host's leases back to the pool.
            const instance = yield* SimlockDeviceHost.make(
              host,
              simlockAgentCli(host.id),
              settings.getSettings.pipe(
                Effect.map((current) =>
                  current.simlockDeviceHosts.find((saved) => saved.id === host.id),
                ),
              ),
              service.retryHost(host.id).pipe(Effect.ignore),
            ).pipe(Effect.provideService(Scope.Scope, hostScope), Effect.provide(simlockContext));
            hosts.set(host.id, instance);
            configured.set(host.id, { config: host, scope: hostScope });
            // Ask the gateway now, so a refused token shows in Settings before anyone opens a device.
            if ((yield* settings.getSettings).enableDeviceSupport)
              yield* instance
                .platformAvailability("ios")
                .pipe(
                  Effect.andThen(service.withLifecycleLock(service.refreshHosts)),
                  Effect.forkIn(hostScope),
                );
            continue;
          }
          if (host.kind === "eas") {
            // Closing this scope stops the host's running sessions, so a changed
            // limit or token never leaves a billed session behind.
            const instance = yield* EasDeviceHost.make(host).pipe(
              Effect.provideService(Scope.Scope, hostScope),
              Effect.provide(easContext),
            );
            hosts.set(host.id, instance);
            configured.set(host.id, { config: host, scope: hostScope });
            continue;
          }
          const instance = yield* SshDeviceHost.make(
            host,
            (ready) =>
              (ready.agentDevice
                ? configureAgent(host.id, ready.agentDevice).pipe(Effect.asVoid)
                : Effect.void
              ).pipe(
                Effect.mapError(
                  (error) =>
                    new DeviceHost.DeviceHostError({
                      hostId: host.id,
                      step: "configuring agent access",
                      cause: error,
                    }),
                ),
              ),
            (status, detail) =>
              service
                .setHostStatus(host.id, { status, ...(detail ? { detail } : {}) })
                .pipe(Effect.asVoid),
          ).pipe(Effect.provideService(Scope.Scope, hostScope), Effect.provide(hostContext));
          hosts.set(host.id, instance);
          configured.set(host.id, { config: host, scope: hostScope });
        }
        // Refresh again after removed scopes closed so a late status write from an old host cannot linger.
        if (added || removed.length > 0) yield* service.refreshHosts;
      }),
    );
  });
  const changes = yield* settings.subscribeChanges;
  // Each kind has its own settings list; an id two lists share stays the first one's.
  const configuredHosts = (value: {
    readonly deviceHosts: ReadonlyArray<SshDeviceHostConfig>;
    readonly easDeviceHosts: ReadonlyArray<EasDeviceHostConfig>;
    readonly simlockDeviceHosts: ReadonlyArray<SimlockDeviceHostConfig>;
    readonly simlockDeviceHostsEnabled: boolean;
  }): ReadonlyArray<DeviceHostConfig> => {
    const hosts: Array<DeviceHostConfig> = [...value.deviceHosts];
    for (const host of [
      ...value.easDeviceHosts,
      ...(value.simlockDeviceHostsEnabled ? value.simlockDeviceHosts : []),
    ]) {
      if (!hosts.some((existing) => existing.id === host.id)) hosts.push(host);
    }
    return hosts;
  };
  yield* reconcile(configuredHosts(yield* settings.getSettings));
  yield* changes.pipe(
    Stream.runForEach((value) =>
      service.syncSettings.pipe(Effect.ignore, Effect.andThen(reconcile(configuredHosts(value)))),
    ),
    Effect.forkIn(scope),
  );
  yield* Effect.addFinalizer(() =>
    Effect.forEach(configured.values(), (value) => Scope.close(value.scope, Exit.void), {
      discard: true,
      concurrency: 4,
    }),
  );
  const easAccount: DeviceService["Service"]["easAccount"] = Effect.fn("DeviceService.easAccount")(
    function* (input) {
      const saved =
        input.hostId === undefined
          ? ""
          : ((yield* settings.getSettings).easDeviceHosts.find((host) => host.id === input.hostId)
              ?.accessToken ?? "");
      const credential = yield* EasDeviceHost.resolveSavedExpoCredential(
        secrets,
        input.accessToken ?? saved,
      );
      const viewer = yield* makeExpoApi(yield* HttpClient.HttpClient, credential).viewer;
      return { signedInAs: viewer.name, credentialSource: credential.source, apps: viewer.apps };
    },
    Effect.provide(easContext),
    // Only bounded text reaches the browser: the credential errors' own
    // guidance, or a category for what Expo answered, never Expo's text.
    Effect.mapError(
      (cause) =>
        new DeviceEasAccountError({
          reason:
            cause._tag === "ExpoApiError"
              ? cause.status === 401 || cause.status === 403
                ? `Expo rejected the credential (HTTP ${cause.status}).`
                : cause.rejected
                  ? "Expo refused the account check."
                  : "Could not complete the Expo account check."
              : cause.message,
        }),
    ),
  );

  const simlockIdentity: DeviceService["Service"]["simlockIdentity"] = Effect.fn(
    "DeviceService.simlockIdentity",
  )(
    function* (input) {
      const environment = yield* HostProcess.Environment;
      const gatewayUrl = (
        input.gatewayUrl || SimlockDeviceHost.machineSimlockToken(environment)?.gatewayUrl
      )?.replace(/\/$/, "");
      if (!gatewayUrl)
        return yield* new DeviceSimlockIdentityError({
          reason: "This machine's agent-device does not point at a Simlock gateway.",
        });
      const savedHost =
        input.hostId === undefined
          ? undefined
          : (yield* settings.getSettings).simlockDeviceHosts.find(
              (host) => host.id === input.hostId,
            );
      const token = input.agentToken
        ? {
            agentToken: yield* requireSettingsSecret(secrets, input.agentToken),
            source: "entered" as const,
          }
        : yield* SimlockDeviceHost.resolveSimlockToken(secrets, gatewayUrl, savedHost, environment);
      if (!token)
        return yield* new DeviceSimlockIdentityError({
          reason: savedHost?.agentToken
            ? "The saved token is for another gateway. Enter one for this gateway."
            : "No agent token for this gateway on this machine.",
        });
      const identity = yield* SimlockDeviceHost.simlockIdentity(gatewayUrl, token.agentToken).pipe(
        Effect.mapError(
          (cause) =>
            new DeviceSimlockIdentityError({
              reason: SimlockDeviceHost.describeGatewayFailure(
                cause,
                gatewayUrl,
                token.source === "env" ? "this machine" : "this environment",
              ),
            }),
        ),
      );
      if (identity.role !== "agent")
        return yield* new DeviceSimlockIdentityError({
          reason: `That is a ${identity.role} token. Create one with --role agent.`,
        });
      return { gatewayUrl, signedInAs: identity.name, tokenSource: token.source };
    },
    Effect.catchTags({
      ServerSettingsError: () =>
        Effect.fail(new DeviceSimlockIdentityError({ reason: "Could not read the saved token." })),
      SettingsSecretUnresolvedError: (error) =>
        Effect.fail(new DeviceSimlockIdentityError({ reason: error.message })),
    }),
    Effect.provide(simlockContext),
  );

  return {
    ...service,
    easAccount,
    simlockIdentity,
  };
});

export const layer = Layer.effect(DeviceService, make).pipe(
  Layer.provide(LocalDeviceHost.layer),
  Layer.provide(SecretResolverLayer.layer),
);

export const stateStream = (service: DeviceService["Service"]): Stream.Stream<DeviceServiceState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so no change is lost.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);
