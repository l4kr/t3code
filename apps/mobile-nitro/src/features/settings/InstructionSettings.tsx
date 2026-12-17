import { View } from "nitro-ui-renderer";
import { SourceView } from "../files/SourceView.tsx";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { AsyncResult } from "effect/reactivity";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  MessageId,
  ThreadId,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  instructionEditor,
  instructionEditorAtom,
  instructionProjects,
} from "@t3tools/client-runtime/global-instructions";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { instructionSources } from "@t3tools/shared/globalInstructions";

import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { GroupedSection as Section } from "../../ui/Grouped.tsx";
import { Markdown } from "../markdown/Markdown.tsx";
import { ChoiceRow, ActionRow, Note, FieldRow } from "./controls.tsx";

export function InstructionSettings({ environmentId }: { environmentId: EnvironmentId }) {
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const projects = instructionProjects(
    useAtomValue(environmentProjects.projectsAtom),
    environmentId,
  );
  return canRead ? (
    <>
      {projects.map((project) => (
        <Host key={project.id} project={project} />
      ))}
    </>
  ) : null;
}
function Host({ project }: { project: EnvironmentProject }) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const title = m(msg("Global instructions"));
  return (
    <Section title={title}>
      <ActionRow icon="doc.text" title={project.workspaceRoot} onPress={() => setOpen(!open)} />
      {open ? <Sources project={project} /> : null}
    </Section>
  );
}
function Sources({ project }: { project: EnvironmentProject }) {
  const { environmentId, workspaceRoot: cwd } = project;
  const [path, setPath] = useState<string | null>(null);
  const query = projectEnvironment.listEntries({
    environmentId,
    input: { cwd, directoryPath: "skills" },
  });
  const entries = AsyncResult.getOrElse(useAtomValue(query), () => null)?.entries;
  if (path)
    return (
      <>
        <ActionRow icon="chevron.left" title={path} onPress={() => setPath(null)} />
        <Source key={path} path={path} project={project} />
      </>
    );
  return (
    <>
      {instructionSources(entries ?? []).map((name) => (
        <ChoiceRow key={name} title={name} selected={false} onPress={() => setPath(name)} />
      ))}
    </>
  );
}
function Source({ project, path }: { project: EnvironmentProject; path: string }) {
  const m = useMessages();

  const { environmentId, workspaceRoot: cwd } = project;
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const settings = useAtomValue(environmentPresentations.presentationAtom(environmentId))
    ?.serverConfig?.settings;
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const atom = projectEnvironment.readFile({ environmentId, input: { cwd, relativePath: path } });
  const result = useAtomValue(atom);
  const file = AsyncResult.getOrElse(result, () => null);
  const editor = useAtomValue(instructionEditorAtom(project, path));
  const [mode, setMode] = useState<"read" | "source" | "edit">("read");
  const title = m(msg`Publish ${{ path }}`);
  const view = instructionEditor({
    registry: appAtomRegistry,
    project,
    path,
    editor,
    file,
    threads,
    settings,
    title,
    allowed: allowed && writable && !result.waiting && AsyncResult.isSuccess(result),
    launch: (command) => runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, command),
    threadId: () => ThreadId.make(randomUUID()),
    messageId: () => MessageId.make(randomUUID()),
  });
  const warning = editor.failed
    ? m(msg("Could not start publication."))
    : view.state === "conflict"
      ? m(msg("Source changed. Your draft is preserved."))
      : file?.truncated
        ? m(msg("File too large"))
        : view.missingModel
          ? m(msg("Select a default model for this project."))
          : AsyncResult.isFailure(result) || file?.exists === false
            ? m(msg("Offline"))
            : null;
  const actions = [
    { label: m(msg("Refresh")), run: () => appAtomRegistry.refresh(atom) },
    ...(view.text !== undefined
      ? [
          {
            label: mode === "source" ? m(msg("Read")) : m(msg("Source")),
            run: () => setMode(mode === "source" ? "read" : "source"),
          },
        ]
      : []),
    ...(view.text !== undefined && writable && !file?.readOnly && !file?.truncated
      ? [
          {
            label: mode === "edit" ? m(msg("Read")) : m(msg("Edit")),
            run: () => setMode(mode === "edit" ? "read" : "edit"),
          },
        ]
      : []),
    ...(editor.draft && view.state !== "applied"
      ? [
          {
            label: m(msg("Discard draft")),
            run: () => {
              setMode("read");
              view.discard();
            },
          },
          {
            label: m(msg("Publish")),
            disabled: !view.canPublish,
            run: () => {
              setMode("read");
              void view.publish();
            },
          },
        ]
      : []),
    ...(view.canRetry ? [{ label: m(msg("Retry")), run: () => void view.retry() }] : []),
  ];
  return (
    <>
      {actions.map((action) => (
        <ActionRow
          icon="doc.text"
          title={action.label}
          key={action.label}
          disabled={editor.busy || ("disabled" in action && action.disabled === true)}
          onPress={action.run}
        />
      ))}
      {warning ? <Note>{warning}</Note> : null}
      {view.report ? <Note>{m(msg("Agent report")) + " · " + view.report}</Note> : null}
      {view.text !== undefined ? (
        mode === "source" ? (
          <View layout={{ height: 400 }}>
            <SourceView path={path} contents={view.text} wordWrap />
          </View>
        ) : mode === "edit" ? (
          <FieldRow placeholder={path} defaultValue={view.text} multiline onChange={view.change} />
        ) : (
          <Markdown text={view.text} />
        )
      ) : null}
    </>
  );
}
