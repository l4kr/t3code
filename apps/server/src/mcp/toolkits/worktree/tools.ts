import {
  WorktreeMcpFailure,
  ThreadReleaseAction,
  VcsReleaseQueueResult,
  ThreadRepositoryAttachment,
  ThreadRepositoryChange,
  ThreadRepositoryRead,
  ThreadWorkKey,
  ThreadWorkReport,
  ThreadWorkOutcome,
  ThreadRepositoryContent,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  VcsListRefsInput,
  VcsListRefsResult,
  WorktreeMcpHandoffInput,
  WorktreeMcpHandoffResult,
  WorktreeMcpStatusResult,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as WorktreeMcpService from "../../WorktreeMcpService.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  WorktreeMcpService.WorktreeMcpService,
];

const WorktreeToolFailure = Schema.Union([WorktreeMcpFailure, OrchestratorMcpFailure]);

const WorktreeHandoffTool = Tool.make("t3_worktree_handoff", {
  description:
    "Move THIS thread into a new git worktree on a new branch. Runs the setup script by default. A separate agent in a worktree: `t3_thread_launch` with `workspaceStrategy`. Call last in your turn. The move ends the live session. `continuationPrompt` resumes work there next turn. Without it, the thread waits. The worktree stays after the thread is deleted. Fails if this thread has a worktree.",
  parameters: WorktreeMcpHandoffInput,
  success: WorktreeMcpHandoffResult,
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Hand off thread to a git worktree")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WorktreeStatusTool = Tool.make("t3_worktree_status", {
  description:
    "Report this thread's temporary repository attachments and worktree: attached or not, path, branch, project root, and the `startFromOrigin` default. Check before `t3_worktree_handoff`.",
  // No `parameters`: Tool.make defaults to Tool.EmptyParams, which serializes
  // to a top-level `type: "object"` JSON Schema. An explicit empty
  // Schema.Struct({}) serializes to `anyOf: [object, array]`, which is not a
  // valid MCP tool input schema and makes clients reject the whole server.
  success: WorktreeMcpStatusResult,
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Get thread worktree status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WorktreeListTool = Tool.make("t3_worktree_list", {
  description:
    "List branch refs and checkout paths for a thread's workspace. Omit `threadId` for this thread. Detached worktrees with no branch are left out.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    query: VcsListRefsInput.fields.query,
    cursor: VcsListRefsInput.fields.cursor,
    limit: VcsListRefsInput.fields.limit,
    refKind: VcsListRefsInput.fields.refKind,
    includeMatchingRemoteRefs: VcsListRefsInput.fields.includeMatchingRemoteRefs,
  }),
  success: VcsListRefsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    WorktreeMcpService.WorktreeMcpService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const RepositoryAttachmentTool = Tool.make("t3_repository_attach", {
  description:
    "When work spans projects, attach another registered project to THIS worktree thread. Choose its exact projectId from t3_project_list and give a reason. Use reference for pinned reads or edit for a separate branch from the local default, without setup. Work only in the returned worktreePath, follow its own instructions, skills and checks. Detach by attachmentId to keep the files and branch. Check t3_worktree_status before retrying.",
  parameters: ThreadRepositoryChange,
  success: Schema.Struct({ repositories: Schema.Array(ThreadRepositoryAttachment) }),
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RepositoryReadTool = Tool.make("t3_repository_read", {
  description:
    "Read a file or directory at an attachment's pinned revision. Use a relative path, or omit it to list the root. Returns up to 16 KiB.",
  parameters: ThreadRepositoryRead,
  success: ThreadRepositoryContent,
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const WorkProgressTool = Tool.make("t3_work_progress", {
  description:
    "Report an actual worker, batch or check in this conversation. Use ordinary batch processes for computation. Give its stable worker name, host, full commit SHA, dependencies, and evidence or unresolved decision in message. Ranges are zero-based, end exclusive. Only completed ranges count. Retry overlaps count once. Use a distinct task for a different dataset. These reports do not start or control processes.",
  parameters: ThreadWorkReport,
  success: Schema.Struct({ completed: Schema.Int, total: Schema.Int }),
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
const WorkLookupTool = Tool.make("t3_work_lookup", {
  description:
    "Before repeating a check or investigating a blocker, look up prior agent reports in this project for the exact task, full commit SHA, target and check kind. Physical testing and simulation are separate. One bounded lookup per blocker. Never delegate an investigation or ingest thread history. Report any remaining decision.",
  parameters: ThreadWorkKey,
  success: Schema.Struct({ outcomes: Schema.Array(ThreadWorkOutcome), next: Schema.String }),
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReleaseQueueTool = Tool.make("t3_release_queue", {
  description:
    "Local full-access only. Use this checkout or an editable attachmentId from t3_worktree_status. Status lists pinned fixes. Inspect then stage selected files with base, head, tree and expected prior revision or null. Unstage only your fix. For explicit preview or ship, prepare chosen revisions in dependency order, naming an isolated preview target. Returns reserved batch and base. Never publishes. Release only your own abandoned lock.",
  parameters: ThreadReleaseAction,
  success: VcsReleaseQueueResult,
  failure: WorktreeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const WorktreeToolkit = Toolkit.make(
  ReleaseQueueTool,
  WorkProgressTool,
  WorkLookupTool,
  RepositoryAttachmentTool,
  RepositoryReadTool,
  WorktreeHandoffTool,
  WorktreeStatusTool,
  WorktreeListTool,
);
