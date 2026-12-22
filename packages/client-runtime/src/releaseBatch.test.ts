import {
  ProviderInstanceId,
  EnvironmentId,
  ThreadId,
  ProjectId,
  MessageId,
  type VcsReleaseQueue,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import {
  hasReleaseChanges,
  retryRelease,
  attachedReleaseTarget,
  releaseKey,
  orderedReleaseSources,
  releaseFirst,
  launchReleaseBatch,
  launchRelease,
  featureRevisions,
  releaseSelection,
  releaseRows,
  unreleasedWork,
  initialReleaseDraft,
} from "./releaseBatch.ts";

const host = EnvironmentId.make("home");
const second = EnvironmentId.make("secondary");
const checkout = { environmentId: host, cwd: "/repo", revisions: ["abc"] };
const current = {
  threadId: ThreadId.make("coordinator"),
  mode: "preview",
  base: "main",
  revision: "snapshot",
  target: "test",
  revisions: ["abc"],
  result: null,
} as const;
const queue: VcsReleaseQueue = {
  current,
  history: [],
  staged: [
    {
      revision: "abc",
      threadId: ThreadId.make("fix"),
      head: "abc",
      base: "main",
      count: 1,
      title: "clock",
    },
  ],
};
const input = {
  thread: {
    environmentId: host,
    projectId: ProjectId.make("app"),
    modelSelection: { instanceId: ProviderInstanceId.make("provider"), model: "model" },
    runtimeMode: "approval-required",
  },
  targets: [checkout, { ...checkout, environmentId: second }],
  id: current.threadId,
  messageId: MessageId.make("message"),
  title: "Preview",
  mode: "preview",
  target: "test",
  workspaceRoot: "/repo",
  instructions: () => ({ merge: "", ship: "" }),
} as const;
it("releases a prepared repository if the next host is offline and starts no turn", async () => {
  const launch = vi.fn();
  const change = vi
    .fn()
    .mockResolvedValueOnce({
      queue: { ...queue, current: { ...current, part: { index: 0, total: 2 } } },
    })
    .mockRejectedValueOnce(new Error("offline"));
  await expect(launchReleaseBatch({ ...input, launch, change })).rejects.toThrow("offline");
  expect(change).toHaveBeenLastCalledWith(checkout, {
    kind: "release",
    revision: current.revision,
  });
  expect(launch).not.toHaveBeenCalled();
});
it("routes identical paths to separate hosts in one isolated preview with no production authority", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const change = vi
    .fn()
    .mockResolvedValueOnce({
      queue: { ...queue, current: { ...current, part: { index: 0, total: 2 } } },
    })
    .mockResolvedValueOnce({
      queue: { ...queue, current: { ...current, part: { index: 1, total: 2 } } },
    });
  const projectId = ProjectId.make("attached");
  await launchReleaseBatch({ ...input, launch, change, projectId });
  expect(launch).toHaveBeenCalledTimes(1);
  expect(change.mock.calls.map((call) => call[1].part)).toEqual([
    { index: 0, total: 2 },
    { index: 1, total: 2 },
  ]);
  const turn = launch.mock.calls[0]?.[0].input;
  expect(turn.bootstrap.prepareWorktree.requireWorktree).toBe(true);
  expect(turn.bootstrap.createThread.projectId).toBe(projectId);
  expect(turn.bootstrap.createThread.title).toBe("Preview · clock +1");
  expect(turn.titleSeed).toBeUndefined();
  expect(turn.message.text).toContain("Preview only");
  expect(turn.message.text).toContain("git notes --ref=l4code/releases");
  expect(turn.message.text).toContain('"environmentId":"secondary","local":false');
  expect(turn.message.text).toContain('"environmentId":"home","local":true');
  expect(turn.runtimeMode).toBe("approval-required");
});

it("isolates a cross-repository feature and its prerequisites, leaving unrelated work out", () => {
  const primary = { ...checkout, queue };
  const other = {
    environmentId: host,
    cwd: "/lib",
    queue: {
      ...queue,
      staged: [
        { ...queue.staged[0]!, threadId: ThreadId.make("dependency"), revision: "dep" },
        { ...queue.staged[0]!, revision: "feature", dependencies: ["dep"] },
        { ...queue.staged[0]!, threadId: ThreadId.make("unrelated"), revision: "other" },
      ],
    },
  };
  const selected = featureRevisions([primary, other], host, ThreadId.make("fix"));
  expect(releaseSelection([primary, other], selected).map((item) => item.revisions)).toEqual([
    ["abc"],
    ["dep", "feature"],
  ]);
  expect(featureRevisions([primary, other], second, ThreadId.make("fix"))).toEqual([]);
});

it("checks claimed work again before continuing the original coordinator without a second checkout", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const resume = {
    batch: current,
    thread: { ...input.thread, id: current.threadId },
    messageId: input.messageId,
    launch,
  };
  await expect(
    retryRelease({ ...resume, read: async () => ({ ...queue, current: null }) }),
  ).rejects.toThrow();
  expect(launch).not.toHaveBeenCalled();
  await retryRelease({ ...resume, read: async () => queue });
  expect(launch.mock.calls[0]?.[0].input.threadId).toBe(current.threadId);
  expect(launch.mock.calls[0]?.[0].input.bootstrap).toBeUndefined();
  expect(launch.mock.calls[0]?.[0].input.message.text).toContain(current.revision);
});
it("respects repository ordering even for matching paths on separate hosts", () => {
  const sources = [
    { ...checkout, queue },
    { ...checkout, environmentId: second, queue },
  ];
  expect(
    orderedReleaseSources(sources, releaseFirst(sources[1]!, [])).map((item) => item.environmentId),
  ).toEqual([second, host]);
});

it("never labels two independently tested projects as a preview of the combined release", () => {
  const sources = [host, second].map((environmentId, i) => ({
    ...checkout,
    environmentId,
    queue: {
      ...queue,
      current: null,
      history: [{ ...current, result: "verified", threadId: ThreadId.make("preview-" + i) }],
    },
  }));
  const included = sources.map((s) => releaseKey(s, { revision: "abc" }));
  expect(releaseSelection(sources, included).map((item) => item.preview)).toEqual([
    undefined,
    undefined,
  ]);
  expect(releaseSelection(sources.slice(0, 1), included.slice(0, 1))[0]?.preview).toBe(
    current.revision,
  );
  const together = sources.map((source, index) => ({
    ...source,
    queue: {
      ...source.queue,
      targetHead: "main",
      history: [{ ...current, result: "verified", part: { index, total: 2 } }],
    },
  }));
  expect(releaseSelection(together, included).every((item) => item.preview)).toBe(true);
  expect(releaseSelection([...together].reverse(), included).some((item) => item.preview)).toBe(
    false,
  );
  expect(releaseSelection(together.slice(0, 1), included.slice(0, 1))[0]?.preview).toBeUndefined();
  together[0]!.queue.targetHead = "new-main";
  expect(releaseSelection(together, included).some((item) => item.preview)).toBe(false);
});

it("removes a preview option when an extra selected revision has been replaced", () => {
  const sources = [
    {
      ...checkout,
      queue: { ...queue, current: null, history: [{ ...current, result: "verified" }] },
    },
  ];
  expect(
    releaseSelection(sources, [
      releaseKey(checkout, { revision: "abc" }),
      releaseKey(checkout, { revision: "old" }),
    ]),
  ).toEqual([]);
});

it("releases the claim without launching when a host confirms a different batch", async () => {
  const change = vi
    .fn()
    .mockResolvedValue({ queue: { ...queue, current: { ...current, revisions: ["other"] } } });
  const launch = vi.fn();
  await expect(
    launchReleaseBatch({ ...input, targets: [checkout], launch, change }),
  ).rejects.toThrow();
  expect(change).toHaveBeenLastCalledWith(checkout, {
    kind: "release",
    revision: current.revision,
  });
  expect(launch).not.toHaveBeenCalled();
});

it("offers release actions only on the matching attached checkout, host and project", () => {
  const id = ProjectId.make("lib");
  const repo = {
    name: "Library",
    worktreePath: "/work/lib",
    threadWorktreePath: "/work/app",
    repositoryPath: "/repo/lib",
    projectId: id,
    attachmentId: "pin",
    baseline: "abc",
    branch: "fix",
    reason: "API",
    attachedBy: "agent" as const,
  };
  const project = { id, environmentId: host, workspaceRoot: "/repo/lib", archivedAt: null };
  const target = (attachment: typeof repo | null, env = host) =>
    attachedReleaseTarget({
      environmentId: env,
      worktreePath: "/work/app",
      attachment,
      projects: [project],
    });
  expect(target(repo)).toEqual({
    projectId: id,
    cwd: "/work/lib",
    workspaceRoot: "/repo/lib",
    name: "Library",
  });
  expect(target(repo, second)).toBeNull();
  expect(target({ ...repo, threadWorktreePath: "/other" })).toBeNull();
  expect(target({ ...repo, repositoryPath: "/stale" })).toBeNull();
  expect(target(null)).toBeNull();
  expect(
    attachedReleaseTarget({
      environmentId: host,
      worktreePath: "/work/app",
      attachment: { ...repo, worktreePath: null },
      projects: [project],
    }),
  ).toBeNull();
});

it("offers staging only while a checkout has work to release", () => {
  const branchChanges = { baseRef: "main", insertions: 0, deletions: 0 };
  const clean = { hasWorkingTreeChanges: false, branchChanges };
  expect(hasReleaseChanges(clean)).toBe(false);
  expect(hasReleaseChanges({ ...clean, hasWorkingTreeChanges: true })).toBe(true);
  expect(hasReleaseChanges({ ...clean, branchChanges: { ...branchChanges, deletions: 2 } })).toBe(
    true,
  );
  expect(hasReleaseChanges(null)).toBe(true);
});

it("merges staged work as its own commits without releasing, and stops when the server would ship it", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const ship = { ...current, mode: "ship", target: "" } as const;
  const merge = { ...input, targets: [checkout], mode: "merge", target: "", launch } as const;
  const change = vi
    .fn()
    .mockResolvedValueOnce({ queue: { ...queue, current: { ...ship, mergeOnly: true } } });
  await launchReleaseBatch({ ...merge, change });
  expect(change.mock.calls[0]?.[1]).toMatchObject({ mode: "ship", mergeOnly: true });
  const text = launch.mock.calls[0]?.[0].input.message.text;
  expect(text).toContain("Merge only");
  expect(text).toContain("Do not release or deploy");
  expect(text).toContain("Use the `merge` skill");
  expect(text).not.toContain("`ship` skill");
  expect(text).toContain("git update-ref <receipt>");

  launch.mockClear();
  const older = vi.fn().mockResolvedValue({ queue: { ...queue, current: ship } });
  await expect(launchReleaseBatch({ ...merge, change: older })).rejects.toThrow();
  expect(older).toHaveBeenLastCalledWith(checkout, { kind: "release", revision: ship.revision });
  expect(launch).not.toHaveBeenCalled();
});

it("releases what is already on the main branch in its own thread", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  await launchRelease({
    ...input,
    instructions: { merge: "", ship: "https://git.example/skills/ship" },
    title: "Ship",
    targetRef: "origin/main",
    tag: "v1.2.3",
    launch,
  });
  const turn = launch.mock.calls[0]?.[0].input;
  expect(turn.bootstrap.createThread.title).toBe("Ship");
  expect(turn.bootstrap.prepareWorktree.requireWorktree).toBe(true);
  expect(turn.message.text).toContain('"releaseRef":"origin/main","latestRelease":"v1.2.3"');
  expect(turn.message.text).toContain("https://git.example/skills/ship");
});

const copy = {
  open: "Open",
  stage: "Stage",
  replace: "Replace",
  noChanges: "No changes",
  unstage: "Unstage",
  remove: "Remove",
  attach: "Attach",
  preview: "Preview",
  merge: "Merge",
  ship: "Ship",
  lock: "Lock",
  active: "Active",
  empty: "Empty",
  retry: "Retry",
  first: "First",
  shipPreview: "Ship preview",
  feature: "Feature",
  unconfirmed: "Unconfirmed",
  unavailable: "Unavailable",
  working: "Working",
};
function releasePane(change = vi.fn(), options: Partial<Parameters<typeof releaseRows>[0]> = {}) {
  let draft = initialReleaseDraft();
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const open = vi.fn();
  const rows = (staged: VcsReleaseQueue["staged"], direct?: { inspect: string }) =>
    releaseRows({
      source: { environmentId: host, cwd: "/work", queue: { staged, current: null, history: [] } },
      workspaceRoot: "/repo",
      thread: {
        ...input.thread,
        id: ThreadId.make("fix"),
        title: "clock",
        source: { activeRunId: null },
      } as unknown as Parameters<typeof releaseRows>[0]["thread"],
      canLaunch: true,
      direct,
      coordinator: null,
      projects: [],
      draft,
      update: (patch) => {
        draft = { ...draft, ...patch };
      },
      change,
      launch,
      open,
      read: vi.fn(),
      threadId: () => current.threadId,
      messageId: () => input.messageId,
      instructions: input.instructions,
      readThread: () => null,
      copy,
      ...options,
    });
  return { rows, launch, open, draft: () => draft };
}

it("offers merge and ship for work staged after the pane opened, and respects a cleared change", () => {
  const pane = releasePane();
  expect(pane.rows([]).some((row) => row.title === "Merge")).toBe(false);
  const row = (title: string) => pane.rows(queue.staged).find((item) => item.title === title);
  expect(row("clock")?.selected).toBe(true);
  expect(row("Merge")?.disabled).toBe(false);
  expect(row("Ship")?.disabled).toBe(false);
  row("clock")?.onPress();
  expect(row("clock")?.selected).toBe(false);
  expect(row("Ship")?.disabled).toBe(true);
});

it("stages an owned checkout in one press, showing progress and reporting a failure", async () => {
  const inspection = { head: "h", tree: "t", base: "b", files: ["a.ts", "b.ts"] };
  const empty = { staged: [], current: null, history: [] };
  const change = vi
    .fn()
    .mockResolvedValueOnce({ queue: empty, inspection })
    .mockRejectedValueOnce(new Error("Moved"))
    .mockResolvedValue({ queue: empty, inspection });
  const pane = releasePane(change);
  const stage = () => pane.rows([], { inspect: "Inspect" }).find((row) => row.title === "Stage");
  stage()?.onPress();
  expect(stage()?.pending).toBe(true);
  await vi.waitFor(() => expect(pane.draft().busy).toBe(false));
  expect(pane.draft().error).toBe("Moved");
  stage()?.onPress();
  await vi.waitFor(() => expect(pane.draft().busy).toBe(false));
  expect(change).toHaveBeenLastCalledWith(expect.anything(), {
    kind: "stage",
    ...inspection,
    threadId: ThreadId.make("fix"),
    title: "clock",
    expected: null,
  });
  expect(pane.draft()).toMatchObject({ error: "", inspection: null });
});

const marked = {
  ...queue.staged[0]!,
  revision: "mark",
  mark: "mark",
  worktree: "/work",
} as VcsReleaseQueue["staged"][number];
const captured = { ...marked, revision: "captured" };

it("stages a finished thread in one step and lets it be unstaged to keep working", async () => {
  const change = vi.fn().mockResolvedValue({ queue: { ...queue, current: null } });
  const onStaged = vi.fn();
  const onUnstaged = vi.fn();
  const pane = releasePane(change, { marks: true, onStaged, onUnstaged });
  const row = (staged: VcsReleaseQueue["staged"], title: string) =>
    pane.rows(staged, { inspect: "Inspect" }).find((item) => item.title === title);
  row([], "Stage")?.onPress();
  await vi.waitFor(() => expect(pane.draft().busy).toBe(false));
  expect(change.mock.calls.map((call) => call[1])).toEqual([
    { kind: "mark", threadId: ThreadId.make("fix"), title: "clock" },
  ]);
  expect(onStaged).toHaveBeenCalledOnce();
  expect(row([marked], "Stage")).toBeUndefined();
  row([marked], "Unstage")?.onPress();
  await vi.waitFor(() => expect(pane.draft().busy).toBe(false));
  expect(change).toHaveBeenLastCalledWith(expect.anything(), {
    kind: "unstage",
    revision: "mark",
  });
  expect(onUnstaged).toHaveBeenCalledExactlyOnceWith(host, ThreadId.make("fix"));
});

it("does not merge a staged thread whose agent is working again", async () => {
  const change = vi.fn();
  const running = { source: { activeRunId: "run" } } as unknown as ReturnType<
    Parameters<typeof releaseRows>[0]["readThread"]
  >;
  const pane = releasePane(change, { readThread: () => running });
  pane
    .rows([marked])
    .find((row) => row.title === "Merge")
    ?.onPress();
  await vi.waitFor(() => expect(pane.draft().busy).toBe(false));
  expect(pane.draft().error).toBe("clock · Working");
  expect(change).not.toHaveBeenCalled();
});

it("merges the work captured from a staged worktree and keeps it selected afterwards", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const source = { ...checkout, queue: { ...queue, current: null, staged: [marked] } };
  const included = [releaseKey(source, marked)];
  const targets = releaseSelection([source], included);
  const change = vi.fn().mockResolvedValue({
    queue: {
      ...queue,
      staged: [captured],
      current: { ...current, mode: "ship", target: "", revisions: ["captured"] },
    },
  });
  await launchReleaseBatch({ ...input, targets, mode: "ship", target: "", launch, change });
  expect(change.mock.calls[0]?.[1].revisions).toEqual(["mark"]);
  expect(launch.mock.calls[0]?.[0].input.message.text).toContain('"revision":"captured"');
  const after = { ...source, queue: { ...source.queue, staged: [captured] } };
  const again = releaseSelection([after], included);
  expect(again[0]?.revisions).toEqual(["captured"]);
  await launchReleaseBatch({ ...input, targets: again, mode: "ship", target: "", launch, change });
  expect(change.mock.calls[1]?.[1].revisions).toEqual(["mark"]);
});

it("gives each repository in a batch its own project's instructions", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const change = vi.fn((target: { environmentId: string }) =>
    Promise.resolve({
      queue: {
        ...queue,
        current: {
          ...current,
          mode: "ship",
          target: "",
          part: { index: target.environmentId === host ? 0 : 1, total: 2 },
        },
      },
    }),
  );
  await launchReleaseBatch({
    ...input,
    mode: "ship",
    target: "",
    launch,
    change: change as never,
    instructions: ({ environmentId }) => ({ merge: "", ship: "ship like " + environmentId }),
  });
  const text = launch.mock.calls[0]?.[0].input.message.text;
  expect(text).toMatch(/on environment home:[^]*ship like home[^]*on environment secondary:/);
  expect(text).toContain("ship like secondary");
});

it("offers Ship after a merge in a repository that has no release tags", () => {
  const status = { targetRef: "origin/main", latestReleaseTag: null, unshippedCount: 0 };
  const run = { ...current, mode: "ship", result: "landed" } as const;
  const after = (history: VcsReleaseQueue["history"]) =>
    unreleasedWork({ ...status, releaseQueue: { ...queue, current: null, history } });
  expect(after([])).toBeNull();
  expect(after([{ ...run, mergeOnly: true }])).toEqual({ targetRef: "origin/main", tag: null });
  expect(after([run, { ...run, mergeOnly: true }])).toBeNull();
});

it("hands the agent the user's own merge and ship instructions, whatever they are", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  const change = vi
    .fn()
    .mockResolvedValue({ queue: { ...queue, current: { ...current, mode: "ship", target: "" } } });
  await launchReleaseBatch({
    ...input,
    instructions: () => ({ merge: "https://git.example/skills.git", ship: "Run make release." }),
    targets: [checkout],
    mode: "ship",
    target: "",
    launch,
    change,
  });
  const text = launch.mock.calls[0]?.[0].input.message.text;
  expect(text).toContain("https://git.example/skills.git");
  expect(text).toContain("Run make release.");
  expect(text).not.toMatch(/`(merge|ship)` skill/);
});
