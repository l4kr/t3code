import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { newMessageId, newThreadId } from "~/lib/utils";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import ChatMarkdown from "../ChatMarkdown";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  instructionSources,
  preparePublication,
  classifyInstructionDraft,
  instructionPublication,
  instructionRetry,
} from "@t3tools/shared/globalInstructions";
import { useProjectEntriesQuery, useProjectFileQuery } from "./projectFilesQueryState";
import { useEditableAfterHighlight } from "./useEditableAfterHighlight";

const trackingSchema = Schema.NullOr(ThreadId);
const draftSchema = Schema.NullOr(
  Schema.Struct({
    original: Schema.String,
    contents: Schema.String,
  }),
);
const createEditor: EditorFactory<undefined, undefined> = (type, options, key) =>
  new Editor(type, options, key);

function DraftSource({
  path,
  contents,
  onChange,
}: {
  path: string;
  contents: string;
  onChange: (text: string) => void;
}) {
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const [file] = useState(() => ({ name: path, contents, cacheKey: newMessageId() }));
  const { ready, onPostRender } = useEditableAfterHighlight(file);
  return (
    <EditProvider createEditor={createEditor}>
      <Virtualizer className="file-preview-virtualizer min-h-0 flex-1 overflow-auto">
        <File
          file={file}
          edit={ready}
          onEditChange={(event) => onChange(event.file.contents)}
          options={{
            disableFileHeader: true,
            overflow: "wrap",
            theme,
            themeType: resolvedTheme,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            onPostRender: (_container, instance, phase) => onPostRender(instance.file, phase),
          }}
        />
      </Virtualizer>
    </EditProvider>
  );
}

function Publication({
  project,
  path,
  threadRef,
  onClose,
}: {
  project: EnvironmentProject;
  path: string;
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { workspaceRoot: cwd, environmentId } = project;
  const key = JSON.stringify([environmentId, project.id, cwd, path]);
  const source = useProjectFileQuery(environmentId, cwd, path);
  const [draft, setDraft] = useLocalStorage("l4code:instructions:" + key, null, draftSchema);
  const [tracking, setTracking] = useLocalStorage(
    "l4code:publication:" + key,
    null,
    trackingSchema,
  );
  const tracked = useQuietThreadShell(tracking ? scopeThreadRef(environmentId, tracking) : null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const guard = useRef(false);
  const file = source.data;
  const text = draft?.contents ?? file?.contents;
  const state = classifyInstructionDraft(draft, file?.contents);
  const stale = state === "conflict";
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const parent = useQuietThreadShell(threadRef);
  const recent = useQuietThreadShells().find(
    (item) => item.environmentId === environmentId && item.projectId === project.id,
  );
  const configured = useEnvironmentSettings(
    environmentId,
    (settings) => settings.defaultModelSelection,
  );
  const modelSelection =
    project.defaultModelSelection ??
    configured ??
    recent?.modelSelection ??
    (parent?.environmentId === environmentId ? parent.modelSelection : null);
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const busy = Boolean(tracking && !tracked?.latestRun?.completedAt);
  const report =
    tracked?.projectId === project.id && tracked.source.latestVisibleMessage?.role === "assistant"
      ? tracked.source.latestVisibleMessage.text
      : null;
  const submit = async (
    input: ReturnType<typeof instructionPublication> | ReturnType<typeof instructionRetry>,
    trackingId?: ThreadId,
  ) => {
    if (guard.current) return;
    guard.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await start({ environmentId, input });
      if (result._tag === "Failure") {
        if (trackingId && isAtomCommandOutcomeUnknown(result)) setTracking(trackingId);
        setError(
          thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`Could not start publication.`,
        );
      } else if (trackingId) {
        setTracking(trackingId);
        setEditing(false);
      }
    } catch (cause) {
      setError(thrownErrorMessage(cause, messages) ?? gt`Could not start publication.`);
    }
    guard.current = false;
    setPending(false);
  };
  const retry = async () => {
    if (
      !tracked ||
      tracked.projectId !== project.id ||
      busy ||
      guard.current ||
      !allowed ||
      !writable ||
      !report
    )
      return;
    await submit(instructionRetry(tracked, newMessageId()));
  };
  const canPublish =
    allowed &&
    writable &&
    modelSelection &&
    file &&
    draft &&
    !busy &&
    state === "draft" &&
    !pending &&
    !source.isPending &&
    !source.error &&
    !file.truncated &&
    !file.readOnly &&
    file.exists !== false &&
    draft.contents !== draft.original &&
    draft.contents.trim().length > 0;
  const publish = async () => {
    if (!canPublish || !modelSelection || !file || !draft || guard.current) return;
    const change = preparePublication(path, draft, file.contents);
    if (!change) return;
    const threadId = newThreadId();
    const title = gt`Publish ${{ path }}`;
    const runtimeMode =
      parent?.environmentId === environmentId ? parent.runtimeMode : "approval-required";
    await submit(
      instructionPublication({
        threadId,
        messageId: newMessageId(),
        modelSelection,
        runtimeMode,
        title,
        projectId: project.id,
        cwd,
        change,
      }),
      threadId,
    );
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setEditing(!editing)}
          disabled={text === undefined || pending || file?.truncated || file?.readOnly || !writable}
        >
          {editing ? gt`Read` : gt`Edit`}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => source.refresh()}
          disabled={source.isPending}
        >{gt`Refresh`}</Button>
        {draft && state !== "applied" ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() => {
              setEditing(false);
              setDraft(null);
              if (!tracked) setTracking(null);
            }}
          >{gt`Discard draft`}</Button>
        ) : null}
        {tracking ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              onClose();
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(environmentId, tracking)),
              });
            }}
          >{gt`Track publication`}</Button>
        ) : null}
        <Button
          className="ms-auto"
          size="sm"
          disabled={!canPublish}
          onClick={() => void publish()}
        >{gt`Publish`}</Button>
      </div>
      {report ? (
        <div className="flex items-start gap-2 rounded-md border p-2 text-xs">
          <div className="min-w-0 flex-1">
            <div className="mb-1 text-muted-foreground">{gt`Agent report`}</div>
            <div className="max-h-24 overflow-auto whitespace-pre-wrap break-words">{report}</div>
          </div>
          {allowed && writable && !busy ? (
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => void retry()}
            >{gt`Retry`}</Button>
          ) : null}
        </div>
      ) : null}
      {error || source.error || stale || !modelSelection || file?.truncated ? (
        <div role="alert" className="text-sm text-destructive">
          {error ??
            source.error ??
            (stale
              ? gt`Source changed. Your draft is preserved.`
              : !modelSelection
                ? gt`Select a default model for this project.`
                : gt`File too large`)}
        </div>
      ) : null}
      {text !== undefined ? (
        editing ? (
          <DiffWorkerPoolProvider>
            <DraftSource
              path={path}
              contents={text}
              onChange={(contents) => {
                const original =
                  state === "applied" ? file?.contents : (draft?.original ?? file?.contents);
                if (original !== undefined)
                  setDraft(contents === original ? null : { original, contents });
              }}
            />
          </DiffWorkerPoolProvider>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto py-3">
            <ChatMarkdown
              text={text}
              cwd={cwd}
              environmentId={environmentId}
              parseRawHtml={false}
            />
          </div>
        )
      ) : null}
    </>
  );
}

function Sources({
  project,
  threadRef,
  onClose,
}: {
  project: EnvironmentProject;
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const skills = useProjectEntriesQuery(project.environmentId, project.workspaceRoot, "skills");
  const paths = instructionSources(skills.data?.entries ?? []);
  const [path, setPath] = useState("AGENTS.chatgpt.md");
  return (
    <>
      <Select value={path} onValueChange={(value) => value && setPath(value)}>
        <SelectTrigger aria-label={gt`Global instructions`}>
          <SelectValue>{path}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {paths.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {skills.error ? <div role="alert">{skills.error}</div> : null}
      <Publication
        key={path}
        project={project}
        path={path}
        threadRef={threadRef}
        onClose={onClose}
      />
    </>
  );
}

export default function GlobalInstructions({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const projects = useProjects().filter(
    (project) => !project.archivedAt && /(?:^|[/\\])lstack[/\\]?$/iu.test(project.workspaceRoot),
  );
  const { environments } = useEnvironments();
  const keyOf = (project: EnvironmentProject) =>
    JSON.stringify([project.environmentId, project.id]);
  const [selected, select] = useState(() => {
    const initial =
      projects.find((item) => item.environmentId === threadRef.environmentId) ?? projects[0];
    return initial ? keyOf(initial) : null;
  });
  const project = projects.find((item) => keyOf(item) === selected);
  const label = (item: EnvironmentProject) =>
    [
      environments.find((entry) => entry.environmentId === item.environmentId)?.serverConfig
        ?.hostname ?? item.environmentId,
      item.workspaceRoot,
    ].join(" · ");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="h-[min(90dvh,72rem)] max-w-5xl">
        <DialogHeader>
          <DialogTitle>{gt`Global instructions`}</DialogTitle>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            {projects.length ? (
              <Select value={selected} onValueChange={select}>
                <SelectTrigger aria-label={gt`Project`}>
                  <SelectValue>{project ? label(project) : gt`Offline`}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {projects.map((item) => (
                    <SelectItem key={keyOf(item)} value={keyOf(item)}>
                      {label(item)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : (
              gt`Open Lstack as a project to edit global instructions.`
            )}
            {project ? (
              <Sources
                key={keyOf(project)}
                project={project}
                threadRef={threadRef}
                onClose={onClose}
              />
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
