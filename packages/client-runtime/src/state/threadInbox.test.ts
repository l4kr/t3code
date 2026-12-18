import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createInboxReturnTracker,
  isThreadAwaitingPullRequest,
  isResultUnread,
  isThreadWorking,
  sortInboxThreadsByReturn,
  sortReadyResults,
} from "./threadInbox.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-1");

function thread(id: string, working: boolean) {
  return {
    id: ThreadId.make(id),
    environmentId,
    createdAt: "2026-06-01T00:00:00.000Z",
    unsettledAt: null,
    latestRun: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: working
      ? {
          status: "running" as const,
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: "Codex",
          lastError: null,
          updatedAt: "2026-06-01T00:00:00.000Z",
        }
      : null,
  };
}

describe("createInboxReturnTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  it("stamps a thread when it stops working, but never on the first observation", () => {
    const tracker = createInboxReturnTracker();
    const first = tracker.observe([thread("a", true), thread("b", false)]);
    expect(first.returnedAt(thread("a", true))).toBeUndefined();
    expect(first.returnedAt(thread("b", false))).toBeUndefined();

    const held = tracker.observe([thread("a", false), thread("b", false)]);
    vi.advanceTimersByTime(2_000);
    const second = tracker.observe([thread("a", false), thread("b", false)]);
    expect(second.returnedAt(thread("a", false))).toBeDefined();
    expect(second.returnedAt(thread("b", false))).toBeUndefined();
    expect(tracker.returnedAt(thread("a", false))).toBe(second.returnedAt(thread("a", false)));
    // An earlier observation keeps its answer, so lists built from it stay valid.
    expect(held.isWorking(thread("a", false))).toBe(true);
    expect(held.returnedAt(thread("a", false))).toBeUndefined();
  });

  it("holds only placement, then expires and notifies without another shell event", () => {
    const tracker = createInboxReturnTracker();
    const notify = vi.fn();
    const unsubscribe = tracker.subscribe(notify);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    expect(isThreadWorking(thread("a", false))).toBe(false);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1_999);
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    expect(tracker.returnedAt(thread("a", false))).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(12_000);
    expect(notify).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("cancels a transient return on resume and grants a fresh grace after the next finish", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", false)]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    tracker.observe([thread("a", true)]);
    expect(tracker.isWorking(thread("a", true))).toBe(true);
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_500);
    tracker.observe([thread("a", true)]);
    vi.advanceTimersByTime(1_000);
    expect(tracker.returnedAt(thread("a", true))).toBeUndefined();
    tracker.observe([thread("a", false)]);
    vi.advanceTimersByTime(1_999);
    expect(tracker.isWorking(thread("a", false))).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.returnedAt(thread("a", false))).toBe(14_500);
  });

  it.each([{ hasPendingApprovals: true }, { pinnedAt: "2026-06-01T00:00:01Z" }])(
    "ends a grace immediately for attention or manual placement: %j",
    (change) => {
      const tracker = createInboxReturnTracker();
      tracker.observe([thread("a", true)]);
      tracker.observe([thread("a", false)]);
      tracker.observe([{ ...thread("a", false), ...change }]);
      expect(tracker.isWorking(thread("a", false))).toBe(false);
      expect(tracker.returnedAt(thread("a", false))).toBe(10_000);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("keeps manual placement until the next return, even above a thread moved to the top", () => {
    const moved = {
      ...thread("moved", false),
      activeOrderKey: "t",
      activeOrderAt: "2026-06-02T00:00:00Z",
    };
    const top = { ...moved, id: ThreadId.make("top"), activeOrderKey: "0n" };
    const middle = thread("middle", false);
    expect(sortInboxThreadsByReturn([moved, middle, top])).toEqual([top, middle, moved]);

    const returned = {
      ...moved,
      latestRun: {
        runId: RunId.make("next"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: "2026-06-02T01:00:00Z",
        startedAt: "2026-06-02T01:00:00Z",
        completedAt: "2026-06-02T01:00:01Z",
      },
    };
    expect(sortInboxThreadsByReturn([middle, top, returned])).toEqual([returned, top, middle]);

    const tracker = createInboxReturnTracker();
    vi.setSystemTime(Date.parse(returned.latestRun.completedAt) + 100);
    tracker.observe([{ ...moved, ...thread("moved", true) }]);
    tracker.observe([returned]);
    vi.advanceTimersByTime(2_000);
    expect(tracker.returnedAt(returned)).toBe(Date.parse(returned.latestRun.completedAt));

    // A move after the return wins, even when its server stamp reads older than the return.
    tracker.observe([{ ...returned, activeOrderAt: "2026-06-02T01:00:00Z" }]);
    expect(tracker.returnedAt(returned)).toBeUndefined();
  });

  it("stamps only stable returns and sorts them in their actual return order", () => {
    const tracker = createInboxReturnTracker();
    const a = { ...thread("a", false), createdAt: "1970-01-01T00:00:00Z" };
    const b = { ...thread("b", false), createdAt: "1970-01-01T00:00:00Z" };
    tracker.observe([thread("a", true), thread("b", true)]);
    tracker.observe([a, thread("b", true)]);
    vi.advanceTimersByTime(500);
    tracker.observe([a, b]);
    vi.advanceTimersByTime(1_500);
    expect(tracker.returnedAt(a)).toBe(12_000);
    expect(tracker.returnedAt(b)).toBeUndefined();
    vi.advanceTimersByTime(500);
    expect(sortInboxThreadsByReturn([a, b], tracker.returnedAt).map((entry) => entry.id)).toEqual([
      "b",
      "a",
    ]);
  });
});

describe("sortInboxThreadsByReturn", () => {
  const at = (hour: number) => `2026-06-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
  const ran = (hour: number) => ({
    runId: RunId.make(`run-${hour}`),
    status: "completed" as const,
    assistantMessageId: null,
    requestedAt: at(hour),
    startedAt: at(hour),
    completedAt: at(hour),
  });
  const group = { id: "group", name: "Group" };

  it("holds a group at the place its origin had when the group formed", () => {
    // A move saved before the origin's last return no longer holds.
    const origin = {
      ...thread("origin", false),
      createdAt: at(9),
      latestRun: ran(11),
      activeOrderKey: "m",
      activeOrderAt: at(10),
      group,
    };
    const other = { ...thread("other", false), createdAt: at(10) };
    const child = { ...thread("child", false), createdAt: at(12), group };
    const order = (threads: (typeof origin | typeof other)[]) =>
      sortInboxThreadsByReturn(threads).map((entry) => entry.id);
    expect(order([origin, other, child])).toEqual(["origin", "child", "other"]);
    // The origin's next run neither lifts it above a newer row nor drops it to its creation.
    const newer = { ...thread("newer", false), createdAt: at(13) };
    expect(order([{ ...origin, latestRun: ran(14) }, other, child, newer])).toEqual([
      "newer",
      "origin",
      "child",
      "other",
    ]);
    const idle = { ...origin, id: ThreadId.make("idle"), latestRun: null, activeOrderKey: null };
    expect(order([idle, other, child])).toEqual(["other", "idle", "child"]);
  });
});

describe("resolveThreadListStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveThreadListStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveThreadListStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });
});

describe("isThreadAwaitingPullRequest", () => {
  const pullRequest = (
    state: "open" | "closed" | "merged",
    extra: { source?: "agent" | "stack-dismissed"; watched?: boolean } = {},
  ) => ({
    host: "github.com",
    repository: "acme/app",
    number: 7,
    url: "https://github.com/acme/app/pull/7",
    source: extra.source ?? ("agent" as const),
    linkedAt: "2026-06-01T00:00:00.000Z",
    snapshot: {
      state,
      title: "Ship it",
      headBranch: "feat/ship",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-06-01T00:00:00.000Z",
    },
    stack: null,
  });
  const watchTask = {
    taskId: "pull-request-watch:github.com/acme/app#7",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const parked = (
    tasks: ReadonlyArray<{ taskId: string; kind: "monitor" | "subagent"; awaited?: true }>,
  ) => ({
    ...thread("a", true),
    runtime: { ...thread("a", true).runtime!, status: "idle" as const },
    pendingBackgroundTasks: tasks,
  });
  const done = { ...thread("a", false), pullRequests: [pullRequest("open")] };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("holds a finished thread with an open pull request, not a working one", () => {
    expect(isThreadAwaitingPullRequest(done)).toBe(true);
    expect(isThreadWorking(done)).toBe(false);
    const running = { ...thread("a", true), pullRequests: [pullRequest("open")] };
    expect(isThreadAwaitingPullRequest(running)).toBe(false);
    expect(isThreadWorking(running)).toBe(true);
  });

  it("holds a thread parked only on its pull request watch, which no longer reads as working", () => {
    const watching = { ...parked([watchTask]), pullRequests: [pullRequest("open")] };
    expect(isThreadAwaitingPullRequest(watching)).toBe(true);
    expect(isThreadWorking(watching)).toBe(false);
    expect(isThreadWorking(watching, { includeAwaitingPullRequest: true })).toBe(true);
    const alsoSubagent = {
      ...parked([watchTask, { taskId: "agent-1", kind: "subagent" }]),
      pullRequests: [pullRequest("open")],
    };
    expect(isThreadAwaitingPullRequest(alsoSubagent)).toBe(false);
    expect(isThreadWorking(alsoSubagent)).toBe(true);
  });

  it.each([
    { pullRequests: [] },
    { pullRequests: [pullRequest("merged")] },
    { pullRequests: [pullRequest("closed")] },
    { pullRequests: [pullRequest("open", { source: "stack-dismissed" })] },
    { hasPendingApprovals: true },
    { hasPendingUserInput: true },
    { pendingSubagentRequest: "approval" as const },
    { pendingGuestMessageCount: 1 },
    { interactionMode: "plan" as const, hasActionableProposedPlan: true },
    { runtime: { ...thread("a", true).runtime!, status: "failed" as const, lastError: "failed" } },
  ])(
    "returns a thread to the inbox when nothing waits on a pull request or it needs you: %j",
    (change) => {
      expect(isThreadAwaitingPullRequest({ ...done, ...change })).toBe(false);
    },
  );

  it("keeps a finished thread in the inbox until its reply is read", () => {
    const latestRun = {
      runId: RunId.make("finished"),
      status: "completed" as const,
      requestedAt: "2026-06-01T00:00:00.000Z",
      startedAt: "2026-06-01T00:00:00.000Z",
      completedAt: "2026-06-01T00:05:00.000Z",
      assistantMessageId: null,
    };
    const unread = { ...done, latestRun, lastVisitedAt: "2026-06-01T00:01:00.000Z" };
    const read = { ...unread, lastVisitedAt: "2026-06-01T00:06:00.000Z" };
    expect(isThreadAwaitingPullRequest(unread)).toBe(false);
    expect(isThreadWorking(unread)).toBe(false);
    expect(isThreadAwaitingPullRequest(read)).toBe(true);
    expect(
      isThreadAwaitingPullRequest({
        ...parked([watchTask]),
        pullRequests: [pullRequest("open")],
        latestRun,
        lastVisitedAt: unread.lastVisitedAt,
      }),
    ).toBe(true);
  });

  it("moves a thread from Working into the pull request shelf after the exit grace, without a return", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([{ ...thread("a", true), pullRequests: [pullRequest("open")] }]);
    tracker.observe([done]);
    expect(tracker.isWorking(done)).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(tracker.isWorking(done)).toBe(false);
    expect(tracker.returnedAt(done)).toBeUndefined();
  });

  it.each(["merged", "closed"] as const)(
    "lists a thread whose pull request was %s while the app was closed above older returns",
    (state) => {
      const at = "2026-06-03T00:00:00.000Z";
      const landed = (id: string, others: ReturnType<typeof pullRequest>[] = []) => {
        const link = pullRequest(state);
        return {
          ...thread(id, false),
          pullRequests: [
            {
              ...link,
              snapshot: {
                ...link.snapshot,
                mergedAt: state === "merged" ? at : null,
                closedAt: at,
              },
            },
            ...others,
          ],
        };
      };
      const newer = { ...thread("newer", false), createdAt: "2026-06-02T00:00:00.000Z" };
      const order = (threads: Parameters<typeof sortInboxThreadsByReturn>[0]) =>
        sortInboxThreadsByReturn(threads).map((entry) => entry.id);
      expect(order([newer, landed("landed")])).toEqual(["landed", "newer"]);
      expect(order([newer, landed("half-landed", [pullRequest("open")])])).toEqual([
        "newer",
        "half-landed",
      ]);
      expect(
        order([
          newer,
          landed("dismissed-open", [pullRequest("open", { source: "stack-dismissed" })]),
        ]),
      ).toEqual(["dismissed-open", "newer"]);
    },
  );

  it("stamps a return when the pull request lands and the thread leaves the shelf", () => {
    const tracker = createInboxReturnTracker();
    tracker.observe([done]);
    vi.setSystemTime(50_000);
    const merged = { ...done, pullRequests: [pullRequest("merged")] };
    tracker.observe([merged]);
    expect(tracker.isWorking(merged)).toBe(false);
    expect(tracker.returnedAt(merged)).toBe(50_000);
  });
});

describe("ready results", () => {
  const run = (id: string, status: "completed" | "failed", completedAt: string) => ({
    runId: RunId.make(id),
    status,
    requestedAt: "2026-06-01T00:00:00.000Z",
    startedAt: "2026-06-01T00:00:00.000Z",
    completedAt,
    assistantMessageId: null,
  });
  const result = (
    id: string,
    status: "completed" | "failed",
    sentAt: string,
    lastVisitedAt: string | null = null,
  ) => ({
    ...thread(id, false),
    latestUserAuthoredMessageAt: sentAt,
    lastVisitedAt,
    latestRun: run(id, status, "2026-06-01T02:00:00.000Z"),
  });

  it("is unread until the thread is visited after the run finished", () => {
    expect(isResultUnread(result("never", "completed", "2026-06-01T00:00:00.000Z"))).toBe(false);
    expect(isResultUnread(result("never-failed", "failed", "2026-06-01T00:00:00.000Z"))).toBe(true);
    expect(
      isResultUnread(
        result("before", "completed", "2026-06-01T00:00:00.000Z", "2026-06-01T01:00:00.000Z"),
      ),
    ).toBe(true);
    expect(
      isResultUnread(
        result("after", "completed", "2026-06-01T00:00:00.000Z", "2026-06-01T02:00:00.000Z"),
      ),
    ).toBe(false);
    expect(isResultUnread({ ...thread("running", true), lastVisitedAt: null })).toBe(false);
  });

  it("lists failures together first, each group newest message first", () => {
    const oldOk = result("old-ok", "completed", "2026-06-01T00:10:00.000Z");
    const newOk = result("new-ok", "completed", "2026-06-01T00:40:00.000Z");
    const oldFail = result("old-fail", "failed", "2026-06-01T00:20:00.000Z");
    const newFail = result("new-fail", "failed", "2026-06-01T00:30:00.000Z");
    expect(sortReadyResults([oldOk, oldFail, newOk, newFail])).toEqual([
      newFail,
      oldFail,
      newOk,
      oldOk,
    ]);
  });
});
