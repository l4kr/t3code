import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import { publicationError } from "@t3tools/client-runtime/global-instructions";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemWriteScope,
  type ScopedThreadRef,
  type VcsPublishFileResult,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";
import { useOpenLink } from "~/browser/useOpenLink";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { newMessageId } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { vcsEnvironment } from "~/state/vcs";
import ChatMarkdown from "../ChatMarkdown";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  instructionSources,
  preparePublication,
  classifyInstructionDraft,
} from "@t3tools/shared/globalInstructions";
import { useProjectEntriesQuery, useProjectFileQuery } from "./projectFilesQueryState";
import { useEditableAfterHighlight } from "./useEditableAfterHighlight";

type PublishedFile = Extract<VcsPublishFileResult, { status: "published" }>;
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
}: {
  project: EnvironmentProject;
  path: string;
  threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const messages = useMessages();
  const openLink = useOpenLink(threadRef);
  const { workspaceRoot: cwd, environmentId } = project;
  const key = JSON.stringify([environmentId, project.id, cwd, path]);
  const source = useProjectFileQuery(environmentId, cwd, path);
  const [draft, setDraft] = useLocalStorage("l4code:instructions:" + key, null, draftSchema);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [published, setPublished] = useState<PublishedFile | null>(null);
  const guard = useRef(false);
  const file = source.data;
  const text = draft?.contents ?? file?.contents;
  const state = classifyInstructionDraft(draft, file?.contents);
  const writable = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const permitted = useAtomValue(vcsEnvironment.publishFile.permissionAtom(environmentId));
  const send = useAtomCommand(vcsEnvironment.publishFile, { reportFailure: false });
  const change =
    draft && file && !file.truncated && !file.readOnly && file.exists !== false
      ? preparePublication(path, draft, file.contents)
      : null;
  const canPublish =
    permitted && writable && change && !pending && !source.isPending && !source.error;
  const publish = async () => {
    if (!canPublish || guard.current) return;
    guard.current = true;
    setPending(true);
    setEditing(false);
    setError(null);
    setPublished(null);
    const result = await send({ environmentId, input: { cwd, ...change } });
    if (result._tag === "Failure")
      setError(publicationError(squashAtomCommandFailure(result), messages));
    else if (result.value.status === "published") {
      setPublished(result.value);
      setDraft(null);
    } else if (result.value.status === "source-changed") {
      setError(gt`Source changed. Your draft is preserved.`);
    }
    source.refresh();
    guard.current = false;
    setPending(false);
  };
  const commitUrl = published
    ? projectCommitUrl(project.repositoryIdentity, published.commit)
    : null;
  const alert =
    error ??
    source.error ??
    (state === "conflict"
      ? gt`Source changed. Your draft is preserved.`
      : file?.truncated
        ? gt`File too large`
        : published && !published.checkoutUpdated
          ? gt`Published, but this checkout could not be updated.`
          : null);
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
              setError(null);
              setDraft(null);
            }}
          >{gt`Discard draft`}</Button>
        ) : null}
        {commitUrl ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={(event) => void openLink(commitUrl, { event })}
          >{gt`View commit`}</Button>
        ) : null}
        <Button className="ms-auto" size="sm" disabled={!canPublish} onClick={() => void publish()}>
          {pending ? gt`Publishing…` : published ? gt`Published` : gt`Publish`}
        </Button>
      </div>
      {alert ? (
        <div role="alert" className="text-sm text-destructive">
          {alert}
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
                if (original === undefined) return;
                setPublished(null);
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
}: {
  project: EnvironmentProject;
  threadRef: ScopedThreadRef;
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
      <Publication key={path} project={project} path={path} threadRef={threadRef} />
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
              <Sources key={keyOf(project)} project={project} threadRef={threadRef} />
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
