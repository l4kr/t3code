import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { deviceUse } from "./DeviceLifecycle.ts";

const NOW_MS = Date.parse("2026-12-03T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const at = (offsetMs: number) => DateTime.makeUnsafe(NOW_MS + offsetMs);

const shell = (
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Thread",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: ThreadId.make("thread-1"),
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  activeRunId: null,
  latestVisibleMessage: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  lastVisitedAt: null,
  deletedAt: null,
  branch: null,
  linkedPullRequest: null,
  status: "idle",
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  latestRunId: null,
  latestRunRequestedAt: null,
  latestRunStartedAt: null,
  latestRunCompletedAt: at(-20 * 60_000),
  latestUserMessageAt: null,
  createdAt: at(-30 * DAY_MS),
  updatedAt: at(-DAY_MS),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
  ...overrides,
});

const retention = (worktreeSettledAfterDays: number | null) => ({
  ...DEFAULT_SERVER_SETTINGS,
  storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeSettledAfterDays },
});

describe("what a thread still needs from its devices", () => {
  it("keeps devices while a run, a request or a background task is open", () => {
    expect(deviceUse(shell({ activeRunId: RunId.make("run-1") }), NOW_MS, retention(8))).toEqual({
      _tag: "active",
    });
    expect(
      deviceUse(
        shell({ pendingBackgroundTasks: [{ id: "task", kind: "command" } as never] }),
        NOW_MS,
        retention(8),
      )._tag,
    ).toBe("active");
  });

  it("counts idle time from the end of the thread's last run", () => {
    expect(deviceUse(shell(), NOW_MS, retention(8))).toEqual({
      _tag: "idle",
      since: NOW_MS - 20 * 60_000,
    });
  });

  it("ends at settle and expires its data on the settled-worktree schedule", () => {
    const settled = (days: number) =>
      shell({ settledAt: at(-days * DAY_MS), latestRunCompletedAt: at(-days * DAY_MS) });
    expect(deviceUse(settled(1), NOW_MS, retention(8))).toEqual({
      _tag: "ended",
      dataExpired: false,
    });
    expect(deviceUse(settled(8), NOW_MS, retention(8))).toEqual({
      _tag: "ended",
      dataExpired: true,
    });
    expect(deviceUse(settled(400), NOW_MS, retention(null))).toEqual({
      _tag: "ended",
      dataExpired: false,
    });
  });

  it("expires a deleted thread's device data at once", () => {
    expect(deviceUse(null, NOW_MS, retention(null))).toEqual({ _tag: "ended", dataExpired: true });
    expect(deviceUse(shell({ deletedAt: at(-60_000) }), NOW_MS, retention(null))).toEqual({
      _tag: "ended",
      dataExpired: true,
    });
  });
});
