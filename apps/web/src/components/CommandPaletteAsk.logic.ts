import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type {
  EnvironmentId,
  MessageId,
  ModelSelection,
  ProjectId,
  ThreadId,
  ThreadContextRecord,
} from "@t3tools/contracts";

export function askNeedsAttention(thread: EnvironmentThreadShell) {
  return (
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    !!thread.pendingSubagentRequest ||
    thread.latestRun?.status === "failed"
  );
}

export function askTurn(input: {
  readonly text: string;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly modelSelection: ModelSelection;
  readonly createdAt: string;
  readonly reference?: ThreadContextRecord;
}) {
  const text = input.text.trim();
  const title = Array.from(text.replace(/\s+/g, " ")).slice(0, 80).join("");
  const settings = {
    createdAt: input.createdAt,
    modelSelection: input.modelSelection,
    runtimeMode: "approval-required",
    interactionMode: "default",
  } as const;
  return {
    ...settings,
    threadId: input.threadId,
    message: {
      role: "user",
      messageId: input.messageId,
      attachments: [],
      ...(input.reference
        ? {
            text: `${formatComposerContextReference(input.reference)}\n${text}`,
            context: { version: 1, records: [input.reference] },
          }
        : { text }),
    },
    titleSeed: title,
    resendUntilAnswered: true,
    bootstrap: {
      createThread: {
        ...settings,
        title,
        projectId: input.projectId,
        branch: null,
        worktreePath: null,
      },
    },
  } satisfies StartThreadTurnInput;
}

type FileProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "workspaceRoot" | "archivedAt" | "isScratch"
>;

export type PaletteCheckout = {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
};

export function paletteFileTargets(
  projects: readonly FileProject[],
  active: PaletteCheckout | null,
  readable: ReadonlySet<EnvironmentId>,
  scratchRoots: ReadonlyMap<EnvironmentId, string | undefined>,
) {
  const eligible = projects.filter(
    (project) =>
      readable.has(project.environmentId) &&
      !project.archivedAt &&
      !isScratchProject(project, scratchRoots.get(project.environmentId)),
  );
  const current = eligible.find(
    (project) => project.id === active?.projectId && project.environmentId === active.environmentId,
  );
  const targets = eligible.map((project) => ({
    environmentId: project.environmentId,
    projectId: project.id,
    title: project.title,
    cwd: project.workspaceRoot,
    current: false,
  }));
  if (current && active) {
    const cwd = active.worktreePath ?? current.workspaceRoot;
    return [
      {
        environmentId: active.environmentId,
        projectId: active.projectId,
        title: current.title,
        cwd,
        current: true,
      },
      ...targets.filter(
        (target) => target.environmentId !== active.environmentId || target.cwd !== cwd,
      ),
    ];
  }
  return targets;
}

export type PaletteFileTarget = ReturnType<typeof paletteFileTargets>[number];
