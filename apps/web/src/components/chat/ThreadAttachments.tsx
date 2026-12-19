import { useEnvironmentQuery } from "~/state/query";
import ChatMarkdown from "../ChatMarkdown";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { ReadOnlySourcePreview } from "../files/AttachmentFilePreview";
import { RenderedMarkdownFind } from "../files/RenderedMarkdownFind";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  type ProjectId,
  type ProjectScript,
  type ScopedThreadRef,
  type ThreadRepositoryAttachment,
  type ThreadRepositoryChange,
} from "@t3tools/contracts";
import { foldSearchText } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import {
  ArrowUpIcon,
  FolderIcon,
  FileIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";
import { useT3ProjectFileState } from "~/hooks/useT3ProjectFileScripts";
import { useProject, useProjects } from "~/state/entities";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { GitActionsControl } from "../GitActionsControl";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import { ReleaseQueueButton } from "./ReleaseQueue";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

export type RunAttachedScript = (
  script: ProjectScript,
  options?: {
    cwd: string;
    worktreePath: string;
    preferNewTerminal: true;
    rememberAsLastInvoked: false;
  },
) => void;

interface Props {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
  worktreePath: string;
  canBrowseRevisions: boolean;
  attachments: ReadonlyArray<ThreadRepositoryAttachment>;
  refresh: () => void;
  runScript: RunAttachedScript;
  showActions: boolean;
}

function RevisionBrowser({
  entry,
  threadRef,
  close,
}: {
  entry: ThreadRepositoryAttachment;
  threadRef: ScopedThreadRef;
  close: () => void;
}) {
  const gt = useGT();
  const [path, setPath] = useState("");
  const [source, setSource] = useState(false);
  const query = useEnvironmentQuery(
    filesystemEnvironment.readThreadRepository({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        attachmentId: entry.attachmentId,
        ...(path ? { path } : {}),
      },
    }),
  );
  const file = query.data?.baseline === entry.baseline ? query.data : null;
  const markdown = file && !file.entries && /\.(md|mdx|markdown)$/iu.test(path);
  const open = (next: string) => {
    setPath(next);
    setSource(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(visible) => {
        if (!visible) close();
      }}
    >
      <DialogPopup className="h-[min(90dvh,72rem)] max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {entry.name} · <code className="text-sm">{entry.baseline.slice(0, 10)}</code>
          </DialogTitle>
          <div className="flex items-center gap-2">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Parent folder`}
              disabled={!path}
              onClick={() => open(path.split("/").slice(0, -1).join("/"))}
            >
              <ArrowUpIcon />
            </Button>
            <code className="min-w-0 flex-1 wrap-anywhere text-sm" dir="ltr">
              {path || "/"}
            </code>
            {markdown ? (
              <Button size="sm" variant="ghost" onClick={() => setSource(!source)}>
                {source ? gt`Read` : gt`Show markdown source`}
              </Button>
            ) : null}
          </div>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-1 flex-col">
          {query.error || (query.data && !file) ? (
            <div className="flex items-center gap-2 text-sm text-error">
              {query.error ?? gt`Checkout unavailable`}
              <Button size="sm" variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
            </div>
          ) : !file ? (
            <span className="text-muted-foreground">{gt`Loading…`}</span>
          ) : (
            <>
              {file.truncated ? (
                <p className="text-xs text-warning">{gt`Preview truncated`}</p>
              ) : null}
              {file.entries ? (
                <div key={path} className="flex min-h-0 flex-col overflow-y-auto">
                  {file.entries.map((child) => {
                    const Icon = child.directory ? FolderIcon : FileIcon;
                    return (
                      <ThreadDetailsControl
                        key={child.name}
                        variant="ghost"
                        onClick={() => open(path ? path + "/" + child.name : child.name)}
                      >
                        <Icon className={child.directory ? "text-info" : "text-muted-foreground"} />
                        <span className="min-w-0 flex-1 truncate text-start" dir="auto">
                          {child.name}
                        </span>
                        {child.directory ? <ChevronRightIcon /> : null}
                      </ThreadDetailsControl>
                    );
                  })}
                </div>
              ) : markdown && !source ? (
                <RenderedMarkdownFind
                  fileKey={JSON.stringify([entry.attachmentId, path])}
                  content={file.content}
                  rowCount={1}
                >
                  <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
                    <div data-markdown-find-row={0}>
                      <ChatMarkdown
                        text={file.content}
                        cwd={undefined}
                        parseRawHtml={false}
                        onReferencePath={(target) => {
                          if (/^(?:[a-z]:|[\\/])/iu.test(target)) return;
                          const parts = path.split("/").slice(0, -1);
                          for (const part of target.split(/[\\/]/u)) {
                            if (!part || part === ".") continue;
                            if (part === "..") {
                              if (!parts.length) return;
                              parts.pop();
                            } else parts.push(part);
                          }
                          open(parts.join("/"));
                        }}
                        className="mx-auto max-w-4xl px-3 py-4"
                      />
                    </div>
                  </div>
                </RenderedMarkdownFind>
              ) : (
                <DiffWorkerPoolProvider>
                  <ReadOnlySourcePreview name={path} text={file.content} />
                </DiffWorkerPoolProvider>
              )}
            </>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function AttachmentActions({
  threadRef,
  entry,
  cwd,
  runScript,
  showActions,
}: Pick<Props, "threadRef" | "runScript" | "showActions"> & {
  entry: ThreadRepositoryAttachment;
  cwd: string;
}) {
  const gt = useGT();
  const { threadId, environmentId } = threadRef;
  const project = useProject(scopeProjectRef(environmentId, entry.projectId));
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const file = useT3ProjectFileState(environmentId, canRun ? cwd : null);
  const scripts = [
    ...(project?.scripts ?? []),
    ...file.scripts.map((script, index) => ({
      ...script,
      id: `attachment-${index}`,
      icon: script.icon ?? "play",
      runOnWorktreeCreate: false,
    })),
  ];
  return (
    <>
      {showActions ? (
        <>
          <GitActionsControl
            target={{ key: entry.attachmentId, cwd, name: entry.name }}
            threadRef={threadRef}
            owner={{ threadId }}
            showChanges={false}
          />
          <ReleaseQueueButton
            environmentId={environmentId}
            threadId={threadId}
            projectId={entry.projectId}
            cwd={cwd}
            panel
          />
        </>
      ) : null}
      {canRun && scripts.length > 0 ? (
        <details className="px-2 py-1 text-xs">
          <summary className="cursor-pointer">{gt`Scripts`}</summary>
          {scripts.map((script) => (
            <div key={script.id} className="my-2 space-y-1">
              <code className="block break-all whitespace-pre-wrap">{script.command}</code>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  runScript(
                    { ...script, autoOpenPreview: false },
                    {
                      cwd,
                      worktreePath: cwd,
                      preferNewTerminal: true,
                      rememberAsLastInvoked: false,
                    },
                  )
                }
              >{gt`Run ${{ name: script.name }}`}</Button>
            </div>
          ))}
        </details>
      ) : null}
    </>
  );
}

function ProjectPicker({
  threadRef,
  projectId,
  attachments,
  change,
  busy,
  close,
}: Pick<Props, "threadRef" | "projectId" | "attachments"> & {
  change: (input: ThreadRepositoryChange) => Promise<void>;
  busy: boolean;
  close: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<ProjectId | null>(null);
  const [reason, setReason] = useState("");
  const needle = foldSearchText(query.trim());
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === threadRef.environmentId &&
      !project.archivedAt &&
      !project.isScratch &&
      project.id !== projectId &&
      !attachments.some((item) => item.projectId === project.id) &&
      foldSearchText(project.title + " " + project.workspaceRoot).includes(needle),
  );
  const selected = projects.find((project) => project.id === selection);
  const attach = (action: "edit" | "reference") => {
    if (selected)
      void change({
        action,
        projectId: selected.id,
        reason:
          reason.trim() ||
          (action === "edit" ? gt`Attached for editing` : gt`Attached for reference`),
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{gt`Attach repository to this thread`}</DialogTitle>
          <Input
            type="search"
            aria-label={gt`Search projects`}
            placeholder={gt`Search projects`}
            value={query}
            onValueChange={setQuery}
            disabled={busy}
          />
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            aria-label={gt`Repository`}
            value={selected?.id ?? ""}
            onValueChange={(id) => setSelection(projects.find((p) => p.id === id)?.id ?? null)}
            disabled={busy}
          >
            {projects.map((project) => (
              <label className="flex items-center gap-2 rounded-lg border p-2" key={project.id}>
                <Radio value={project.id} />
                <span className="min-w-0 text-sm">
                  {project.title}
                  <code className="block break-all text-xs text-muted-foreground">
                    {project.workspaceRoot}
                  </code>
                </span>
              </label>
            ))}
            {!projects.length ? (
              <span className="text-sm text-muted-foreground">{gt`No matching projects`}</span>
            ) : null}
          </RadioGroup>
        </DialogPanel>
        <DialogFooter>
          <div className="flex w-full flex-col gap-3">
            <Input
              value={reason}
              onValueChange={setReason}
              disabled={busy}
              maxLength={320}
              aria-label={gt`Reason`}
              placeholder={gt`Reason (optional)`}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                disabled={!selected || busy}
                variant="outline"
                onClick={() => attach("reference")}
              >{gt`Reference only`}</Button>
              <Button
                disabled={!selected || busy}
                onClick={() => attach("edit")}
              >{gt`Create isolated worktree`}</Button>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ThreadAttachments(props: Props) {
  const { threadRef, attachments, refresh } = props;
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const canRead = useEnvironmentScope(threadRef.environmentId, AuthFilesystemReadScope);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const permitted = useAtomValue(
    filesystemEnvironment.changeThreadRepository.permissionAtom(threadRef.environmentId),
  );
  const submit = useAtomCommand(filesystemEnvironment.changeThreadRepository, {
    reportFailure: false,
  });
  const change = async (input: ThreadRepositoryChange) => {
    if (busy) return;
    setBusy(true);
    const result = await submit({
      environmentId: threadRef.environmentId,
      input: { ...input, threadId: threadRef.threadId },
    });
    setBusy(false);
    refresh();
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not update repositories`,
      });
      return;
    }
    setOpen(false);
    setExpanded(
      result.value.find((entry) => entry.projectId === input.projectId)?.attachmentId ?? null,
    );
  };
  if (!permitted && !attachments.length) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-attached-repositories"
      title={gt`Attached repositories`}
      showHeading={attachments.length > 0}
    >
      {attachments.map((entry) => {
        const active = entry.attachmentId === expanded;
        const Chevron = active ? ChevronDownIcon : ChevronRightIcon;
        const cwd =
          entry.available !== false && entry.threadWorktreePath === props.worktreePath
            ? entry.worktreePath
            : null;
        return (
          <div key={entry.attachmentId} className="flex flex-col">
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              aria-expanded={active}
              onClick={() => setExpanded(active ? null : entry.attachmentId)}
            >
              <Chevron aria-hidden />
              <span className="min-w-0 truncate">{entry.name}</span>
              <span className="ms-auto truncate text-xs text-muted-foreground">
                {entry.worktreePath ? gt`Worktree` : gt`Reference only`}
              </span>
            </ThreadDetailsControl>
            {active ? (
              <div className="flex min-w-0 flex-col ps-4">
                <div className="space-y-1 px-2 py-1 text-xs text-muted-foreground">
                  <p className="break-words">
                    {entry.attachedBy === "agent"
                      ? gt`Agent · ${{ reason: entry.reason }}`
                      : entry.reason}
                  </p>
                  <code className="block break-all">
                    {entry.worktreePath ?? entry.repositoryPath}
                  </code>
                  {entry.branch ? (
                    <code className="block break-all">{gt`Created on ${{ branch: entry.branch }}`}</code>
                  ) : null}
                  <code className="block break-all">{gt`Base ${{ revision: entry.baseline }}`}</code>
                </div>
                {entry.available === false || (!cwd && entry.worktreePath) ? (
                  <span className="px-2 text-xs text-muted-foreground">{gt`Checkout unavailable`}</span>
                ) : null}
                {canRead &&
                props.canBrowseRevisions &&
                entry.available !== false &&
                entry.threadWorktreePath === props.worktreePath ? (
                  <>
                    <ThreadDetailsControl
                      size="sm"
                      variant="ghost"
                      onClick={() => setView(entry.attachmentId)}
                    >
                      <FolderIcon />
                      {gt`Files`}
                    </ThreadDetailsControl>
                    {view === entry.attachmentId ? (
                      <RevisionBrowser
                        key={entry.baseline}
                        threadRef={threadRef}
                        entry={entry}
                        close={() => setView(null)}
                      />
                    ) : null}
                  </>
                ) : null}
                {cwd ? (
                  <AttachmentActions
                    threadRef={threadRef}
                    entry={entry}
                    cwd={cwd}
                    runScript={props.runScript}
                    showActions={props.showActions}
                  />
                ) : null}
                {permitted ? (
                  <ThreadDetailsControl
                    size="sm"
                    variant="ghost"
                    tone="muted"
                    disabled={busy}
                    onClick={() =>
                      void change({
                        action: "detach",
                        attachmentId: entry.attachmentId,
                        projectId: entry.projectId,
                      })
                    }
                  >
                    {entry.worktreePath ? gt`Detach and keep files` : gt`Detach`}
                  </ThreadDetailsControl>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {permitted ? (
        <div className="flex items-center">
          <ThreadDetailsControl
            variant="ghost"
            size="sm"
            tone="muted"
            className="w-auto min-w-0 flex-1"
            disabled={busy}
            onClick={() => {
              refresh();
              setOpen(true);
            }}
          >
            <PlusIcon aria-hidden />
            {gt`Attach repository…`}
          </ThreadDetailsControl>
          <ThreadDetailsControl
            variant="ghost"
            size="sm"
            part="icon"
            aria-label={gt`Refresh repositories`}
            onClick={refresh}
          >
            <RefreshCwIcon aria-hidden />
          </ThreadDetailsControl>
        </div>
      ) : null}
      {open && permitted ? (
        <ProjectPicker {...props} change={change} busy={busy} close={() => setOpen(false)} />
      ) : null}
    </ThreadDetailsSection>
  );
}
