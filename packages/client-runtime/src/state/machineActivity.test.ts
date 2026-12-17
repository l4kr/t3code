import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MachineActivityError,
  RunId,
  ThreadId,
  WS_METHODS,
  type MachineActivity,
  type ServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  createMachineActivityEnvironmentAtoms,
  forceStopRunId,
  reservationActions,
  reservationQueue,
  threadActivityKey,
} from "./machineActivity.ts";

const ENV_ID = EnvironmentId.make("activity-env");
const THREAD_ID = ThreadId.make("thread-gantry");

const TARGET = new PrimaryConnectionTarget({
  environmentId: ENV_ID,
  label: "Activity env",
  httpBaseUrl: "https://activity.example.test",
  wsBaseUrl: "wss://activity.example.test",
});

const CONFIG = {
  settings: DEFAULT_SERVER_SETTINGS,
  environment: { serverVersion: "0.0.1", capabilities: {} },
  providers: [] as ServerConfig["providers"],
} as ServerConfig;

const HIGH_SNAPSHOT: MachineActivity = {
  cpuCount: 8,
  memoryTotalBytes: 16 * 1024 ** 3,
  t3: { cpuPercent: 480, memoryBytes: 3 * 1024 ** 3 },
  threads: [
    {
      threadId: THREAD_ID,
      cpuPercent: 480,
      memoryBytes: 3 * 1024 ** 3,
      processCount: 3,
      sources: ["agent"],
      demand: "high",
      dominantResource: "cpu",
      topProcesses: [{ name: "rustc", count: 2, cpuPercent: 450, memoryBytes: 2 * 1024 ** 3 }],
    },
  ],
  processes: [{ name: "rustc", count: 2, cpuPercent: 450, memoryBytes: 2 * 1024 ** 3 }],
  devices: [],
};

const waitForAtom = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  predicate: (value: A) => boolean,
) =>
  Effect.callback<A>((resume) => {
    const current = registry.get(atom);
    if (predicate(current)) {
      resume(Effect.succeed(current));
      return;
    }
    const cancel = registry.subscribe(atom, (value) => {
      if (!predicate(value)) return;
      cancel();
      resume(Effect.succeed(value));
    });
    return Effect.sync(cancel);
  });

describe("machineActivity client atoms", () => {
  it.effect(
    "projects settled thread demand, strips stale data on failure and reconnect, and clears on unmount",
    () =>
      Effect.gen(function* () {
        let shouldFail = false;
        let gate: Deferred.Deferred<void> | null = null;
        const makeSession = (): RpcSession => {
          const client = {
            [WS_METHODS.serverGetMachineActivity]: () =>
              Effect.gen(function* () {
                if (gate !== null) yield* Deferred.await(gate);
                if (shouldFail) {
                  return yield* new MachineActivityError({ reason: "offline" });
                }
                return HIGH_SNAPSHOT;
              }),
          } as unknown as WsRpcProtocolClient;
          return {
            client,
            initialConfig: Effect.succeed(CONFIG),
            subscribeServerConfig: () => Stream.empty,
            ready: Effect.void,
            probe: Effect.void,
            inboundFrames: Effect.succeed(0),
            awaitingReply: Effect.succeed(false),
            closed: Effect.never,
          };
        };
        const session1 = makeSession();
        const session2 = makeSession();
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: TARGET,
          state: yield* SubscriptionRef.make<SupervisorConnectionState>({
            ...AVAILABLE_CONNECTION_STATE,
            phase: "connected",
          }),
          session: yield* SubscriptionRef.make(Option.some(session1)),
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        });
        const environments = EnvironmentRegistry.EnvironmentRegistry.of({
          run: (_environmentId, effect) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          followStream: (_environmentId, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const runtime = Atom.runtime(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
        );
        const atoms = createMachineActivityEnvironmentAtoms(runtime);
        const registry = AtomRegistry.make();
        const snapshotAtom = atoms.snapshot({ environmentId: ENV_ID, input: {} });
        const demandAtom = atoms.threadDemand(threadActivityKey(ENV_ID, THREAD_ID));

        const unmount = registry.mount(snapshotAtom);
        const unmountDemand = registry.mount(demandAtom);

        const settled = yield* waitForAtom(registry, snapshotAtom, AsyncResult.isSuccess);
        expect(AsyncResult.isSuccess(settled)).toBe(true);
        expect(registry.get(demandAtom)).toMatchObject({
          demand: "high",
          dominantResource: "cpu",
          cpuShare: 60,
        });

        shouldFail = true;
        registry.refresh(snapshotAtom);
        const failed = yield* waitForAtom(registry, snapshotAtom, AsyncResult.isFailure);
        expect(Option.isNone(AsyncResult.value(failed))).toBe(true);
        expect(registry.get(demandAtom)).toBeNull();

        shouldFail = false;
        registry.refresh(snapshotAtom);
        yield* waitForAtom(registry, snapshotAtom, AsyncResult.isSuccess);
        expect(registry.get(demandAtom)?.demand).toBe("high");

        gate = yield* Deferred.make<void>();
        yield* SubscriptionRef.set(supervisor.session, Option.some(session2));
        yield* waitForAtom(registry, snapshotAtom, AsyncResult.isInitial);
        expect(registry.get(demandAtom)).toBeNull();

        yield* Deferred.succeed(gate, undefined);
        gate = null;
        yield* waitForAtom(registry, snapshotAtom, AsyncResult.isSuccess);
        expect(registry.get(demandAtom)?.demand).toBe("high");

        unmount();
        yield* waitForAtom(registry, demandAtom, (value) => value === null);
        expect(registry.get(demandAtom)).toBeNull();

        const session3 = makeSession();
        gate = yield* Deferred.make<void>();
        yield* SubscriptionRef.set(supervisor.session, Option.some(session3));
        const remount = registry.mount(snapshotAtom);
        expect(AsyncResult.isInitial(registry.get(snapshotAtom))).toBe(true);
        expect(registry.get(demandAtom)).toBeNull();

        yield* Deferred.succeed(gate, undefined);
        gate = null;
        yield* waitForAtom(registry, snapshotAtom, AsyncResult.isSuccess);
        expect(registry.get(demandAtom)?.demand).toBe("high");

        remount();
        yield* waitForAtom(registry, demandAtom, (value) => value === null);
        const remountSync = registry.mount(snapshotAtom);
        yield* waitForAtom(registry, snapshotAtom, AsyncResult.isSuccess);
        expect(registry.get(demandAtom)?.demand).toBe("high");

        remountSync();
        yield* waitForAtom(registry, demandAtom, (value) => value === null);
        const remountDirect = registry.mount(snapshotAtom);
        expect(AsyncResult.isSuccess(registry.get(snapshotAtom))).toBe(true);
        expect(registry.get(demandAtom)?.demand).toBe("high");

        remountDirect();
        unmountDemand();
        registry.dispose();
      }),
  );

  it("selects activeRunId over a queued latestRun and returns undefined when unknown", () => {
    const active = RunId.make("run-active");
    const queued = RunId.make("run-queued");
    const completed = RunId.make("run-completed");
    expect(
      forceStopRunId({
        runtime: { activeRunId: active },
        latestRun: { runId: queued, status: "queued" },
      }),
    ).toBe(active);
    expect(
      forceStopRunId({
        runtime: { activeRunId: null },
        latestRun: { runId: queued, status: "queued" },
      }),
    ).toBeUndefined();
    expect(
      forceStopRunId({
        runtime: { activeRunId: null },
        latestRun: { runId: completed, status: "completed" },
      }),
    ).toBe(completed);
    expect(forceStopRunId(null)).toBeUndefined();
  });
});

it("keeps reservations hidden on older hosts and extends or releases the exact displayed hold", () => {
  const legacy = { active: [], waiting: [], simulatorLimit: 2 };
  expect(reservationQueue({ queue: legacy })).toBeUndefined();
  expect(reservationQueue({ queueUnavailable: true })).toBe("unknown");
  expect(reservationActions(legacy)).toEqual([]);
  const damaged = reservationQueue({ queueUnavailable: true, unreadableReservation: "issue" });
  expect(
    reservationActions(damaged === "unknown" ? undefined : damaged).map((action) => action.input),
  ).toEqual([{ action: "clearUnreadable", id: "issue" }]);
  const modern = { ...legacy, supportsReservations: true };
  expect(reservationQueue({ queue: modern, queueUnavailable: true })).toBe("unknown");
  expect(reservationQueue({ queue: modern })).toBe(modern);
  expect(reservationActions(modern).map((action) => action.input)).toEqual([
    { action: "reserve", scope: "machine", minutes: 60 },
    { action: "reserve", scope: "simulators", minutes: 60 },
  ]);
  const reservation = {
    id: "lease",
    scope: "machine" as const,
    expiresAt: 1700000000000,
    environmentId: ENV_ID,
  };
  const recovered = reservationQueue({ queueUnavailable: true, knownReservation: reservation });
  expect(recovered).toMatchObject({ reservation });
  expect(
    reservationActions(recovered === "unknown" ? undefined : recovered).map(
      (action) => action.input.action,
    ),
  ).toEqual(["extend", "end"]);
  expect(reservationActions({ ...modern, reservation }).map((action) => action.input)).toEqual([
    { action: "extend", id: "lease", minutes: 60 },
    { action: "end", id: "lease" },
  ]);
});
