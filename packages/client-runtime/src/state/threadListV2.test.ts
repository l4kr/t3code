import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import type { EnvironmentThreadShell } from "./models.ts";
// Through the entry apps import, which evaluates threadListV2.ts before threadList.ts.
import { buildThreadListV2Items, buildThreadListV2ListItems } from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

describe("buildThreadListV2Items", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListV2ListItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "v2-thread" ? row.item.thread.id : row.type))).toEqual([
      pinned!.id,
      active!.id,
      "v2-working-shelf",
      working!.id,
      "v2-settled-shelf",
      settledOpen!.id,
    ]);
  });

  it("tells waiting threads apart from working ones in the Working shelf", () => {
    const waiting = {
      ...working!,
      id: ThreadId.make("waiting"),
      runtime: { ...working!.runtime!, status: "running" as const },
      blockedOnThreadWait: true,
    };
    const running = { ...working!, runtime: { ...working!.runtime!, status: "running" as const } };
    const finished = { ...working!, id: ThreadId.make("finished"), runtime: null };
    const layout = buildThreadListV2Items({
      threads: [running, waiting, finished],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: () => true,
      workingShelfExpanded: false,
    });

    expect(layout).toMatchObject({
      workingCount: 3,
      workingActiveCount: 1,
      workingWaitingCount: 1,
    });
    const shelf = buildThreadListV2ListItems({ ...layout, pendingTasks: [] }).find(
      (row) => row.type === "v2-working-shelf",
    );
    expect(shelf).toMatchObject({ count: 3, activeCount: 1, waitingCount: 1 });
  });
});

describe("thread list sections", () => {
  const thread = (
    id: string,
    from: EnvironmentThreadShell | undefined,
    input: Partial<EnvironmentThreadShell> = {},
  ): EnvironmentThreadShell => ({
    ...from!,
    id: ThreadId.make(id),
    title: id,
    ...input,
  });
  const idle = thread("idle", active, {
    runtime: null,
    hasPendingUserInput: false,
    pendingUserInputAt: null,
    latestRun: {
      runId: RunId.make("run-idle"),
      status: "completed",
      requestedAt: "2026-06-01T00:00:00.000Z",
      startedAt: "2026-06-01T00:00:00.000Z",
      completedAt: "2026-06-01T01:00:00.000Z",
      assistantMessageId: null,
    },
    lastVisitedAt: "2026-06-01T02:00:00.000Z",
  });
  const awaiting = thread("awaiting", idle, {
    latestRun: {
      runId: RunId.make("run-awaiting"),
      status: "completed",
      requestedAt: "2026-06-01T00:00:00.000Z",
      startedAt: "2026-06-01T00:00:00.000Z",
      completedAt: "2026-06-01T01:00:00.000Z",
      assistantMessageId: null,
    },
    lastVisitedAt: "2026-06-01T02:00:00.000Z",
    pullRequests: [
      {
        host: "github.com",
        repository: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        source: "agent",
        linkedAt: "2026-06-01T00:00:00.000Z",
        snapshot: {
          state: "open",
          title: "Ship it",
          headBranch: "feat/ship",
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-06-01T00:00:00.000Z",
        },
        stack: null,
      },
    ],
  });
  const threads = [
    thread("inbox release notes", idle),
    thread("working", working),
    awaiting,
    thread("snoozed", idle, {
      snoozedUntil: "2026-06-03T09:00:00.000Z",
      snoozedAt: "2026-06-01T23:59:00.000Z",
    }),
    thread("settled release notes", idle, { settledOverride: "settled", settledAt: NOW }),
    thread("settled old", idle, {
      settledOverride: "settled",
      settledAt: "2026-06-01T00:00:00.000Z",
    }),
  ];
  const working_ = new Set(["working", "awaiting"]);
  const build = (input: Partial<Parameters<typeof buildThreadListV2Items>[0]> = {}) =>
    buildThreadListV2Items({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (entry) => working_.has(entry.id),
      settledShelfExpanded: false,
      ...input,
    });
  const ids = (layout: ReturnType<typeof build>) => layout.items.map((item) => item.thread.id);

  it("lists only the chosen section's threads, even while its shelf is folded", () => {
    expect(ids(build({ view: "working" }))).toEqual(["working"]);
    expect(ids(build({ view: "pullRequest" }))).toEqual(["awaiting"]);
    expect(ids(build({ view: "snoozed" }))).toEqual(["snoozed"]);
    expect(ids(build({ view: "settled" }))).toEqual(["settled release notes", "settled old"]);
    expect(ids(build({ view: "inbox" }))).toEqual(["inbox release notes"]);
  });

  it("counts every section apart, with Awaiting PR out of Working, whichever is open", () => {
    const counts = { working: 1, pullRequest: 1, snoozed: 1, settled: 2 };
    expect(build().sectionCounts).toEqual(counts);
    expect(build({ view: "snoozed" }).sectionCounts).toEqual(counts);
    expect(build({ searchQuery: "release notes" }).sectionCounts).toEqual(counts);
  });

  it("shows a section's rows without shelf headers, in the shelf's look", () => {
    const snoozed = build({ view: "snoozed" });
    expect(snoozed.items[0]).toMatchObject({ variant: "slim", snoozed: true, isLast: true });
    expect(snoozed).toMatchObject({
      workingShelfHeaderIndex: null,
      snoozedShelfHeaderIndex: null,
      settledShelfHeaderIndex: null,
    });
    expect(build({ view: "working" }).items[0]).toMatchObject({ variant: "card" });
    const rows = buildThreadListV2ListItems({ ...snoozed, pendingTasks: [] });
    expect(rows.map((row) => row.type)).toEqual(["v2-thread"]);
  });

  it("pages Settled like its shelf", () => {
    const settled = build({ view: "settled", settledLimit: 1 });
    expect(ids(settled)).toEqual(["settled release notes"]);
    expect(settled.hiddenSettledCount).toBe(1);
  });

  it("searches within the open section, and across every section from the inbox", () => {
    expect(ids(build({ view: "settled", searchQuery: "release notes" }))).toEqual([
      "settled release notes",
    ]);
    expect(ids(build({ searchQuery: "release notes" })).toSorted()).toEqual([
      "inbox release notes",
      "settled release notes",
    ]);
  });
});
