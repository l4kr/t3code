import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createInboxReturnTracker,
  isThreadAwaitingPullRequest,
  isThreadWorking,
  sortInboxThreadsByReturn,
  sortWorkingThreadsBySend,
} from "./threadInbox.ts";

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

  it("moves a thread whose run ended long ago at once, as after a reconnect", () => {
    const tracker = createInboxReturnTracker();
    const finished = {
      ...thread("a", false),
      latestRun: {
        runId: RunId.make("ended-while-away"),
        status: "completed" as const,
        requestedAt: "1970-01-01T00:00:02.000Z",
        startedAt: "1970-01-01T00:00:02.000Z",
        completedAt: "1970-01-01T00:00:09.000Z",
        assistantMessageId: null,
      },
    };
    tracker.observe([thread("a", true)]);
    vi.setSystemTime(200_000);
    tracker.observe([finished]);
    expect(tracker.isWorking(finished)).toBe(false);
    expect(tracker.returnedAt(finished)).toBe(200_000);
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

  it.each([
    { hasPendingApprovals: true },
    { hasPendingUserInput: true },
    { pendingSubagentRequest: "approval" as const },
    { pendingSubagentRequest: "user_input" as const },
    { pendingGuestMessageCount: 1 },
    { interactionMode: "plan" as const, hasActionableProposedPlan: true },
    { runtime: { ...thread("a", true).runtime!, status: "failed" as const, lastError: "failed" } },
    { pinnedAt: "2026-06-01T00:00:01Z" },
    { settledOverride: "settled" as const },
    { snoozedUntil: "2026-06-02T00:00:00Z" },
    { activeOrderKey: "manual-order" },
  ])("ends a grace immediately for attention or manual placement: %j", (change) => {
    const tracker = createInboxReturnTracker();
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    tracker.observe([{ ...thread("a", false), ...change }]);
    expect(tracker.isWorking(thread("a", false))).toBe(false);
    expect(tracker.returnedAt(thread("a", false))).toBe(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["interrupted", "cancelled", "rolled_back"] as const)(
    "holds a %s run, because the server can still settle it",
    (status) => {
      const tracker = createInboxReturnTracker();
      const stopped = {
        ...thread("a", false),
        latestRun: {
          runId: RunId.make("stopped"),
          status,
          requestedAt: null,
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
      };
      tracker.observe([thread("a", true)]);
      tracker.observe([stopped]);
      expect(tracker.isWorking(stopped)).toBe(true);
      tracker.observe([{ ...stopped, settledOverride: "settled" as const }]);
      expect(tracker.isWorking(stopped)).toBe(false);
    },
  );

  it("grants grace after a retained expired snooze", () => {
    const tracker = createInboxReturnTracker();
    const retained = {
      snoozedAt: "1970-01-01T00:00:01.000Z",
      snoozedUntil: "1970-01-01T00:00:05.000Z",
      latestRun: {
        runId: RunId.make("completed-wake"),
        status: "completed" as const,
        requestedAt: "1970-01-01T00:00:02.000Z",
        startedAt: "1970-01-01T00:00:02.000Z",
        completedAt: "1970-01-01T00:00:09.000Z",
        assistantMessageId: null,
      },
    };
    const active = { ...thread("a", true), ...retained };
    const finished = { ...thread("a", false), ...retained };
    tracker.observe([active]);
    tracker.observe([finished]);
    expect(tracker.isWorking(finished)).toBe(true);
    expect(tracker.returnedAt(finished)).toBeUndefined();
    vi.advanceTimersByTime(1_999);
    expect(tracker.isWorking(finished)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tracker.isWorking(finished)).toBe(false);
    expect(tracker.returnedAt(finished)).toBe(12_000);
  });

  it("does not grant grace to a future snooze after background completion", () => {
    const tracker = createInboxReturnTracker();
    const retained = {
      snoozedAt: "1970-01-01T00:00:01.000Z",
      snoozedUntil: "1970-01-01T00:00:30.000Z",
    };
    tracker.observe([{ ...thread("a", true), ...retained }]);
    const finished = { ...thread("a", false), ...retained };
    tracker.observe([finished]);
    expect(tracker.isWorking(finished)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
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

  it("cancels pending timers for removed threads and disabled shelves", () => {
    const tracker = createInboxReturnTracker();
    const notify = vi.fn();
    tracker.subscribe(notify);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    tracker.observe([]);
    expect(vi.getTimerCount()).toBe(0);
    tracker.observe([thread("a", true)]);
    tracker.observe([thread("a", false)]);
    tracker.observe(null);
    vi.advanceTimersByTime(2_000);
    expect(notify).not.toHaveBeenCalled();
    expect(tracker.returnedAt(thread("a", false))).toBeUndefined();
  });
});

describe("sortWorkingThreadsBySend", () => {
  it("orders by the last message the user sent, not by later runs", () => {
    const sentFirst = {
      ...thread("sent-first", true),
      latestUserAuthoredMessageAt: "2026-06-01T01:00:00.000Z",
      latestRun: {
        runId: RunId.make("run:wake"),
        status: "running" as const,
        requestedAt: "2026-06-01T04:00:00.000Z",
        startedAt: "2026-06-01T04:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
    };
    const sentLast = {
      ...thread("sent-last", true),
      latestUserAuthoredMessageAt: "2026-06-01T02:00:00.000Z",
    };
    const launched = { ...thread("launched", true), latestUserAuthoredMessageAt: null };
    expect(
      sortWorkingThreadsBySend([launched, sentFirst, sentLast]).map((thread) => thread.id),
    ).toEqual(["sent-last", "sent-first", "launched"]);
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
