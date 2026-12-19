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
  const included = sources.map((s) => releaseKey(s, "abc"));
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
    releaseSelection(sources, [releaseKey(checkout, "abc"), releaseKey(checkout, "old")]),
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
  expect(text).toContain("Do not change the version, tag, publish a release");
  expect(text).toContain("do not skip review or tests");
  expect(text).not.toContain("Ship these changes to production");
  expect(text).toContain("the repository's configured git identity");
  expect(text).toContain("first fetch its releaseRef");

  launch.mockClear();
  const older = vi.fn().mockResolvedValue({ queue: { ...queue, current: ship } });
  await expect(launchReleaseBatch({ ...merge, change: older })).rejects.toThrow();
  expect(older).toHaveBeenLastCalledWith(checkout, { kind: "release", revision: ship.revision });
  expect(launch).not.toHaveBeenCalled();
});

it("releases what is already on the main branch in its own thread", async () => {
  const launch = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
  await launchRelease({ ...input, title: "Ship", targetRef: "origin/main", tag: "v1.2.3", launch });
  const turn = launch.mock.calls[0]?.[0].input;
  expect(turn.bootstrap.createThread.title).toBe("Ship");
  expect(turn.bootstrap.prepareWorktree.requireWorktree).toBe(true);
  expect(turn.message.text).toContain('"releaseRef":"origin/main","latestRelease":"v1.2.3"');
  expect(turn.message.text).toContain("release.sh");
  expect(turn.message.text).toContain("scripts/ship.json");
  expect(turn.message.text).toContain("scripts/after-release.sh");
  expect(turn.message.text).toContain("Never guess");
});
