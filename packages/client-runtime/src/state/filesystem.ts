import {
  AuthFilesystemReadScope,
  type FilesystemBrowseEntry,
  WS_METHODS,
  sessionGrantsScope,
  type SessionGrantInput,
  type ScopedThreadRef,
  type ThreadRepositoryAttachment,
  type ThreadWork,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { request } from "../rpc/client.ts";
import { scoreQueryMatch } from "@t3tools/shared/searchRanking";
import { graphemeCutIndex } from "@t3tools/shared/String";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  connectionErrorText,
  type EnvironmentConnectionPhase,
  type EnvironmentConnectionPresentation,
} from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentThreadShell, ThreadStructureVisibleTurnItem } from "./models.ts";
import type { createEnvironmentProjectAtoms } from "./projectEntities.ts";
import type { createEnvironmentSessionAtoms } from "./session.ts";
import type { createVcsEnvironmentAtoms } from "./vcs.ts";
import type { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import type { createEnvironmentThreadShellAtoms } from "./threadShell.ts";
import {
  canNavigateUp,
  collapsePosixRoot,
  getBrowseDirectoryPath,
  getBrowseLeafPathSegment,
  getBrowseParentPath,
  hasTrailingPathSeparator,
  isFilesystemBrowseQuery,
} from "./projects.ts";
import {
  runAtomCommand,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

const BROWSE_IDLE_TTL_MS = 5_000;

function lastTool(items: ReadonlyArray<ThreadStructureVisibleTurnItem>, tool: string) {
  return items.findLast(
    ({ item }) =>
      item.type === "dynamic_tool" && item.toolName?.endsWith(tool) && item.status === "completed",
  )?.item.id;
}

export function hasWorkReports(items: ReadonlyArray<ThreadStructureVisibleTurnItem>) {
  return lastTool(items, "t3_work_progress") !== undefined;
}

export function threadToolChanges(
  details: Pick<ReturnType<typeof createEnvironmentThreadDetailAtoms>, "quietVisibleTurnItemsAtom">,
  shells: Pick<ReturnType<typeof createEnvironmentThreadShellAtoms>, "quietThreadShellAtom">,
  ref: ScopedThreadRef,
  tool: string,
) {
  return Atom.make((get) => {
    const items = get(details.quietVisibleTurnItemsAtom(ref));
    const shell = get(shells.quietThreadShellAtom(ref));
    return JSON.stringify([
      lastTool(items, tool),
      shell?.source.activeRunId,
      shell?.source.latestRunId,
    ]);
  });
}

type WorkSource = Pick<ThreadWork, "threadId" | "projectId" | "attachmentId">;
type WorkRevision = Pick<VcsStatusResult, "headSha" | "hasWorkingTreeChanges">;

export function resolveWorkCheckout(
  work: WorkSource,
  shell: Pick<EnvironmentThreadShell, "id" | "projectId" | "worktreePath"> | null,
  workspaceRoot: string | undefined,
  attachments:
    | ReadonlyArray<
        Pick<
          ThreadRepositoryAttachment,
          | "attachmentId"
          | "projectId"
          | "threadWorktreePath"
          | "worktreePath"
          | "baseline"
          | "available"
        >
      >
    | undefined,
) {
  if (!shell || work.threadId !== shell.id) return null;
  if (!work.attachmentId) {
    const cwd = shell.worktreePath ?? workspaceRoot;
    return shell.projectId === work.projectId && cwd ? { cwd } : null;
  }
  const entry = attachments?.find(
    (item) =>
      item.attachmentId === work.attachmentId &&
      item.projectId === work.projectId &&
      item.threadWorktreePath === shell.worktreePath &&
      item.available !== false,
  );
  if (!entry) return null;
  return entry.worktreePath ? { cwd: entry.worktreePath } : { pinned: entry.baseline };
}

export function createWorkRevisionAtom(input: {
  shells: Pick<ReturnType<typeof createEnvironmentThreadShellAtoms>, "quietThreadShellAtom">;
  projects: Pick<ReturnType<typeof createEnvironmentProjectAtoms>, "projectAtom">;
  sessions: Pick<ReturnType<typeof createEnvironmentSessionAtoms>, "sessionStateAtom">;
  files: Pick<ReturnType<typeof createFilesystemEnvironmentAtoms>, "taskFolder" | "threadWork">;
  vcs: Pick<ReturnType<typeof createVcsEnvironmentAtoms>, "status" | "refreshStatus">;
}) {
  const revalidate = Atom.family(
    ({ environmentId, threadId, cwd }: ScopedThreadRef & { cwd: string }) =>
      Atom.make((get) => {
        const reports = get(input.files.threadWork({ environmentId, input: { threadId } }));
        if (!AsyncResult.isSuccess(reports) || reports.waiting) return;
        void runAtomCommand(
          get.registry,
          input.vcs.refreshStatus,
          {
            environmentId,
            input: { cwd, localOnly: true, omitResult: true },
          },
          { reportFailure: false },
        );
      }),
  );
  const revision = Atom.family((source: WorkSource & ScopedThreadRef) =>
    Atom.make((get): WorkRevision | null => {
      const { environmentId, threadId, projectId } = source;
      const shell = get(input.shells.quietThreadShellAtom({ environmentId, threadId }));
      const project = get(input.projects.projectAtom({ environmentId, projectId }));
      if (!shell || !project || project.isScratch) return null;
      let attachments;
      if (source.attachmentId) {
        const session = get(input.sessions.sessionStateAtom(environmentId));
        if (
          !shell.worktreePath ||
          !AsyncResult.isSuccess(session) ||
          !sessionGrantsScope(session.value, AuthFilesystemReadScope)
        )
          return null;
        const folder = get(
          input.files.taskFolder({
            environmentId,
            input: { threadId, worktreePath: shell.worktreePath },
          }),
        );
        if (!AsyncResult.isSuccess(folder)) return null;
        attachments = folder.value.attachments;
      }
      const checkout = resolveWorkCheckout(source, shell, project.workspaceRoot, attachments);
      if (!checkout) return null;
      if (!checkout.cwd) return { headSha: checkout.pinned, hasWorkingTreeChanges: false };
      get(revalidate({ environmentId, threadId, cwd: checkout.cwd }));
      const status = get(
        input.vcs.status({ environmentId, input: { cwd: checkout.cwd, includeRemote: false } }),
      );
      return AsyncResult.isSuccess(status) && status.value?.isRepo ? status.value : null;
    }),
  );
  const unknown = Atom.make<WorkRevision | null>(null);
  return (ref: ScopedThreadRef, work: WorkSource) =>
    work.threadId !== ref.threadId
      ? unknown
      : revision({
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          projectId: work.projectId,
          attachmentId: work.attachmentId,
        });
}

export function presentThreadWork(
  work: ThreadWork,
  resolve: M = mSource,
  revision: WorkRevision | null = null,
) {
  const statuses = {
    running: msg("Running"),
    blocked: msg("Blocked"),
    failed: msg("Failed"),
    completed: msg("Completed"),
    cancelled: msg("Cancelled"),
  };
  const kinds = {
    simulation: msg("Simulation"),
    physical: msg("Physical device"),
    computation: msg("Computation"),
    check: msg("Check"),
  };
  const attention = work.workers.find(
    (worker) => worker.status === "blocked" || worker.status === "failed",
  );
  return {
    revisionWarning: !revision?.headSha
      ? resolve(msg("Revision unknown"))
      : revision.hasWorkingTreeChanges || revision.headSha !== work.revision
        ? resolve(msg("Outdated"))
        : null,
    progress: work.completed.toLocaleString() + "/" + work.total.toLocaleString(),
    kind: resolve(kinds[work.kind]),
    attention: attention
      ? [attention.host, resolve(statuses[attention.status]), attention.message].join(" · ")
      : null,
    workers: work.workers.map((worker) => ({
      ...worker,
      label: resolve(statuses[worker.status]),
      range: worker.start.toLocaleString() + "–" + (worker.end - 1).toLocaleString(),
      dependencies: worker.dependsOn?.length
        ? resolve(msg`Depends on ${{ names: worker.dependsOn.join(", ") }}`)
        : null,
      time: Option.match(DateTime.make(worker.updatedAt), {
        onNone: () => worker.updatedAt,
        onSome: DateTime.formatLocal({ dateStyle: "medium", timeStyle: "medium" }),
      }),
    })),
  };
}

export function resolveFilesystemReadAccess(
  input: {
    readonly isCatalogReady: boolean;
    readonly connection: Pick<
      EnvironmentConnectionPresentation,
      "phase" | "error" | "i18nError"
    > | null;
    readonly session: SessionGrantInput | null;
    readonly sessionError: string | null;
  },
  resolve: M = mSource,
) {
  if (input.sessionError !== null) {
    return { canReadFiles: false, isPending: false, error: input.sessionError };
  }
  if (input.session === null) {
    // Wait for the catalog before interpreting a missing presentation as offline.
    // Once ready, an offline environment cannot finish its session check.
    const isPending =
      !input.isCatalogReady ||
      input.connection?.phase === "connected" ||
      input.connection?.phase === "connecting" ||
      input.connection?.phase === "reconnecting";
    return {
      canReadFiles: false,
      isPending,
      error: isPending
        ? null
        : ((input.connection === null ? null : connectionErrorText(input.connection, resolve)) ??
          resolve(msg("This environment is not connected."))),
    };
  }
  return {
    canReadFiles: sessionGrantsScope(input.session, AuthFilesystemReadScope),
    isPending: false,
    error: null,
  };
}

export function getFilesystemBrowsePath(query: string, platform = "", enabled = true) {
  const isBrowsing = enabled && isFilesystemBrowseQuery(query, platform);
  // A bare drive has no separator, so it would otherwise filter its own listing by "D:".
  const browseQuery = /^[a-zA-Z]:$/.test(query) ? `${query}\\` : collapsePosixRoot(query, platform);
  const directoryPath = isBrowsing ? getBrowseDirectoryPath(browseQuery) : "";
  const filterQuery =
    isBrowsing && !hasTrailingPathSeparator(browseQuery)
      ? getBrowseLeafPathSegment(browseQuery)
      : "";
  const parentPath = isBrowsing ? getBrowseParentPath(directoryPath) : null;

  return {
    isBrowsing,
    directoryPath,
    filterQuery,
    parentPath,
    canBrowseUp: isBrowsing && canNavigateUp(directoryPath),
  };
}

const BROWSE_BOUNDARY_MARKERS = [" ", "-", "_", "."];

export function filterFilesystemBrowseEntries(
  entries: ReadonlyArray<FilesystemBrowseEntry>,
  query: string,
) {
  // macOS Finder stores names decomposed (NFD), while typed text is composed (NFC).
  const normalizedQuery = query.normalize("NFC");
  const lowerQuery = query.toLowerCase();
  const lowerNormalizedQuery = normalizedQuery.toLowerCase();
  const showHidden = query.startsWith(".");
  const candidates = entries.filter((entry) => showHidden || !entry.name.startsWith("."));
  // A literal object per call: spreading shared options here dominated filtering large folders.
  const score = (value: string, scoreQuery: string) =>
    scoreQueryMatch({
      value,
      query: scoreQuery,
      // Position penalties stay under 1000 for 255-character names, so tiers never overlap.
      exactBase: 0,
      prefixBase: 1000,
      boundaryBase: 2000,
      includesBase: 3000,
      fuzzyBase: 4000,
      boundaryMarkers: BROWSE_BOUNDARY_MARKERS,
    });
  const matches: Array<{ entry: FilesystemBrowseEntry; score: number }> = [];
  if (lowerQuery.length > 0) {
    for (const entry of candidates) {
      const rawScore = score(entry.name.toLowerCase(), lowerQuery);
      const normalizedName = entry.name.normalize("NFC");
      const normalizedScore =
        normalizedName === entry.name && lowerNormalizedQuery === lowerQuery
          ? rawScore
          : score(normalizedName.toLowerCase(), lowerNormalizedQuery);
      const best =
        rawScore === null
          ? normalizedScore
          : normalizedScore === null
            ? rawScore
            : Math.min(rawScore, normalizedScore);
      if (best !== null) matches.push({ entry, score: best });
    }
  }
  const visibleEntries =
    lowerQuery.length === 0
      ? candidates
      : matches.sort((left, right) => left.score - right.score).map((match) => match.entry);
  const normalizedMatches = visibleEntries.filter(
    (entry) => entry.name.normalize("NFC") === normalizedQuery,
  );
  const exactEntry =
    query.length > 0
      ? (visibleEntries.find((entry) => entry.name === query) ??
        (normalizedMatches.length === 1 ? normalizedMatches[0] : null))
      : null;

  return { visibleEntries, exactEntry };
}

/** Shell-style Tab: a single match enters the directory, several extend to their common prefix. */
export function getFilesystemBrowseTabCompletion(
  visibleEntries: ReadonlyArray<FilesystemBrowseEntry>,
  filterQuery: string,
): { readonly name: string; readonly isComplete: boolean } | null {
  const lowerQuery = filterQuery.toLowerCase();
  const lowerNormalizedQuery = filterQuery.normalize("NFC").toLowerCase();
  const prefixEntries = visibleEntries.filter(
    (entry) =>
      entry.name.toLowerCase().startsWith(lowerQuery) ||
      entry.name.normalize("NFC").toLowerCase().startsWith(lowerNormalizedQuery),
  );
  const [first, ...rest] = prefixEntries;
  if (first === undefined) return null;
  if (rest.length === 0) return { name: first.name, isComplete: true };
  const rawName = sharedNamePrefix(prefixEntries, lowerQuery, (entryName) => entryName);
  if (rawName !== null) {
    const lowerNormalizedRawName = rawName.normalize("NFC").toLowerCase();
    if (
      rawName.toLowerCase().startsWith(lowerQuery) ||
      (lowerNormalizedRawName.length > lowerNormalizedQuery.length &&
        lowerNormalizedRawName.startsWith(lowerNormalizedQuery))
    )
      return { name: rawName, isComplete: false };
  }
  // A shared accented prefix spelled decomposed (macOS) and composed has no raw match;
  // compare composed forms, which must still extend the composed query.
  const composedName = sharedNamePrefix(prefixEntries, lowerNormalizedQuery, (entryName) =>
    entryName.normalize("NFC"),
  );
  return composedName?.toLowerCase().startsWith(lowerNormalizedQuery)
    ? { name: composedName, isComplete: false }
    : null;
}

function sharedNamePrefix(
  entries: ReadonlyArray<FilesystemBrowseEntry>,
  lowerQuery: string,
  spell: (name: string) => string,
): string | null {
  const [first, ...rest] = entries;
  if (first === undefined) return null;
  const firstCharacters = Array.from(spell(first.name));
  const allCharacters = [firstCharacters];
  let length = firstCharacters.length;
  for (const entry of rest) {
    const characters = Array.from(spell(entry.name));
    allCharacters.push(characters);
    let common = 0;
    while (
      common < length &&
      firstCharacters[common]?.toLowerCase() === characters[common]?.toLowerCase()
    )
      common += 1;
    length = common;
    if (length === 0) return null;
  }
  let settled = false;
  while (!settled && length > 0) {
    settled = true;
    for (const characters of allCharacters) {
      const cut = graphemeCutIndex(characters, length);
      if (cut < length) {
        length = cut;
        if (length === 0) return null;
        settled = false;
      }
    }
  }
  const name = firstCharacters.slice(0, length).join("");
  const lowerName = name.toLowerCase();
  return lowerName.length > lowerQuery.length &&
    entries.every((entry) => spell(entry.name).toLowerCase().startsWith(lowerName))
    ? name
    : null;
}

export function createBrowseNavigationCoordinator() {
  let generation = 0;

  return {
    invalidate: () => {
      generation += 1;
    },
    run: async (load: () => Promise<void>, commit: () => void) => {
      const navigationGeneration = ++generation;
      await load();
      if (navigationGeneration !== generation) {
        return false;
      }
      commit();
      return true;
    },
  };
}

export function canPreloadBrowsePath(
  connectionPhase: EnvironmentConnectionPhase | null | undefined,
): boolean {
  return connectionPhase === "connected";
}

export function createFilesystemEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  threadChanges?: (ref: ScopedThreadRef, tool: string) => Atom.Atom<unknown>,
) {
  return {
    getMetadata: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:filesystem:get-metadata",
      tag: WS_METHODS.filesystemGetMetadata,
    }),
    workspaceRecovery: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:filesystem:workspace-recovery",
      execute: ({ path }: { readonly path: string; readonly failureKey: string }) =>
        request(WS_METHODS.filesystemGetMetadata, { paths: [path] }),
    }),
    browse: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:filesystem:browse",
      tag: WS_METHODS.filesystemBrowse,
      // A listing mirrors a directory that can change outside the app, so reopening a picker
      // lists it again. The short TTL only keeps the old listing on screen while it refreshes.
      idleTtlMs: BROWSE_IDLE_TTL_MS,
      staleTimeMs: 0,
    }),
    /** Repositories under a folder and in its `.code-workspace` file, read from disk each time. */
    scanFolders: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:scan-folders",
      tag: WS_METHODS.workspaceScanFolders,
      staleTimeMs: 0,
    }),
    /** A project's tracked folders with what is on disk now: a repository, plain files, or gone. */
    listFolders: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:list-folders",
      tag: WS_METHODS.workspaceListFolders,
      staleTimeMs: 0,
    }),
    /** The task folder a thread's `worktreePath` belongs to, with each repository's worktree. */
    taskFolder: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:task-folder",
      tag: WS_METHODS.workspaceTaskFolder,
      refreshTrigger: ({ environmentId, input }) =>
        input.threadId
          ? threadChanges?.({ environmentId, threadId: input.threadId }, "t3_repository_attach")
          : undefined,
      staleTimeMs: 0,
    }),
    threadWork: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:thread-work",
      tag: WS_METHODS.workspaceThreadWork,
      refreshTrigger: ({ environmentId, input }) =>
        threadChanges?.({ environmentId, threadId: input.threadId }, "t3_work_progress"),
      staleTimeMs: 0,
    }),
    readThreadRepository: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:read-thread-repository",
      tag: WS_METHODS.workspaceReadThreadRepository,
      staleTimeMs: 0,
    }),
    changeThreadRepository: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:change-thread-repository",
      tag: WS_METHODS.workspaceChangeThreadRepository,
    }),
    addTaskFolderRepository: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:add-task-folder-repository",
      tag: WS_METHODS.workspaceAddTaskFolderRepository,
    }),
    /** A project's `worktreeLayout` commands as its `t3.json` holds them now, and whether each is approved. */
    layoutCommands: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:workspace:layout-commands",
      tag: WS_METHODS.workspaceLayoutCommands,
      staleTimeMs: 0,
    }),
    /** The same read as a one-off, for a check made as a worktree thread is about to start. */
    readLayoutCommands: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:read-layout-commands",
      tag: WS_METHODS.workspaceLayoutCommands,
    }),
    approveLayoutCommands: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:approve-layout-commands",
      tag: WS_METHODS.workspaceApproveLayoutCommands,
    }),
  };
}
