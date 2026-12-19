import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AuthSessionState,
  type ScopedThreadRef,
  type ServerProviderSkill,
  ThreadIssueLink,
  type ThreadPullRequestLink,
  type VcsRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

const decodeIssueLink = Schema.decodeUnknownSync(ThreadIssueLink);
const SCRATCH_ROOT = "/home/user/.t3/scratch";

const state = vi.hoisted(() => ({
  workspaceRoot: "",
  folder: "",
  pullRequests: [] as unknown[],
  issues: [] as unknown[],
  configLoaded: true,
  configAtom: null as unknown,
  hasServerThread: true,
  statusAtom: null as unknown,
  refsAtom: null as unknown,
  releasesIsRepo: false,
}));

// The read of t3.json is a cache: a re-read is the only way to see what is on disk now.
const t3File = vi.hoisted(() => ({
  disk: "",
  cached: "",
  listeners: new Set<() => void>(),
}));

vi.mock(import("~/components/files/projectFilesQueryState"), async (importOriginal) => {
  const actual = await importOriginal();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useProjectFileQuery: ((_environmentId: unknown, _cwd: string, relativePath: string | null) => {
      const contents = useSyncExternalStore(
        (listener) => {
          t3File.listeners.add(listener);
          return () => t3File.listeners.delete(listener);
        },
        () => t3File.cached,
      );
      const refresh = () => {
        t3File.cached = t3File.disk;
        for (const listener of t3File.listeners) listener();
      };
      const data =
        relativePath === "t3.json" && contents !== ""
          ? { relativePath, contents, byteLength: contents.length, truncated: false }
          : null;
      return {
        data,
        error: null,
        isPending: false,
        readError: null,
        isNotFile: false,
        isFile: data !== null,
        refresh,
      };
    }) as never,
  };
});

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const threadShell = (ref: unknown) =>
    ref === null || !state.hasServerThread
      ? null
      : {
          id: "thread",
          environmentId: "environment",
          projectId: "project",
          worktreePath: state.folder,
          branch: null,
          runtime: null,
          pullRequests: state.pullRequests,
          issues: state.issues,
        };
  return {
    ...(await importOriginal()),
    useProject: ((ref: unknown) =>
      ref === null
        ? null
        : {
            id: "project",
            environmentId: "environment",
            title: state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain",
            workspaceRoot: state.workspaceRoot,
            scripts: [],
          }) as never,
    useProjects: (() => []) as never,
    useQuietThreadShell: threadShell as never,
    readThreadShell: threadShell as never,
    useThreadIssueLinks: (() => state.issues) as never,
    useServerConfigs: (() =>
      new Map(
        state.configLoaded
          ? [
              [
                EnvironmentId.make("environment"),
                {
                  scratchWorkspaceRoot: SCRATCH_ROOT,
                  environment: { capabilities: { pullRequests: true } },
                },
              ],
            ]
          : [],
      )) as never,
  };
});
vi.mock(import("~/state/server"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => state.configAtom) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (importOriginal) => {
  const actual = await importOriginal();
  const session = Atom.make(
    AsyncResult.success({
      authenticated: true,
      scopes: [AuthSourceControlWriteScope, AuthFilesystemReadScope],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    } as const satisfies AuthSessionState),
  );
  return {
    ...actual,
    useEnvironmentScope: (_id, scope) =>
      scope === AuthFilesystemReadScope || scope === AuthSourceControlWriteScope,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateAtom: (() => session) as never,
    },
  };
});
// Neither folder is a repository by default, which is what the server reports for both.
vi.mock(import("~/state/vcs"), async (importOriginal) => {
  const actual = await importOriginal();
  const notARepo = Atom.make(
    AsyncResult.success({
      isRepo: false,
      hasPrimaryRemote: false,
      isDefaultRef: false,
      refName: null,
      hasWorkingTreeChanges: false,
      workingTree: { files: [], insertions: 0, deletions: 0 },
      hasUpstream: false,
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 0,
      pr: null,
    }),
  );
  const releases = (isRepo: boolean) =>
    Atom.make(
      AsyncResult.success({
        isRepo,
        branch: isRepo ? "main" : null,
        targetRef: isRepo ? "main" : null,
        latestReleaseTag: isRepo ? "v1.0.0" : null,
        latestReleaseAt: isRepo ? "2026-11-30T00:00:00.000Z" : null,
        unshippedCount: isRepo ? 3 : 0,
        commits: [],
        hasMoreCommits: isRepo,
      }),
    );
  const repoReleases = releases(true);
  const noReleases = releases(false);
  const idle = Atom.make(undefined);
  return {
    ...actual,
    vcsEnvironment: {
      ...actual.vcsEnvironment,
      status: (() => state.statusAtom ?? notARepo) as never,
      listRefs: (() => state.refsAtom) as never,
      projectReleases: (() => (state.releasesIsRepo ? repoReleases : noReleases)) as never,
      refreshLocalStatusForPicker: {
        ...actual.vcsEnvironment.refreshLocalStatusForPicker,
        run: () => Effect.void,
      } as never,
      switchRef: {
        ...actual.vcsEnvironment.switchRef,
        run: (_registry: unknown, target: { input: { refName: string } }) =>
          Effect.succeed({ refName: target.input.refName }),
      } as never,
    },
    vcsProjectReleasesRevalidation: (() => idle) as never,
  };
});

const pinnedRead = vi.hoisted(() => vi.fn());
vi.mock(import("~/state/filesystem"), async (importOriginal) => {
  const actual = await importOriginal();
  const tree = Atom.make(
    AsyncResult.success({
      baseline: "abcdef",
      truncated: false,
      content: "",
      entries: [{ name: "README.md", directory: false }],
    }),
  );
  const file = Atom.make(
    AsyncResult.success({
      baseline: "abcdef",
      truncated: false,
      content: "# Original API\n\n[Guide](docs/Guide%20Index.md) [Other](../outside.md)",
    }),
  );
  return {
    ...actual,
    filesystemEnvironment: {
      ...actual.filesystemEnvironment,
      readThreadRepository: ((params: { input: { path?: string } }) => {
        pinnedRead(params);
        return params.input.path ? file : tree;
      }) as never,
    },
  };
});

import { act, fakeTimers, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { updateClientSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useRightPanelStore } from "../../rightPanelStore";
import { PopoverCreateHandle } from "../ui/popover";
import { ChatCanvasContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout } from "./chatCanvasLayout";
import { PINNED_SKILLS_STORAGE_KEY } from "@t3tools/client-runtime/pinnedSkills";
import { RESET_THREAD_DETAILS_ITEMS } from "./threadDetailsItems";
import { ThreadAttachments } from "./ThreadAttachments";
import { ThreadDetailsPanel } from "./ThreadDetailsPanel";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
};
const container = { width: 1200, height: 800 };
const placement = { x: 908, y: 0, right: 12, width: 280, height: 400 } as const;

function setup(input: {
  workspaceRoot: string;
  folder: string;
  pullRequests?: ThreadPullRequestLink[];
  issues?: ThreadIssueLink[];
  configLoaded?: boolean;
  hasServerThread?: boolean;
  repo?: { currentBranch: string; refs: readonly VcsRef[] };
  workingTree?: { insertions: number; deletions: number };
  draftId?: DraftId;
  releasesIsRepo?: boolean;
}) {
  state.configLoaded = input.configLoaded ?? true;
  state.releasesIsRepo = input.releasesIsRepo ?? false;
  if (state.configAtom === null) {
    state.configAtom = Atom.make<unknown>(undefined);
  }
  appAtomRegistry.set(
    state.configAtom as Atom.Writable<unknown>,
    state.configLoaded
      ? {
          scratchWorkspaceRoot: SCRATCH_ROOT,
          environment: { capabilities: { pullRequests: true } },
          settings: {},
        }
      : undefined,
  );
  state.workspaceRoot = input.workspaceRoot;
  state.folder = input.folder;
  state.pullRequests = input.pullRequests ?? [];
  state.issues = input.issues ?? [];
  state.hasServerThread = input.hasServerThread ?? true;
  state.statusAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: input.repo.currentBranch,
          hasWorkingTreeChanges: input.workingTree !== undefined,
          workingTree: {
            rootPath: input.workspaceRoot,
            files: [],
            insertions: input.workingTree?.insertions ?? 0,
            deletions: input.workingTree?.deletions ?? 0,
          },
          hasUpstream: false,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      )
    : null;
  state.refsAtom = input.repo
    ? Atom.make(
        AsyncResult.success({
          refs: input.repo.refs,
          isRepo: true,
          hasPrimaryRemote: true,
          nextCursor: null,
          totalCount: input.repo.refs.length,
        }),
      )
    : null;
  useRightPanelStore.setState({ threadPanelVisibilityByThreadKey: {} });
  updateClientSettings(RESET_THREAD_DETAILS_ITEMS);
  localStorage.removeItem(PINNED_SKILLS_STORAGE_KEY);
  const anchor = document.createElement("div");
  document.body.append(anchor);
  return {
    anchor: { current: anchor },
    handle: PopoverCreateHandle(),
    [Symbol.dispose]: () => {
      if (input.draftId) useComposerDraftStore.getState().clearDraftThread(input.draftId);
      updateClientSettings(RESET_THREAD_DETAILS_ITEMS);
      localStorage.removeItem(PINNED_SKILLS_STORAGE_KEY);
      anchor.remove();
    },
  };
}

const machines = (["This Mac", "Server"] as const).map((label, index) => ({
  environmentId: EnvironmentId.make(index === 0 ? "environment" : "other"),
  projectId: ProjectId.make("project"),
  label,
  isPrimary: index === 0,
  machine: "server" as const,
}));

function Panel({
  fixture,
  draftId,
  draftEnvMode,
  worktreePath,
  isGitRepo = false,
  offersWorkspaceModes = false,
  forceNewWorktree = false,
  onMachines = false,
  withScripts = false,
  inline = true,
  providerSkills,
  onUseSkill,
}: {
  fixture: ReturnType<typeof setup>;
  draftId?: DraftId;
  /** Renders an unsent draft in this mode instead of a started thread. */
  draftEnvMode?: "local" | "worktree";
  worktreePath?: string | null;
  isGitRepo?: boolean;
  offersWorkspaceModes?: boolean;
  forceNewWorktree?: boolean;
  onMachines?: boolean;
  withScripts?: boolean;
  inline?: boolean;
  providerSkills?: ReadonlyArray<ServerProviderSkill>;
  onUseSkill?: (skill: ServerProviderSkill, background: boolean) => void;
}) {
  const noop = () => {};
  const scriptResult = async () => ({ ok: true }) as never;
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <ChatCanvasContext
        value={{
          container,
          lane: { padding: 48, minChatWidth: 640 },
          layout: resolveChatCanvasLayout({ container, preview: null }),
          previewKey: null,
          shelfDockHeight: 0,
          measureDetailsCard: noop,
          detailsCardTopInset: 0,
          preferredDetailsCard: placement,
          detailsCardPlacement: inline ? placement : null,
        }}
      >
        <ThreadDetailsPanel
          anchor={fixture.anchor}
          handle={fixture.handle}
          environmentId={threadRef.environmentId}
          threadId={threadRef.threadId}
          projectId={ProjectId.make("project")}
          {...(draftId ? { draftId } : {})}
          composerDraftTarget={draftId ?? threadRef}
          worktreePath={
            worktreePath !== undefined
              ? worktreePath
              : draftEnvMode === undefined
                ? state.folder
                : null
          }
          isServerThread={draftEnvMode === undefined}
          activeProjectName={state.workspaceRoot === SCRATCH_ROOT ? "No project" : "plain"}
          activeProjectScripts={withScripts ? [] : undefined}
          preferredScriptId={null}
          keybindings={[]}
          availableEditors={[]}
          showOpenInPicker={false}
          openInShortcutEnabled={false}
          gitCwd={state.folder}
          workspaceMutationId={null}
          isGitRepo={isGitRepo}
          offersWorkspaceModes={offersWorkspaceModes}
          forceNewWorktree={forceNewWorktree}
          envLocked={draftEnvMode === undefined}
          availableEnvironments={onMachines ? machines : []}
          {...(onMachines ? { onEnvironmentChange: noop } : {})}
          onEnvModeChange={noop}
          envMode={draftEnvMode ?? "local"}
          startFromOrigin={false}
          onStartFromOriginChange={noop}
          onComposerFocusRequest={noop}
          onRunProjectScript={noop}
          onAddProjectScript={scriptResult}
          onUpdateProjectScript={scriptResult}
          onDeleteProjectScript={scriptResult}
          usage={{} as never}
          {...(providerSkills ? { providerSkills } : {})}
          {...(onUseSkill ? { onUseSkill } : {})}
          taskList={null}
        />
      </ChatCanvasContext>
    </RegistryContext.Provider>
  );
}

it("updates the draft base branch instead of checking out a previous worktree when forceNewWorktree is set", async () => {
  const worktreePath = "/work/repo/.t3/worktrees/prev";
  const draftId = DraftId.make("multi-model-draft");
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: worktreePath,
    hasServerThread: false,
    repo: {
      currentBranch: "t3/previous",
      refs: [
        { name: "t3/previous", current: true, isDefault: false, worktreePath },
        { name: "feature", current: false, isDefault: false, worktreePath: null },
        { name: "main", current: false, isDefault: true, worktreePath: "/work/repo" },
      ],
    },
    draftId,
  });
  const store = useComposerDraftStore.getState();
  store.setProjectDraftThreadId(
    scopeProjectRef(threadRef.environmentId, ProjectId.make("project")),
    draftId,
  );
  store.setDraftThreadContext(draftId, {
    branch: "t3/previous",
    worktreePath,
    envMode: "worktree",
  });

  await using _screen = await render(
    <Panel
      fixture={fixture}
      draftId={draftId}
      draftEnvMode="worktree"
      worktreePath={worktreePath}
      isGitRepo
      offersWorkspaceModes
      forceNewWorktree
    />,
  );

  const branchTrigger = page.getByRole("combobox", { name: /^Branch:/ });
  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From t3/previous");
  await branchTrigger.click();
  await page.getByRole("option", { name: "feature", exact: true }).click();

  await expect.element(branchTrigger).toHaveAccessibleName("Branch: From feature");
  expect(useComposerDraftStore.getState().getDraftSession(draftId)).toMatchObject({
    branch: "feature",
    worktreePath: null,
    envMode: "worktree",
  });
});

it("shows the merges waiting to ship in a Git project", async () => {
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    releasesIsRepo: true,
  });
  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);
  const merges = page.getByRole("region", { name: "Unshipped merges" });
  await expect.element(merges.getByRole("button", { name: "3 merges since v1.0.0" })).toBeVisible();
});

it("shows no merges in a No project thread", async () => {
  using fixture = setup({
    workspaceRoot: SCRATCH_ROOT,
    folder: `${SCRATCH_ROOT}/thread`,
    releasesIsRepo: true,
  });
  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Unshipped merges" }))
    .not.toBeInTheDocument();
});

it("shows no merges in a folder that is not a Git repository", async () => {
  using fixture = setup({ workspaceRoot: "/work/plain", folder: "/work/plain" });
  await using _screen = await render(<Panel fixture={fixture} />);
  await expect.element(page.getByRole("region", { name: "Workspace" })).toBeVisible();
  await expect
    .element(page.getByRole("region", { name: "Unshipped merges" }))
    .not.toBeInTheDocument();
});

it("reorders the Skills block and individual pinned skills without running them on drop", async () => {
  const skills: ReadonlyArray<ServerProviderSkill> = [
    { name: "ship", path: "/skills/ship/SKILL.md", enabled: true },
    { name: "merge", path: "/skills/merge/SKILL.md", enabled: true },
  ];
  const onUseSkill = vi.fn();
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    releasesIsRepo: true,
  });
  localStorage.setItem(
    PINNED_SKILLS_STORAGE_KEY,
    JSON.stringify([{ name: "ship" }, { name: "merge" }]),
  );
  await using _screen = await render(
    <Panel fixture={fixture} isGitRepo providerSkills={skills} onUseSkill={onUseSkill} />,
  );

  const moveSkills = page.getByRole("button", { name: "Move Skills" });
  await expect.element(moveSkills).toBeInTheDocument();
  const blockIds = () =>
    [...document.querySelectorAll<HTMLElement>("[data-thread-details-block-id]")]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.dataset.threadDetailsBlockId);
  expect(blockIds().at(-1)).toBe("skills");

  (moveSkills.element() as HTMLButtonElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(moveSkills).toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{ArrowUp}");
  await expect
    .element(page.getByText("Skills is over Branch and pull request."))
    .toBeInTheDocument();
  await userEvent.keyboard(" ");
  await expect.poll(() => blockIds().at(-1)).not.toBe("skills");

  const shipButton = page.getByRole("button", { name: "Ship", exact: true });
  const mergeButton = page.getByRole("button", { name: "Merge", exact: true });
  await expect.element(shipButton).toBeVisible();
  await expect.element(mergeButton).toBeVisible();

  const shipElement = shipButton.element();
  const mergeElement = mergeButton.element();
  const shipRect = shipElement.getBoundingClientRect();
  const mergeRect = mergeElement.getBoundingClientRect();
  const x = mergeRect.left + mergeRect.width / 2;
  const startY = mergeRect.top + mergeRect.height / 2;
  const targetY = shipRect.top + shipRect.height / 2;
  const mouseInit = {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: 1,
  };
  await act(() => {
    mergeElement.dispatchEvent(
      new MouseEvent("mousedown", {
        ...mouseInit,
        button: 1,
        buttons: 4,
        clientX: x,
        clientY: startY,
      }),
    );
    document.dispatchEvent(
      new MouseEvent("mousemove", {
        ...mouseInit,
        button: 1,
        buttons: 4,
        clientX: x,
        clientY: targetY,
      }),
    );
  });
  expect(mergeElement.parentElement?.hasAttribute("data-dragging")).toBe(false);
  document.dispatchEvent(
    new MouseEvent("mouseup", {
      ...mouseInit,
      button: 1,
      buttons: 0,
      clientX: x,
      clientY: targetY,
    }),
  );

  mergeElement.dispatchEvent(
    new MouseEvent("mousedown", { ...mouseInit, clientX: x, clientY: startY }),
  );
  document.dispatchEvent(
    new MouseEvent("mousemove", { ...mouseInit, clientX: x, clientY: startY - 8 }),
  );
  await expect.poll(() => mergeElement.parentElement?.hasAttribute("data-dragging")).toBe(true);
  document.dispatchEvent(
    new MouseEvent("mousemove", { ...mouseInit, clientX: x, clientY: targetY }),
  );
  await expect
    .poll(() => shipElement.parentElement?.style.transform ?? "")
    .toMatch(/translate3d\(0px, [1-9]/);
  {
    using _timers = fakeTimers();
    await act(() => {
      document.dispatchEvent(
        new MouseEvent("mouseup", { ...mouseInit, buttons: 0, clientX: x, clientY: targetY }),
      );
      mergeElement.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    vi.advanceTimersByTime(60);
  }

  await expect
    .poll(() => JSON.parse(localStorage.getItem(PINNED_SKILLS_STORAGE_KEY) ?? "[]"))
    .toEqual([{ name: "merge" }, { name: "ship" }]);
  expect(onUseSkill).not.toHaveBeenCalled();

  await shipButton.click();
  expect(onUseSkill).toHaveBeenCalledExactlyOnceWith(skills[0], false);
});

it("keeps the popover open and skips running the skill when Escape cancels a pinned skill drag", async () => {
  const skills: ReadonlyArray<ServerProviderSkill> = [
    { name: "ship", path: "/skills/ship/SKILL.md", enabled: true },
    { name: "merge", path: "/skills/merge/SKILL.md", enabled: true },
  ];
  const onUseSkill = vi.fn();
  using fixture = setup({ workspaceRoot: "/work/repo", folder: "/work/repo" });
  fixture.anchor.current.style.cssText =
    "position:fixed;right:12px;top:12px;width:400px;height:24px";
  localStorage.setItem(
    PINNED_SKILLS_STORAGE_KEY,
    JSON.stringify([{ name: "ship" }, { name: "merge" }]),
  );
  await using _screen = await render(
    <Panel fixture={fixture} inline={false} providerSkills={skills} onUseSkill={onUseSkill} />,
  );
  await act(() => useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", true));

  const mergeButton = page.getByRole("button", { name: "Merge", exact: true });
  await expect.element(mergeButton).toBeVisible();
  const mergeElement = mergeButton.element();
  const rect = mergeElement.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const mouseInit = {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons: 1,
  };
  mergeElement.dispatchEvent(new MouseEvent("mousedown", { ...mouseInit, clientX: x, clientY: y }));
  document.dispatchEvent(new MouseEvent("mousemove", { ...mouseInit, clientX: x, clientY: y - 8 }));
  await expect.poll(() => mergeElement.parentElement?.hasAttribute("data-dragging")).toBe(true);

  {
    using _timers = fakeTimers();
    await act(() => {
      mergeElement.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      mergeElement.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          repeat: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    vi.advanceTimersByTime(60);
    document.dispatchEvent(
      new MouseEvent("mouseup", { ...mouseInit, buttons: 0, clientX: x, clientY: y }),
    );
    mergeElement.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  await expect.poll(() => mergeElement.parentElement?.hasAttribute("data-dragging")).toBe(false);
  await expect.element(mergeButton).toBeVisible();
  expect(onUseSkill).not.toHaveBeenCalled();

  await mergeButton.click();
  expect(onUseSkill).toHaveBeenCalledExactlyOnceWith(skills[1], false);
});

it("names the Changes row's line counts in words for screen readers", async () => {
  using fixture = setup({
    workspaceRoot: "/work/repo",
    folder: "/work/repo",
    repo: {
      currentBranch: "feature",
      refs: [{ name: "feature", current: true, isDefault: false, worktreePath: "/work/repo" }],
    },
    workingTree: { insertions: 84, deletions: 2 },
  });

  await using _screen = await render(<Panel fixture={fixture} isGitRepo />);

  const changes = page.getByRole("button", { name: /^Changes/ });
  await expect.element(changes).toHaveAccessibleName(/84 additions, 2 deletions/);
});

it("lists a linked issue when the project root is not a repository", async () => {
  using fixture = setup({
    workspaceRoot: "/work/plain",
    folder: "/work/plain",
    issues: [
      decodeIssueLink({
        tracker: "jira",
        host: "example.atlassian.net",
        scope: "PROJ",
        key: "PROJ-7",
        projectId: "project",
        url: "https://example.atlassian.net/browse/PROJ-7",
        source: "agent",
        linkedAt: "2026-12-10T00:00:00.000Z",
        displayKey: "PROJ-7",
        title: "Linked from a plain folder",
      }),
    ],
  });

  await using _screen = await render(<Panel fixture={fixture} />);

  await expect
    .element(page.getByRole("link", { name: "Issue PROJ-7: Linked from a plain folder" }))
    .toBeInTheDocument();
});

it("browses an attached baseline by thread and revision without opening the working copy", async () => {
  using _fixture = setup({ workspaceRoot: "/repo", folder: "/work" });
  pinnedRead.mockClear();
  const props = {
    threadRef,
    projectId: ProjectId.make("project"),
    worktreePath: "/work",
    showActions: false,
    runScript: () => {},
    refresh: () => {},
    attachments: [
      {
        attachmentId: "pin",
        projectId: ProjectId.make("api"),
        name: "API",
        repositoryPath: "/api",
        threadWorktreePath: "/work",
        worktreePath: null,
        branch: null,
        reason: "Read spec",
        baseline: "abcdef",
        attachedBy: "user" as const,
      },
    ],
  };
  await using screen = await render(<ThreadAttachments {...props} canBrowseRevisions={false} />);
  await userEvent.click(screen.getByText("API"));
  expect(screen.getByText("Files").query()).toBeNull();
  await screen.rerender(<ThreadAttachments {...props} canBrowseRevisions />);
  await userEvent.click(screen.getByText("Files"));
  await userEvent.click(page.getByText("README.md"));
  await expect.element(page.getByRole("heading", { name: "Original API" })).toBeVisible();
  expect(pinnedRead).toHaveBeenLastCalledWith({
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, attachmentId: "pin", path: "README.md" },
  });
  await userEvent.click(page.getByRole("link", { name: "Guide" }));
  await expect.poll(() => pinnedRead.mock.lastCall?.[0]?.input.path).toBe("docs/Guide Index.md");
  expect(pinnedRead.mock.lastCall?.[0].input.attachmentId).toBe("pin");
  await userEvent.click(page.getByRole("button", { name: "Parent folder" }));
  await userEvent.click(page.getByRole("button", { name: "Parent folder" }));
  await expect.element(page.getByText("README.md")).toBeVisible();
});
