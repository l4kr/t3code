import type { OrchestrationV2ThreadShell, ServerSettings, ThreadId } from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as Settings from "../serverSettings.ts";
import { storageCleanupActivityAt } from "../storageCleanup.ts";
import * as DeviceService from "./DeviceService.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_SWEEP_INTERVAL = Duration.minutes(1);
const IDLE_SWEEP_INTERVAL = Duration.minutes(3);

/**
 * What a thread still needs from its devices. A thread's device data expires on the
 * schedule that removes its worktree once it settles, so both go together.
 */
export function deviceUse(
  thread: OrchestrationV2ThreadShell | null,
  now: number,
  settings: ServerSettings,
): DeviceService.DeviceUse {
  if (thread === null || thread.deletedAt !== null) return { _tag: "ended", dataExpired: true };
  const activityAt = storageCleanupActivityAt(thread);
  const endedAt = thread.settledAt ?? thread.archivedAt;
  if (endedAt !== null) {
    const days = resolveWorktreeCleanup(settings, thread.projectId).worktreeSettledAfterDays;
    return {
      _tag: "ended",
      dataExpired:
        days !== null &&
        now - Math.max(DateTime.toEpochMillis(endedAt), activityAt) >= days * DAY_MS,
    };
  }
  if (
    thread.activeRunId !== null ||
    thread.pendingRuntimeRequest !== null ||
    (thread.pendingBackgroundTasks?.length ?? 0) > 0
  )
    return { _tag: "active" };
  return { _tag: "idle", since: activityAt };
}

const make = Effect.gen(function* () {
  const devices = yield* DeviceService.DeviceService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* Settings.ServerSettingsService;
  const sweep = Effect.gen(function* () {
    const current = yield* settings.getSettings;
    const now = yield* Clock.currentTimeMillis;
    yield* devices.releaseUnused((threadId: ThreadId) =>
      projections.getThreadShell(threadId).pipe(
        Effect.map((thread) => deviceUse(thread, now, current)),
        // An unreadable thread keeps its devices; the next sweep looks again.
        Effect.orElseSucceed((): DeviceService.DeviceUse => ({ _tag: "active" })),
      ),
    );
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Device release sweep failed", { cause })),
    Effect.withSpan("DeviceLifecycle.sweep"),
  );
  const nextDelay = devices.state.pipe(
    Effect.map((state) =>
      state.sessions.length > 0 ||
      (state.bootingDevices?.length ?? 0) > 0 ||
      state.devices.some((device) => device.booted)
        ? ACTIVE_SWEEP_INTERVAL
        : IDLE_SWEEP_INTERVAL,
    ),
    Effect.orElseSucceed(() => ACTIVE_SWEEP_INTERVAL),
  );
  yield* forkParked(
    Effect.gen(function* () {
      yield* Effect.sleep(ACTIVE_SWEEP_INTERVAL);
      while (true) {
        yield* sweep;
        yield* Effect.sleep(yield* nextDelay);
      }
    }),
  );
});

export const layer = Layer.effectDiscard(make);
