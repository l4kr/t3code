import { View } from "react-native";
import { SourceFileSurface } from "../files/SourceFileSurface";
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

import { useGT } from "gt-react-native";
import { uuidv4 as randomUUID } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { projectEnvironment, environmentProjects } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { environmentPresentations } from "../../state/presentation";
import { ListSection as Section } from "../../components/ui/ListSection";
import { ListRow } from "../../components/ui/ListRow";
import { AppTextInput, AppText as Note } from "../../components/ui/AppText";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";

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
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const title = gt`Global instructions`;
  return (
    <Section title={title}>
      <ListRow label={project.workspaceRoot} onPress={() => setOpen(!open)} />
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
        <ListRow label={path} onPress={() => setPath(null)} />
        <Source key={path} path={path} project={project} />
      </>
    );
  return (
    <>
      {instructionSources(entries ?? []).map((name) => (
        <ListRow key={name} label={name} onPress={() => setPath(name)} />
      ))}
    </>
  );
}
function Source({ project, path }: { project: EnvironmentProject; path: string }) {
  const gt = useGT();
  const styles = useMarkdownPreviewStyles();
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
  const title = gt`Publish ${{ path }}`;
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
    ? gt`Could not start publication.`
    : view.state === "conflict"
      ? gt`Source changed. Your draft is preserved.`
      : file?.truncated
        ? gt`File too large`
        : view.missingModel
          ? gt`Select a default model for this project.`
          : AsyncResult.isFailure(result) || file?.exists === false
            ? gt`Offline`
            : null;
  const actions = [
    { label: gt`Refresh`, run: () => appAtomRegistry.refresh(atom) },
    ...(view.text !== undefined
      ? [
          {
            label: mode === "source" ? gt`Read` : gt`Source`,
            run: () => setMode(mode === "source" ? "read" : "source"),
          },
        ]
      : []),
    ...(view.text !== undefined && writable && !file?.readOnly && !file?.truncated
      ? [
          {
            label: mode === "edit" ? gt`Read` : gt`Edit`,
            run: () => setMode(mode === "edit" ? "read" : "edit"),
          },
        ]
      : []),
    ...(editor.draft && view.state !== "applied"
      ? [
          {
            label: gt`Discard draft`,
            run: () => {
              setMode("read");
              view.discard();
            },
          },
          {
            label: gt`Publish`,
            disabled: !view.canPublish,
            run: () => {
              setMode("read");
              void view.publish();
            },
          },
        ]
      : []),
    ...(view.canRetry ? [{ label: gt`Retry`, run: () => void view.retry() }] : []),
  ];
  return (
    <>
      {actions.map((action) => (
        <ListRow
          label={action.label}
          key={action.label}
          disabled={editor.busy || ("disabled" in action && action.disabled === true)}
          onPress={action.run}
        />
      ))}
      {warning ? <Note>{warning}</Note> : null}
      {view.report ? <Note>{gt`Agent report` + " · " + view.report}</Note> : null}
      {view.text !== undefined ? (
        mode === "source" ? (
          <View style={{ height: 400 }}>
            <SourceFileSurface path={path} contents={view.text} embedded />
          </View>
        ) : mode === "edit" ? (
          <AppTextInput
            className="min-h-72 px-4 py-3 font-mono text-sm"
            multiline
            textAlignVertical="top"
            autoCapitalize="none"
            autoCorrect={false}
            value={view.text}
            onChangeText={view.change}
          />
        ) : (
          <SelectableMarkdownText markdown={view.text} textStyle={styles.nativeTextStyle} />
        )
      ) : null}
    </>
  );
}
