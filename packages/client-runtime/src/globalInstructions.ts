import { Atom, type AtomRegistry } from "effect/reactivity";
import type {
  EnvironmentId,
  ThreadId,
  MessageId,
  ProjectReadFileResult,
  ServerSettings,
} from "@t3tools/contracts";
import {
  classifyInstructionDraft,
  instructionPublication,
  instructionRetry,
  preparePublication,
} from "@t3tools/shared/globalInstructions";
import type { StartThreadTurnInput } from "./operations/commands.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import { type AtomCommandResult, isAtomCommandOutcomeUnknown } from "./state/runtime.ts";

type Editor = {
  draft: { original: string; contents: string } | null;
  threadId: ThreadId | null;
  busy: boolean;
  failed: boolean;
};

const editorAtom = Atom.family((_key: string) =>
  Atom.make<Editor>({ draft: null, threadId: null, busy: false, failed: false }).pipe(
    Atom.keepAlive,
  ),
);

export function instructionEditorAtom(project: EnvironmentProject, path: string) {
  return editorAtom(
    JSON.stringify([project.environmentId, project.id, project.workspaceRoot, path]),
  );
}

export function instructionProjects(
  projects: readonly EnvironmentProject[],
  environmentId: EnvironmentId,
) {
  return projects.filter(
    (project) =>
      project.environmentId === environmentId &&
      !project.archivedAt &&
      /(?:^|[/\\])lstack[/\\]?$/iu.test(project.workspaceRoot),
  );
}

export function instructionEditor(options: {
  registry: AtomRegistry.AtomRegistry;
  project: EnvironmentProject;
  path: string;
  editor: Editor;
  file: ProjectReadFileResult | null;
  threads: readonly EnvironmentThreadShell[];
  settings: ServerSettings | undefined;
  allowed: boolean;
  launch: (command: {
    environmentId: EnvironmentId;
    input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
  threadId: () => ThreadId;
  messageId: () => MessageId;
  title: string;
}) {
  const { registry, project, path, editor, file, threads, settings } = options;
  const { environmentId, workspaceRoot: cwd } = project;
  const atom = instructionEditorAtom(project, path);
  const update = (patch: Partial<Editor>) =>
    registry.set(atom, { ...registry.get(atom), ...patch });
  const local = threads.filter((item) => item.environmentId === environmentId);
  const tracked = editor.threadId
    ? local.find((item) => item.id === editor.threadId && item.projectId === project.id)
    : undefined;
  const recent = local.find((item) => item.projectId === project.id) ?? local[0];
  const modelSelection =
    project.defaultModelSelection ?? settings?.defaultModelSelection ?? recent?.modelSelection;
  const runtimeMode = settings?.defaultRuntimeMode ?? "approval-required";
  const current = file?.exists === false || file?.truncated ? undefined : file?.contents;
  const state = classifyInstructionDraft(editor.draft, current);
  const text = editor.draft?.contents ?? current;
  const report =
    tracked?.source.latestVisibleMessage?.role === "assistant"
      ? tracked.source.latestVisibleMessage.text
      : null;
  const busy = editor.busy || Boolean(editor.threadId && !tracked?.latestRun?.completedAt);
  const canPublish = Boolean(
    options.allowed &&
    !file?.readOnly &&
    !busy &&
    editor.draft?.contents.trim() &&
    state === "draft" &&
    modelSelection,
  );
  const canRetry = Boolean(options.allowed && !busy && tracked && report);
  const send = async (retry: boolean) => {
    if (registry.get(atom) !== editor || !(retry ? canRetry : canPublish)) return;
    const threadId = retry && tracked ? tracked.id : options.threadId();
    const change =
      editor.draft && current !== undefined
        ? preparePublication(path, editor.draft, current)
        : null;
    const input =
      retry && tracked
        ? instructionRetry(tracked, options.messageId())
        : change && modelSelection
          ? instructionPublication({
              threadId,
              messageId: options.messageId(),
              modelSelection,
              runtimeMode,
              title: options.title,
              projectId: project.id,
              cwd,
              change,
            })
          : null;
    if (!input) return;
    update({ busy: true, failed: false });
    try {
      const result = await options.launch({ environmentId, input });
      if (result._tag === "Failure")
        update({ failed: true, ...(isAtomCommandOutcomeUnknown(result) ? { threadId } : {}) });
      else update({ threadId });
    } catch {
      update({ failed: true });
    } finally {
      update({ busy: false });
    }
  };
  return {
    state,
    text,
    busy,
    report,
    canPublish,
    canRetry,
    missingModel: !modelSelection,
    discard: () => update({ draft: null, failed: false, ...(!tracked ? { threadId: null } : {}) }),
    change: (contents: string) => {
      const latest = registry.get(atom).draft;
      const original = latest?.contents === current ? current : (latest?.original ?? current);
      if (original !== undefined)
        update({ draft: original === contents ? null : { original, contents } });
    },
    publish: () => send(false),
    retry: () => send(true),
  };
}
