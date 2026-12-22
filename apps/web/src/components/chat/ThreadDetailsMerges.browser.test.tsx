import {
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  ProjectId,
  ThreadId,
  EnvironmentId,
  type ReviewDiffPreviewInput,
  type VcsProjectReleaseStatusResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  releases: null as unknown,
  canFetch: true,
  fetch: vi.fn(),
}));

vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const idle = Atom.make(undefined);
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      projectReleases: (() => state.releases) as never,
      releaseQueue: {
        ...actual.vcsEnvironment.releaseQueue,
        permissionAtom: (() => (state.canFetch ? allowed : denied)) as never,
      },
      fetchProjectReleases: {
        ...actual.vcsEnvironment.fetchProjectReleases,
        permissionAtom: (() => (state.canFetch ? allowed : denied)) as never,
      },
    },
    vcsProjectReleasesRevalidation: (() => idle) as never,
  };
});

vi.mock(import("~/state/server"), async (importOriginal) => ({
  ...(await importOriginal()),
  environmentServerConfigsAtom: Atom.make(new Map()) as never,
}));

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: (() => state.fetch) as never,
}));

import { reviewEnvironment } from "../../state/review";
import { filesystemEnvironment } from "../../state/filesystem";
import { environmentThreadShells } from "../../state/threads";
import { environmentProjects } from "../../state/projects";
import { environmentSummaries } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { environmentServerConfigsAtom } from "../../state/server";
import { WorkspaceContext } from "./WorkspaceContext";
import { ReleaseQueueButton } from "./ReleaseQueue";
import { act, fakeTimers, render } from "../../../test/render";
import { setLocalStorageItem } from "../../hooks/useLocalStorage";
import { toastManager } from "../ui/toast";
import { THREAD_DETAILS_MERGES_EXPANDED_KEY, ThreadDetailsMerges } from "./ThreadDetailsMerges";

const environmentId = EnvironmentId.make("environment");
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

function releases(input: Partial<VcsProjectReleaseStatusResult>, options?: { canFetch?: boolean }) {
  localStorage.clear();
  state.canFetch = options?.canFetch ?? true;
  state.fetch.mockReset();
  state.fetch.mockResolvedValue({ _tag: "Success", value: undefined });
  state.releases = Atom.make(
    AsyncResult.success({
      isRepo: true,
      branch: "main",
      targetRef: "origin/main",
      latestReleaseTag: "v1.2.3",
      latestReleaseAt: hoursAgo(72),
      unshippedCount: 0,
      commits: [],
      hasMoreCommits: false,
      ...input,
    } satisfies VcsProjectReleaseStatusResult),
  );
}

const twoMerges = [
  {
    sha: "a1b2c3d4e5f6",
    shortSha: "a1b2c3d",
    subject: "feat(web): merge tracker",
    committedAt: hoursAgo(2),
  },
  {
    sha: "0f9e8d7c6b5a",
    shortSha: "0f9e8d7",
    subject: "fix(server): watch tags",
    committedAt: hoursAgo(5),
  },
];

it("marks the latest release shipped when nothing waits, with no list to open", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 0, commits: [] });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByText("v1.2.3", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Shipped", { exact: true })).toBeInTheDocument();
  await expect.element(page.getByText("3d", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { expanded: false })).not.toBeInTheDocument();
  await expect.element(page.getByRole("list")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .toBeInTheDocument();
});

it("shows nothing in a repository that was never released", async () => {
  releases({ latestReleaseTag: null, latestReleaseAt: null, unshippedCount: 0, commits: [] });
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByRole("button", { name: /merge/ })).not.toBeInTheDocument();
  expect(screen.container.textContent).toBe("");
});

it("shows how many merges wait to ship apart from the release tag they follow", async () => {
  releases({ unshippedCount: 2, commits: twoMerges, latestReleaseTag: "v0.1.14-l4kr.3" });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v0.1.14-l4kr.3" });
  await expect.element(summary).toBeVisible();
  await expect.element(summary.getByText("2 merges", { exact: true })).toBeVisible();
  await expect.element(summary.getByText("v0.1.14-l4kr.3", { exact: true })).toBeVisible();
});

it("lists what waits to ship and the release it follows", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v1.2.3" });
  await expect.element(page.getByText("feat(web): merge tracker")).not.toBeInTheDocument();
  await summary.click();
  await expect.element(summary).toHaveAttribute("aria-expanded", "true");
  const list = page.getByRole("list", { name: "Unshipped merges" });
  await expect.element(list.getByText("feat(web): merge tracker")).toBeVisible();
  await expect.element(list.getByText("fix(server): watch tags")).toBeVisible();
  await expect.element(list.getByText("v1.2.3")).toBeVisible();
  await summary.click();
  await expect.element(page.getByText("feat(web): merge tracker")).not.toBeInTheDocument();
});

it("names each merge's short SHA when the user hovers it", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await userEvent.hover(page.getByText("feat(web): merge tracker"));
  await expect.element(page.getByText("a1b2c3d")).toBeVisible();
});

it("names each merge's short SHA to keyboard users", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const merge = page.getByRole("button", { name: /feat\(web\): merge tracker/ });
  await userEvent.tab();
  await userEvent.tab();
  await userEvent.tab();
  await expect.element(merge).toHaveFocus();
  await expect.element(page.getByText("a1b2c3d")).toBeVisible();
});

it("opens a merge in place to show its full subject and short SHA without hovering", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const list = page.getByRole("list", { name: "Unshipped merges" });
  const merge = list.getByRole("button", { name: /feat\(web\): merge tracker/ });
  await expect.element(merge).toHaveAttribute("aria-expanded", "false");
  await merge.click();
  await expect.element(merge).toHaveAttribute("aria-expanded", "true");
  await expect.element(list.getByText("a1b2c3d")).toBeVisible();
  await merge.click();
  await expect.element(list.getByText("a1b2c3d")).not.toBeInTheDocument();
});

it("keeps the release and its age in view while the user reaches for fetch", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 0, commits: [] });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
    );
    const fetchButton = page.getByRole("button", { name: "Fetch merges and releases" });
    await userEvent.hover(fetchButton);
    await expect.element(page.getByText("v1.2.3", { exact: true })).toBeVisible();
    await expect.element(page.getByText("3d", { exact: true })).toBeVisible();
  }
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const summary = page.getByRole("button", { name: "2 merges since v1.2.3" });
  await userEvent.hover(summary);
  await expect.element(summary.getByText("v1.2.3", { exact: true })).toBeVisible();
  await userEvent.tab();
  await userEvent.tab();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .toHaveFocus();
  await expect.element(summary.getByText("v1.2.3", { exact: true })).toBeVisible();
});

it("shows how long ago each merge and the release landed", async () => {
  using _timers = fakeTimers();
  vi.setSystemTime(NOW);
  releases({ unshippedCount: 2, commits: twoMerges });
  setLocalStorageItem(THREAD_DETAILS_MERGES_EXPANDED_KEY, true, Schema.Boolean);
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  const rows = Array.from(screen.container.querySelectorAll("li"), (row) => row.textContent);
  expect(rows).toEqual(["feat(web): merge tracker2h", "fix(server): watch tags5h", "v1.2.33d"]);
});

it("keeps the list open where the user left it", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
    );
    await page.getByRole("button", { name: "2 merges since v1.2.3" }).click();
    await expect.element(page.getByText("feat(web): merge tracker")).toBeVisible();
  }
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByText("feat(web): merge tracker")).toBeVisible();
});

it("says how many more merges the list leaves out", async () => {
  releases({ unshippedCount: 42, commits: twoMerges, hasMoreCommits: true });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "42 merges since v1.2.3" }).click();
  await expect.element(page.getByText("+40 more")).toBeVisible();
});

it("fetches from the remote when the user refreshes", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "Fetch merges and releases" }).click();
  expect(state.fetch).toHaveBeenCalledWith({
    environmentId,
    input: { cwd: "/work/repo" },
  });
});

it("shows an error toast and keeps the last count when remote fetch fails", async () => {
  releases({ unshippedCount: 2, commits: twoMerges });
  state.fetch.mockResolvedValue({
    _tag: "Failure",
    cause: Cause.fail(new Error("remote unreachable")),
  });
  using toastSpy = vi.spyOn(toastManager, "add");
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await page.getByRole("button", { name: "Fetch merges and releases" }).click();
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Could not fetch merges and releases",
      description: "remote unreachable",
    }),
  );
  await expect.element(page.getByRole("button", { name: "2 merges since v1.2.3" })).toBeVisible();
});

it("hides remote fetch when the user lacks source control write permission", async () => {
  releases({ unshippedCount: 2, commits: twoMerges }, { canFetch: false });
  await using _screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" />,
  );
  await expect.element(page.getByRole("button", { name: "2 merges since v1.2.3" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Fetch merges and releases" }))
    .not.toBeInTheDocument();
});

it("shows fetch when a repository has no resolved main branch yet, only if authorized", async () => {
  releases({
    isRepo: true,
    branch: null,
    targetRef: null,
    latestReleaseTag: null,
    latestReleaseAt: null,
  });
  {
    await using _screen = await render(
      <ThreadDetailsMerges environmentId={environmentId} cwd="/work/feature-only" />,
    );
    const fetchButton = page.getByRole("button", { name: "Fetch merges and releases" });
    await expect.element(fetchButton).toBeVisible();
    await fetchButton.click();
    expect(state.fetch).toHaveBeenCalledWith({
      environmentId,
      input: { cwd: "/work/feature-only" },
    });
  }
  releases(
    {
      isRepo: true,
      branch: null,
      targetRef: null,
      latestReleaseTag: null,
      latestReleaseAt: null,
    },
    { canFetch: false },
  );
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/feature-only" />,
  );
  expect(screen.container.textContent).toBe("");
});

it("shows nothing outside a Git repository", async () => {
  releases({ isRepo: false, latestReleaseTag: null, latestReleaseAt: null });
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/plain" />,
  );
  await expect.element(page.getByRole("button", { name: /merge/ })).not.toBeInTheDocument();
  expect(screen.container.textContent).toBe("");
});

it("keeps a failed Stage selection and ignores completion after the reviewer leaves", async () => {
  const queue = { staged: [], current: null, history: [] };
  releases({ releaseQueue: queue });
  const threadId = ThreadId.make("reviewed");
  const inspection = {
    files: ["src/fix.ts", "scratch.md"],
    tree: "1".repeat(40),
    base: "2".repeat(40),
    head: "3".repeat(40),
  };
  const staged = vi.fn();
  const reply = Promise.withResolvers<unknown>();
  state.fetch
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Cannot inspect checkout"))))
    .mockResolvedValueOnce(AsyncResult.success({ inspection, queue }))
    .mockResolvedValueOnce(
      AsyncResult.failure(Cause.fail(new Error("Queue changed on another client"))),
    )
    .mockReturnValueOnce(reply.promise);
  await using screen = await render(
    <ReleaseQueueButton
      environmentId={environmentId}
      cwd="/work/repo"
      threadId={threadId}
      onStaged={staged}
    />,
  );
  await screen.getByRole("button", { name: "Stage" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Cannot inspect checkout");
  await dialog.getByRole("button", { name: "Inspect files" }).click();
  const scratch = dialog.getByRole("checkbox", { name: "scratch.md" });
  await scratch.click();
  const stage = dialog.getByRole("button", { name: "Stage for release" });
  await stage.click();
  await expect
    .element(dialog.getByRole("alert"))
    .toHaveTextContent("Queue changed on another client");
  await expect.element(scratch).not.toBeChecked();
  expect(staged).not.toHaveBeenCalled();
  const node = stage.element() as HTMLButtonElement;
  act(() => {
    node.click();
    node.click();
  });
  await expect.element(stage).toBeDisabled();
  expect(state.fetch).toHaveBeenCalledTimes(4);
  expect(state.fetch.mock.calls[3]?.[0].input.action.files).toEqual(["src/fix.ts"]);
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await act(async () => {
    reply.resolve(
      AsyncResult.success({
        inspection: null,
        queue: { ...queue, staged: [{ threadId, revision: inspection.head }] },
      }),
    );
    await reply.promise;
  });
  expect(staged).not.toHaveBeenCalled();
});

it("uses the queue on supporting servers and stages only checked files", async () => {
  const queue = { staged: [], current: null, history: [] };
  releases({ releaseQueue: queue });
  const threadId = ThreadId.make("fix");
  const inspection = {
    files: ["src/fix.ts", "scratch.md"],
    tree: "1".repeat(40),
    base: "2".repeat(40),
    head: "3".repeat(40),
  };
  state.fetch
    .mockResolvedValueOnce({ _tag: "Success", value: { inspection, queue } })
    .mockResolvedValueOnce({ _tag: "Success", value: { inspection: null, queue } });
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" threadId={threadId} />,
  );
  await screen.getByRole("button", { name: "Stage" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Inspect files" }).click();
  await dialog.getByRole("checkbox", { name: "scratch.md" }).click();
  await dialog.getByRole("button", { name: "Stage for release" }).click();
  expect(state.fetch).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      cwd: "/work/repo",
      action: expect.objectContaining({
        kind: "stage",
        threadId,
        files: ["src/fix.ts"],
        tree: inspection.tree,
      }),
    },
  });
});

it("shows release progress in thread details before opening the queue", async () => {
  const revision = "a".repeat(40);
  const threadId = ThreadId.make("fix");
  releases({
    releaseQueue: {
      staged: [{ title: "Changes", revision, base: revision, head: revision, count: 1, threadId }],
      history: [],
      current: {
        mode: "ship",
        threadId,
        target: "",
        revision,
        base: revision,
        revisions: [revision],
        result: null,
      },
    },
  });
  await using screen = await render(
    <ThreadDetailsMerges environmentId={environmentId} cwd="/work/repo" threadId={threadId} />,
  );
  await expect.element(screen.getByText("Ship…")).toBeVisible();
  await expect.element(screen.getByText("1")).toBeVisible();
});

it("opens a project queue without a live task and identifies dependent changes before removal", async () => {
  const base = "1".repeat(40);
  const revision = "2".repeat(40);
  const fix = {
    threadId: ThreadId.make("fix"),
    title: "First fix",
    base,
    head: base,
    revision,
    count: 1,
  };
  releases({
    releaseQueue: {
      current: null,
      history: [],
      staged: [
        fix,
        {
          ...fix,
          threadId: ThreadId.make("next"),
          title: "Next fix",
          revision: "3".repeat(40),
          dependencies: [revision],
        },
      ],
    },
  });
  await using screen = await render(
    <ReleaseQueueButton
      environmentId={environmentId}
      projectId={ProjectId.make("project")}
      cwd="/work/repo"
    />,
  );
  await screen.getByRole("button", { name: "Release queue" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("checkbox", { name: "First fix" })).toBeChecked();
  await expect
    .element(dialog.getByRole("button", { name: "Inspect files" }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("button", { name: "Unstage" }).first()).toBeDisabled();
  await expect.element(dialog.getByText("↳ First fix")).toBeVisible();
});

it("opens the active thread from workspace context and selects only its attached feature and prerequisites", async ({
  onTestFinished,
}) => {
  const threadId = ThreadId.make("clock");
  const project = {
    environmentId,
    id: ProjectId.make("app"),
    title: "Client",
    workspaceRoot: "/repo",
    scripts: [],
    defaultModelSelection: null,
    createdAt: hoursAgo(5),
    updatedAt: hoursAgo(1),
  };
  const api = { ...project, id: ProjectId.make("api"), title: "API", workspaceRoot: "/api" };
  const worktreePath = "/work/client";
  const revision = "1".repeat(40);
  const dependency = "2".repeat(40);
  const fix = { threadId, revision, title: "Clock", base: revision, head: revision, count: 1 };
  const queue = { current: null, history: [], staged: [fix] };
  releases({ releaseQueue: queue });
  const shell = Atom.make({
    id: threadId,
    projectId: project.id,
    worktreePath,
    environmentId,
    title: "Clock",
    source: { activeRunId: null, latestRunId: null },
  });
  const shells = vi
    .spyOn(environmentThreadShells, "threadShellAtom")
    .mockReturnValue(shell as never);
  onTestFinished(() => {
    shells.mockRestore();
  });
  const seed = { skipInitialRun: true };
  const registry = AtomRegistry.make({
    defaultIdleTTL: 60000,
    initialValues: [
      [environmentProjects.projectsAtom, [project, api], seed],
      [environmentSummaries.identitiesAtom, [{ environmentId, label: "Home" }], seed],
      [
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success({
          authenticated: true,
          permissions: [AuthSourceControlWriteScope, AuthFilesystemReadScope],
        }),
        seed,
      ],
      [
        filesystemEnvironment.taskFolder({ environmentId, input: { threadId, worktreePath } }),
        AsyncResult.success({
          attachments: [
            {
              projectId: api.id,
              threadWorktreePath: worktreePath,
              worktreePath: "/work/api",
              name: "API",
              repositoryPath: api.workspaceRoot,
            },
          ],
        }),
        seed,
      ],
    ],
  });
  onTestFinished(() => registry.dispose());
  state.fetch.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      releaseQueue: {
        ...queue,
        staged: [
          { ...fix, threadId: "base", title: "Schema", revision: dependency },
          { ...fix, title: "API endpoint", dependencies: [dependency] },
          { ...fix, threadId: "other", title: "Unrelated", revision: "3".repeat(40) },
        ],
      },
    },
  });
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceContext
        project={project}
        threadId={threadId}
        machine="Home"
        cwd={worktreePath}
        branch="clock"
        status={null}
        context={null}
        ownsCheckout
        working={false}
        settled={false}
        detailsOpen={false}
        onDetails={vi.fn()}
        onDiff={vi.fn()}
        onSettle={vi.fn()}
      />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: /^Staged/ }).click();
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByRole("button", { name: "Inspect files" }))
    .not.toBeInTheDocument();
  expect(state.fetch).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Only this feature" }).click();
  await expect.element(dialog.getByRole("checkbox", { name: "API endpoint" })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: "Schema" })).toBeChecked();
  await expect.element(dialog.getByRole("checkbox", { name: "Unrelated" })).not.toBeChecked();
  expect(state.fetch).toHaveBeenCalledOnce();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect
    .element(dialog.getByRole("checkbox", { name: "API endpoint" }))
    .not.toBeInTheDocument();
  await expect.element(dialog.getByRole("checkbox", { name: "Clock" })).toBeChecked();
});

it("on a server without marks, stages a thread in one click, then reads the stack's changes and ships from it", async ({
  onTestFinished,
}) => {
  const threadId = ThreadId.make("clock");
  const revision = "1".repeat(40);
  const inspection = { files: ["a.ts", "b.ts"], tree: revision, base: revision, head: revision };
  const empty = { staged: [], current: null, history: [] };
  const fix = { threadId, title: "Clock", base: revision, head: revision, revision, count: 2 };
  releases({ releaseQueue: empty });
  state.fetch
    .mockResolvedValueOnce(AsyncResult.success({ inspection, queue: empty }))
    .mockResolvedValueOnce(
      AsyncResult.success({ inspection: null, queue: { ...empty, staged: [fix] } }),
    );
  const onSettle = vi.fn();
  const card = (
    <WorkspaceContext
      project={{
        environmentId,
        id: ProjectId.make("app"),
        title: "Client",
        workspaceRoot: "/repo",
        scripts: [],
        defaultModelSelection: null,
        createdAt: hoursAgo(5),
        updatedAt: hoursAgo(1),
      }}
      threadId={threadId}
      title="Clock"
      machine="Home"
      cwd="/work/client"
      branch="clock"
      status={null}
      context={null}
      ownsCheckout
      working={false}
      settled={false}
      detailsOpen={false}
      onDetails={vi.fn()}
      onDiff={vi.fn()}
      onSettle={onSettle}
    />
  );
  {
    await using screen = await render(card);
    await screen.getByRole("button", { name: "Stage", exact: true }).click();
    await expect.poll(() => onSettle.mock.calls.length).toBe(1);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(state.fetch.mock.calls[1]?.[0].input.action).toMatchObject({
      kind: "stage",
      threadId,
      title: "Clock",
      files: ["a.ts", "b.ts"],
      expected: null,
    });
  }
  releases({
    releaseQueue: { ...empty, staged: [fix] },
    unshippedCount: 2,
    commits: twoMerges,
  });
  const stat = { previousPath: null, additions: 1, deletions: 0, changeType: "new" as const };
  const preview = Atom.family((path: string | undefined) =>
    Atom.make(
      AsyncResult.success({
        sources: [
          {
            kind: "commit",
            files: [
              { ...stat, path: "a.ts" },
              { ...stat, path: "b.ts" },
            ],
            diff: path
              ? `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+export const from = "${path}";\n`
              : "",
          },
        ],
      }),
    ),
  );
  const previews = vi
    .spyOn(reviewEnvironment, "diffPreview")
    .mockImplementation((({ input }: { input: ReviewDiffPreviewInput }) =>
      preview(input.file?.path)) as never);
  onTestFinished(() => previews.mockRestore());
  await using screen = await render(card);
  await expect
    .element(screen.getByRole("button", { name: "Stage again", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^(Ship|Merge)/ }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Staged 1", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Staged" });
  await expect.element(dialog.getByRole("button", { name: /^Ship/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Merge 1", exact: true })).toBeVisible();
  await expect.element(dialog.getByText("feat(web): merge tracker")).toBeVisible();
  const change = dialog.getByRole("button", { name: /^Clock/ });
  await expect.element(change).toHaveAttribute("aria-expanded", "false");
  await expect.element(change.getByText("+2", { exact: true })).toBeVisible();
  await change.click();
  await dialog.getByRole("button", { name: /b\.ts/ }).click();
  await expect.element(dialog.getByText('"b.ts"')).toBeVisible();
  expect(previews.mock.calls.at(-1)?.[0]).toMatchObject({
    environmentId,
    input: { cwd: "/work/client", commitSha: revision, file: { path: "b.ts" } },
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
});

it("marks a finished thread as staged, reads its worktree, and unstages it to keep working", async ({
  onTestFinished,
}) => {
  const threadId = ThreadId.make("clock");
  const revision = "1".repeat(40);
  const empty = { staged: [], current: null, history: [] };
  const fix = {
    threadId,
    title: "Clock",
    base: revision,
    head: revision,
    revision,
    mark: revision,
    worktree: "/work/client",
    count: 1,
  };
  const registry = AtomRegistry.make({
    defaultIdleTTL: 60000,
    initialValues: [
      [
        environmentServerConfigsAtom,
        new Map([[environmentId, { environment: { capabilities: { releaseQueueMarks: true } } }]]),
        { skipInitialRun: true },
      ],
    ] as never,
  });
  onTestFinished(() => registry.dispose());
  const previews = vi.spyOn(reviewEnvironment, "diffPreview").mockReturnValue(
    Atom.make(
      AsyncResult.success({
        sources: [
          {
            kind: "branch-range",
            files: [
              {
                path: "a.ts",
                previousPath: null,
                additions: 3,
                deletions: 0,
                changeType: "new",
              },
            ],
            diff: "",
          },
        ],
      }),
    ) as never,
  );
  onTestFinished(() => previews.mockRestore());
  const onSettle = vi.fn();
  const card = (settled: boolean) => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceContext
        project={{
          environmentId,
          id: ProjectId.make("app"),
          title: "Client",
          workspaceRoot: "/repo",
          scripts: [],
          defaultModelSelection: null,
          createdAt: hoursAgo(5),
          updatedAt: hoursAgo(1),
        }}
        threadId={threadId}
        title="Clock"
        machine="Home"
        cwd="/work/client"
        branch="clock"
        status={null}
        context={null}
        ownsCheckout
        working={false}
        settled={settled}
        detailsOpen={false}
        onDetails={vi.fn()}
        onDiff={vi.fn()}
        onSettle={onSettle}
      />
    </RegistryContext.Provider>
  );
  releases({ releaseQueue: empty });
  state.fetch.mockResolvedValue(
    AsyncResult.success({ inspection: null, queue: { ...empty, staged: [fix] } }),
  );
  {
    await using screen = await render(card(false));
    await screen.getByRole("button", { name: "Stage", exact: true }).click();
    await expect.poll(() => onSettle.mock.calls).toEqual([[{ environmentId, threadId }]]);
    expect(state.fetch.mock.calls.map((call) => call[0].input.action)).toEqual([
      { kind: "mark", threadId, title: "Clock" },
    ]);
  }
  releases({ releaseQueue: { ...empty, staged: [fix] } });
  state.fetch.mockResolvedValue(AsyncResult.success({ inspection: null, queue: empty }));
  await using screen = await render(card(true));
  await screen.getByRole("button", { name: "Staged 1", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Staged" });
  await expect.element(dialog.getByText("+3", { exact: true })).toBeVisible();
  expect(previews.mock.calls.at(-1)?.[0].input).toMatchObject({
    cwd: "/work/client",
    sourceKind: "branch-range",
  });
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Unstage", exact: true }).click();
  await expect
    .poll(() => state.fetch.mock.calls.at(-1)?.[0].input.action)
    .toEqual({ kind: "unstage", revision });
});
