import { Atom, type AtomRegistry } from "effect/reactivity";
import type {
  EnvironmentId,
  ProjectReadFileResult,
  VcsPublishFileInput,
  VcsPublishFileResult,
} from "@t3tools/contracts";
import { classifyInstructionDraft, preparePublication } from "@t3tools/shared/globalInstructions";
import { msg, type M } from "gt-i18n";
import { thrownErrorMessage } from "./errors/translatable.ts";
import { gitCommandErrorDetail } from "./errors/git.ts";
import type { EnvironmentProject } from "./state/models.ts";
import { type AtomCommandResult, squashAtomCommandFailure } from "./state/runtime.ts";

type Draft = { original: string; contents: string };
type Published = Extract<VcsPublishFileResult, { status: "published" }>;

type Editor = {
  draft: Draft | null;
  busy: boolean;
  error: unknown;
  published: Published | null;
};

const editorAtom = Atom.family((_key: string) =>
  Atom.make<Editor>({ draft: null, busy: false, error: null, published: null }).pipe(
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

export function publicationError(error: unknown, resolve: M) {
  return (
    gitCommandErrorDetail(error) ??
    thrownErrorMessage(error, resolve) ??
    resolve(msg("Could not publish."))
  );
}

export function instructionEditor(options: {
  registry: AtomRegistry.AtomRegistry;
  project: EnvironmentProject;
  path: string;
  editor: Editor;
  file: ProjectReadFileResult | null;
  allowed: boolean;
  publish: (command: {
    environmentId: EnvironmentId;
    input: VcsPublishFileInput;
  }) => Promise<AtomCommandResult<VcsPublishFileResult, unknown>>;
  refresh: () => void;
}) {
  const { registry, project, path, editor, file } = options;
  const { environmentId, workspaceRoot: cwd } = project;
  const atom = instructionEditorAtom(project, path);
  const update = (patch: Partial<Editor>) =>
    registry.set(atom, { ...registry.get(atom), ...patch });
  const current = file?.exists === false || file?.truncated ? undefined : file?.contents;
  const state = classifyInstructionDraft(editor.draft, current);
  const change =
    editor.draft && current !== undefined ? preparePublication(path, editor.draft, current) : null;
  const canPublish = Boolean(options.allowed && !file?.readOnly && !editor.busy && change);
  return {
    state,
    text: editor.draft?.contents ?? current,
    canPublish,
    discard: () => update({ draft: null, error: null }),
    change: (contents: string) => {
      const latest = registry.get(atom).draft;
      const original = latest?.contents === current ? current : (latest?.original ?? current);
      if (original !== undefined)
        update({
          draft: original === contents ? null : { original, contents },
          error: null,
          published: null,
        });
    },
    publish: async () => {
      if (registry.get(atom) !== editor || !canPublish || !change) return;
      update({ busy: true, error: null, published: null });
      try {
        const result = await options.publish({ environmentId, input: { cwd, ...change } });
        if (result._tag === "Failure") update({ error: squashAtomCommandFailure(result) });
        else if (result.value.status === "published")
          update({ draft: null, published: result.value });
        else if (result.value.status === "source-changed")
          update({ error: new Error("Source changed. Your draft is preserved.") });
      } catch (error) {
        update({ error });
      } finally {
        update({ busy: false });
        options.refresh();
      }
    },
  };
}
