import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { editedThreadGroup, groupDraft, threadGroupEdits } from "../threadGroupEditor.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { threadGroupEditTargets } from "./threadGroups.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import {
  buildThreadListItems,
  buildThreadListRowItems,
  changeThreadSwipe,
  DEFAULT_THREAD_SWIPES,
  partitionThreadList,
  resolveThreadSwipeButtons,
  threadGroupHeadingsEqual,
  threadTitleActions,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

it("offers the matching pin action in the title menu only for eligible threads", () => {
  const thread = active!;
  expect(threadTitleActions(thread, NOW)?.pin).toBe("pinThread");
  expect(threadTitleActions({ ...thread, pinnedAt: NOW }, NOW)?.pin).toBe("unpinThread");
  expect(threadTitleActions({ ...thread, archivedAt: NOW }, NOW)).toBeNull();
});

it("keeps flat project-folder rows in send order when threads share a hidden group", () => {
  const group = { id: "group-a", name: "Alpha" };
  const at = (minute: number) => `2026-06-01T00:0${minute}:00.000Z`;
  const thread = (id: string, sentAt: string, inGroup: boolean) => ({
    ...active!,
    id: ThreadId.make(id),
    createdAt: at(0),
    latestUserAuthoredMessageAt: sentAt,
    group: inGroup ? group : null,
  });
  const { activeThreads } = partitionThreadList({
    threads: [
      thread("older-grouped", at(1), true),
      thread("latest", at(3), false),
      thread("middle-grouped", at(2), true),
    ],
    now: NOW,
    sortActiveBySend: true,
    isWorking: () => false,
  });
  expect(activeThreads.map((row) => row.id)).toEqual(["latest", "middle-grouped", "older-grouped"]);
});

it("swaps Snooze into full swipe without promoting the second button when snooze is gated", () => {
  const swipes = changeThreadSwipe(DEFAULT_THREAD_SWIPES, "full", "snooze");
  expect(swipes).toEqual({ full: "snooze", secondary: "settle" });
  const defaults = { primary: "settle", secondary: "snooze" } as const;
  expect(resolveThreadSwipeButtons(defaults, swipes, active!, true, true)).toEqual({
    primary: "snooze",
    secondary: "settle",
  });
  const copy = changeThreadSwipe(swipes, "secondary", "copy-thread");
  const gated = { primary: "settle", secondary: null } as const;
  expect(resolveThreadSwipeButtons(gated, copy, active!, true, true)).toEqual({
    primary: null,
    secondary: "copy-thread",
  });
  expect(resolveThreadSwipeButtons(gated, copy, active!, false, true)).toEqual({
    primary: null,
    secondary: null,
  });
  const wake = { primary: "unsnooze", secondary: null } as const;
  expect(resolveThreadSwipeButtons(wake, swipes, active!, true, true)).toEqual(wake);
});

describe("buildThreadListItems", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListItems({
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

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "list-thread" ? row.item.thread.id : row.type))).toEqual(
      [
        pinned!.id,
        active!.id,
        "list-working-shelf",
        working!.id,
        "list-settled-shelf",
        settledOpen!.id,
      ],
    );
  });

  it("lays out collapsible group headings and shares snooze wake labels", () => {
    const groupA = { id: "group-a", name: "Alpha" };
    const icon = { kind: "lucide", name: "bug", color: "red" } as const;
    const groupB = { id: "group-b", name: "Beta" };
    const wakeAt = "2026-06-03T09:00:00.000Z";
    const threads = [
      {
        ...settledOther!,
        id: ThreadId.make("archived"),
        archivedAt: NOW,
        group: { ...groupA, icon: { ...icon, name: "star" } },
      },
      {
        ...settledOther!,
        id: ThreadId.make("hidden"),
        environmentId: EnvironmentId.make("hidden"),
        group: { ...groupA, icon },
      },
      { ...active!, group: groupA, pullRequests: working!.pullRequests },
      {
        ...working!,
        group: groupA,
        pullRequests: [...working!.pullRequests, ...pinned!.pullRequests],
      },
      { ...pinned!, pinnedAt: null, group: null },
      {
        ...settledOther!,
        id: settledOpen!.id,
        snoozedUntil: wakeAt,
        group: groupB,
      },
      {
        ...settledOther!,
        snoozedUntil: wakeAt,
        group: groupB,
      },
    ];
    const selectedKey = `${settledOpen!.environmentId}:${settledOpen!.id}`;
    const layout = buildThreadListItems({
      threads,
      environmentId: active!.environmentId,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
      selectedThreadKey: selectedKey,
      toggledGroupKeys: new Set([groupA.id]),
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      snoozedShelfExpanded: true,
      snoozeLabelNow: NOW,
    });

    const heading = layout.groupHeadings![0]!.heading;

    expect(heading.group.icon).toEqual(icon);
    expect(threadGroupEditTargets(threads, groupA.id).map((thread) => thread.id)).toEqual([
      "hidden",
      active!.id,
      working!.id,
    ]);
    const draft = groupDraft(groupA, threads);
    expect(editedThreadGroup({ ...draft, name: "Renamed" })?.icon).toEqual(icon);
    expect(editedThreadGroup({ ...draft, iconName: undefined })).toEqual(groupA);
    const live = { ...groupA, name: "Remote", icon: { ...icon, name: "star" } };
    const members = [{ ...active!, group: live }];
    expect(threadGroupEdits({ ...draft, name: "Local" }, members)[0]?.group).toEqual({
      ...live,
      name: "Local",
    });
    expect(threadGroupEdits({ ...draft, iconName: undefined }, members)[0]?.group).toEqual({
      id: groupA.id,
      name: live.name,
    });
    expect(threadGroupHeadingsEqual(heading, { ...heading, group: groupA })).toBe(false);
    expect(rows[0]).toMatchObject({ heading: { pullRequestCount: 2 } });
    // Active groupA is toggled collapsed (no selected thread -> 0 rows under its heading).
    // Snoozed groupB starts collapsed, keeping only the selected thread with groupEnd/groupActive.
    expect(
      rows.map((row) =>
        row.type === "list-group"
          ? `group:${row.heading.section}:${row.heading.group.id}:${row.heading.collapsed}:${row.sharedWakeLabelText !== undefined}`
          : row.type === "list-thread"
            ? `${row.item.thread.id}:end=${row.item.groupEnd === true}:active=${row.item.groupActive === true}:wake=${row.snoozeWakeLabelText !== undefined}:div=${row.showTrailingDivider}`
            : row.type,
      ),
    ).toEqual([
      "group:active:group-a:true:false",
      `${pinned!.id}:end=false:active=false:wake=false:div=false`,
      "list-snoozed-shelf",
      "group:snoozed:group-b:true:true",
      `${settledOpen!.id}:end=true:active=true:wake=false:div=false`,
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
    const layout = buildThreadListItems({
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
    const shelf = buildThreadListRowItems({ ...layout, pendingTasks: [] }).find(
      (row) => row.type === "list-working-shelf",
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
  const build = (input: Partial<Parameters<typeof buildThreadListItems>[0]> = {}) =>
    buildThreadListItems({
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
    const rows = buildThreadListRowItems({ ...snoozed, pendingTasks: [] });
    expect(rows.map((row) => row.type)).toEqual(["list-thread"]);
  });

  it("heads a section's groups as its shelf does", () => {
    const group = { id: "group-s", name: "Sleepers" };
    const layout = build({
      view: "snoozed",
      threads: threads.map((entry) => (entry.id === "snoozed" ? { ...entry, group } : entry)),
    });
    expect(layout.items).toEqual([]);
    expect(layout.groupHeadings).toMatchObject([
      { index: 0, heading: { section: "snoozed", collapsed: true, count: 1 } },
    ]);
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
