import * as Schema from "effect/Schema";

import { NonBlankString, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** `git` folders are repositories with their own history; `plain` folders are only files. */
export const WorkspaceFolderState = Schema.Literals(["git", "plain", "missing"]);
export type WorkspaceFolderState = typeof WorkspaceFolderState.Type;

export const WorkspaceFolder = Schema.Struct({
  name: TrimmedNonEmptyString,
  path: NonBlankString,
  state: WorkspaceFolderState,
  /** Found inside the project folder by the server, not added by someone. */
  discovered: Schema.optional(Schema.Boolean),
  /** False for a `git` folder with no commit yet, which a worktree has nothing to check out of. */
  hasCommits: Schema.optional(Schema.Boolean),
});
export type WorkspaceFolder = typeof WorkspaceFolder.Type;

export const WorkspaceListFoldersInput = Schema.Struct({
  projectId: ProjectId,
});
export type WorkspaceListFoldersInput = typeof WorkspaceListFoldersInput.Type;

export const WorkspaceListFoldersResult = Schema.Struct({
  /** The repositories found inside the project folder now, then the folders someone added. */
  folders: Schema.Array(WorkspaceFolder),
});
export type WorkspaceListFoldersResult = typeof WorkspaceListFoldersResult.Type;

export const WorkspaceScanFoldersInput = Schema.Struct({
  workspaceRoot: TrimmedNonEmptyString,
});
export type WorkspaceScanFoldersInput = typeof WorkspaceScanFoldersInput.Type;

export const WorkspaceScannedFolder = Schema.Struct({
  /** Absolute path on the environment. */
  path: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  isGitRepository: Schema.Boolean,
  /** `child` sits one level under the scanned folder; `code-workspace` came from that file. */
  source: Schema.Literals(["child", "code-workspace"]),
});
export type WorkspaceScannedFolder = typeof WorkspaceScannedFolder.Type;

export const WorkspaceScanFoldersResult = Schema.Struct({
  /** Resolved path of the scanned folder. */
  workspaceRoot: TrimmedNonEmptyString,
  isGitRepository: Schema.Boolean,
  /** The `.code-workspace` file the listed folders came from, when one was read. */
  codeWorkspaceFile: Schema.NullOr(TrimmedNonEmptyString),
  folders: Schema.Array(WorkspaceScannedFolder),
});
export type WorkspaceScanFoldersResult = typeof WorkspaceScanFoldersResult.Type;

/** A new worktree thread isolates every tracked repository by default only up to this many. */
export const TASK_FOLDER_DEFAULT_REPOSITORIES_MAX = 8;

/** A tracked repository's own worktree inside a thread's task folder. */
export const TaskFolderRepository = Schema.Struct({
  /** The tracked folder's path, as the project stores it. */
  repositoryPath: NonBlankString,
  worktreePath: NonBlankString,
  name: TrimmedNonEmptyString,
});
export type TaskFolderRepository = typeof TaskFolderRepository.Type;

/**
 * The folder a worktree thread of a multi-repository project works in: the project folder and
 * each chosen repository at the same relative places, every repository on the thread's branch.
 */
export const TaskFolder = Schema.Struct({
  root: TrimmedNonEmptyString,
  projectId: ProjectId,
  /** The project folder this was laid out from. */
  projectRoot: TrimmedNonEmptyString,
  /** The folder `root` stands in for: a path below it sits at the same place below `root`. */
  anchor: TrimmedNonEmptyString,
  /** Where the project folder sits inside `root`: the thread's `worktreePath`. */
  projectPath: TrimmedNonEmptyString,
  /** False when the project folder is not a repository: `projectPath` then links to its files. */
  projectIsWorktree: Schema.Boolean,
  repositories: Schema.Array(TaskFolderRepository),
});
export type TaskFolder = typeof TaskFolder.Type;

export const ThreadRepositoryAttachment = Schema.Struct({
  attachmentId: TrimmedNonEmptyString,
  projectId: ProjectId,
  threadWorktreePath: NonBlankString,
  repositoryPath: NonBlankString,
  name: TrimmedNonEmptyString,
  baseline: TrimmedNonEmptyString,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(NonBlankString),
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  available: Schema.optional(Schema.Boolean),
  attachedBy: Schema.Literals(["agent", "user"]),
});
export type ThreadRepositoryAttachment = typeof ThreadRepositoryAttachment.Type;

export const ThreadRepositoryChange = Schema.Struct({
  projectId: ProjectId,
  action: Schema.Literals(["edit", "reference", "detach"]),
  reason: Schema.optional(ThreadRepositoryAttachment.fields.reason),
  attachmentId: Schema.optional(TrimmedNonEmptyString),
});
export type ThreadRepositoryChange = typeof ThreadRepositoryChange.Type;

export const WorkspaceChangeThreadRepositoryInput = Schema.Struct({
  threadId: ThreadId,
  ...ThreadRepositoryChange.fields,
});
export type WorkspaceChangeThreadRepositoryInput = typeof WorkspaceChangeThreadRepositoryInput.Type;

export const WorkspaceReadThreadRepositoryInput = Schema.Struct({
  threadId: ThreadId,
  attachmentId: TrimmedNonEmptyString,
  path: Schema.optional(NonBlankString.check(Schema.isMaxLength(1024))),
});

export const WorkspaceReadThreadRepositoryResult = Schema.Struct({
  baseline: TrimmedNonEmptyString,
  content: Schema.String,
  truncated: Schema.Boolean,
  entries: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, directory: Schema.Boolean })),
  ),
});
export type WorkspaceReadThreadRepositoryResult = typeof WorkspaceReadThreadRepositoryResult.Type;

export const WorkspaceTaskFolderInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  /** A thread's `worktreePath`, or any path inside its task folder. */
  worktreePath: TrimmedNonEmptyString,
});
export type WorkspaceTaskFolderInput = typeof WorkspaceTaskFolderInput.Type;

export const WorkspaceTaskFolderResult = Schema.Struct({
  /** Null for a thread whose worktree is a single checkout. */
  taskFolder: Schema.NullOr(TaskFolder),
  attachments: Schema.optional(Schema.Array(ThreadRepositoryAttachment)),
  canBrowseRevisions: Schema.optional(Schema.Boolean),
});
export type WorkspaceTaskFolderResult = typeof WorkspaceTaskFolderResult.Type;

export const WorkspaceAddTaskFolderRepositoryInput = Schema.Struct({
  threadId: ThreadId,
  /** One of the project's tracked Git folders. */
  repositoryPath: NonBlankString,
});
export type WorkspaceAddTaskFolderRepositoryInput =
  typeof WorkspaceAddTaskFolderRepositoryInput.Type;

export const WorktreeLayoutCommandKind = Schema.Literals(["create", "remove"]);
export type WorktreeLayoutCommandKind = typeof WorktreeLayoutCommandKind.Type;

/** One of a project's `worktreeLayout` commands, as its `t3.json` holds it now. */
export const WorktreeLayoutCommand = Schema.Struct({
  kind: WorktreeLayoutCommandKind,
  command: Schema.String,
  /** A person approved this exact text for this project. */
  approved: Schema.Boolean,
});
export type WorktreeLayoutCommand = typeof WorktreeLayoutCommand.Type;

export const WorkspaceLayoutCommandsInput = Schema.Struct({
  projectId: ProjectId,
});
export type WorkspaceLayoutCommandsInput = typeof WorkspaceLayoutCommandsInput.Type;

export const WorkspaceLayoutCommandsResult = Schema.Struct({
  /** Empty for a project that declares no `worktreeLayout`. */
  commands: Schema.Array(WorktreeLayoutCommand),
});
export type WorkspaceLayoutCommandsResult = typeof WorkspaceLayoutCommandsResult.Type;

export const WorkspaceApproveLayoutCommandsInput = Schema.Struct({
  projectId: ProjectId,
  approvals: Schema.Array(
    Schema.Struct({
      kind: WorktreeLayoutCommandKind,
      /** The text the person was shown, so a file that changed since is not approved unseen. Null withdraws the approval. */
      command: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4096))),
    }),
  ),
});
export type WorkspaceApproveLayoutCommandsInput = typeof WorkspaceApproveLayoutCommandsInput.Type;

export class TaskFolderError extends Schema.TaggedError<TaskFolderError>()("TaskFolderError", {
  operation: Schema.Literals(["plan", "create", "add-repository", "remove", "read", "approve"]),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export class WorkspaceFoldersError extends Schema.TaggedError<WorkspaceFoldersError>()(
  "WorkspaceFoldersError",
  {
    operation: Schema.Literals(["list", "scan"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const WorkLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
const UnitCount = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1_000_000_000_000),
);
export const ThreadWorkKey = Schema.Struct({
  attachmentId: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description:
        "Use this thread's attachmentId for work in another repository. Omit for the primary project.",
    }),
  ),
  task: WorkLabel,
  revision: TrimmedNonEmptyString.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
  target: WorkLabel,
  kind: Schema.Literals(["simulation", "physical", "computation", "check"]),
});
export type ThreadWorkKey = typeof ThreadWorkKey.Type;

const ThreadWorker = Schema.Struct({
  worker: WorkLabel,
  host: WorkLabel,
  status: Schema.Literals(["running", "blocked", "failed", "completed", "cancelled"]),
  start: UnitCount,
  end: UnitCount,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  dependsOn: Schema.optional(Schema.Array(WorkLabel).check(Schema.isMaxLength(8))),
});

export const ThreadWorkReport = Schema.Struct({
  ...ThreadWorkKey.fields,
  ...ThreadWorker.fields,
  total: UnitCount,
});
export type ThreadWorkReport = typeof ThreadWorkReport.Type;

export const ThreadWork = Schema.Struct({
  projectId: ProjectId,
  ...ThreadWorkKey.fields,
  threadId: ThreadId,
  total: UnitCount,
  completed: UnitCount,
  workers: Schema.Array(
    Schema.Struct({ ...ThreadWorker.fields, updatedAt: TrimmedNonEmptyString }),
  ),
});
export type ThreadWork = typeof ThreadWork.Type;
export const ThreadWorkOutcome = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
  completed: UnitCount,
  total: UnitCount,
  ...ThreadWorker.fields,
  updatedAt: TrimmedNonEmptyString,
});
export type ThreadWorkOutcome = typeof ThreadWorkOutcome.Type;
