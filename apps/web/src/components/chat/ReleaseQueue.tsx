import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  hasReleaseChanges,
  retryRelease,
  orderedReleaseSources,
  releaseFirst,
  launchReleaseBatch,
  releaseSelection,
  releaseKey,
  withoutReleaseSource,
  featureRevisions,
} from "@t3tools/client-runtime/release-batch";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
  type ProjectId,
  type VcsReleaseQueue,
  type VcsReleaseQueueInput,
  type VcsReleaseQueueResult,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  LayersIcon,
  ArrowUpRightIcon,
  RocketIcon,
  GitBranchIcon,
  TagIcon,
  RefreshCwIcon,
} from "lucide-react";
import { onReleaseQueue } from "../../releaseQueueShortcut";
import { AsyncResult } from "effect/reactivity";
import { useSyncExternalStore, useRef, useState } from "react";
import { newThreadId, newMessageId } from "../../lib/utils";
import { readProject, useProjects, useThreadShell } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "../../state/query";
import { useEnvironments, useEnvironmentProviders } from "../../state/environments";
import { getDefaultProviderInstanceModel } from "../../providerInstances";
import { useEnvironmentIdentities } from "../../state/environments";
import { useEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { vcsEnvironment } from "../../state/vcs";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

interface Props {
  environmentId: EnvironmentId;
  threadId?: ThreadId;
  projectId?: ProjectId;
  title?: string;
  cwd: string;
  panel?: boolean;
  dismiss?: () => void;
  onStaged?: (complete: boolean) => void;
}

export function ReleaseQueueLauncher({
  environmentId,
  threadId,
  cwd,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  cwd: string | null;
}) {
  return cwd ? (
    <QueueShortcut
      key={environmentId + threadId + cwd}
      environmentId={environmentId}
      threadId={threadId}
      cwd={cwd}
    />
  ) : null;
}
function createShortcutStore({ environmentId, threadId }: Props) {
  let visible = false;
  const subscribers = new Set<() => void>();
  return {
    getSnapshot: () => visible,
    subscribe: (notify: () => void) => {
      subscribers.add(notify);
      const off = onReleaseQueue((target) => {
        if (target && (target.environmentId !== environmentId || target.threadId !== threadId))
          return false;
        visible = true;
        notify();
        return true;
      });
      return () => {
        subscribers.delete(notify);
        off();
      };
    },
    dismiss: () => {
      visible = false;
      for (const listener of subscribers) listener();
    },
  };
}
function QueueShortcut({ environmentId, threadId, cwd }: Props) {
  const permitted = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(environmentId));
  const [store] = useState(() =>
    createShortcutStore({ environmentId, ...(threadId ? { threadId } : {}), cwd }),
  );
  const visible = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return visible && permitted && threadId ? (
    <ReleaseQueueButton
      dismiss={store.dismiss}
      environmentId={environmentId}
      threadId={threadId}
      cwd={cwd}
    />
  ) : null;
}
export function useReleaseStatusLabel(
  queue: VcsReleaseQueue | undefined,
  tag: string | null | undefined,
) {
  const gt = useGT();
  const current = queue?.current;
  const previous = queue?.history[0];
  return current
    ? (current.mode === "preview" ? gt`Preview` : gt`Ship`) + "…"
    : previous && !previous.result
      ? gt`Unconfirmed`
      : previous?.mode === "preview"
        ? gt`Preview` + " · " + previous.result?.slice(0, 8)
        : (tag ?? previous?.result?.slice(0, 8) ?? null);
}

export function ReleaseQueueButton(props: Props) {
  return (
    <ReleaseQueueTarget
      key={JSON.stringify([props.environmentId, props.cwd, props.threadId, props.projectId])}
      {...props}
    />
  );
}

function ReleaseQueueTarget(props: Props) {
  const gt = useGT();
  const m = useMessages();
  const [open, setVisible] = useState(!!props.dismiss);
  const setOpen = (next: boolean) => {
    setVisible(next);
    if (!next) props.dismiss?.();
  };
  const { environmentId, cwd } = props;
  const [snapshot, setSnapshot] = useState<VcsReleaseQueueResult | null>(null);
  const [opening, setOpening] = useState(false);
  const [inspectionError, setInspectionError] = useState<string | null>(null);
  const inspecting = useRef(false);
  const change = useAtomCommand(vcsEnvironment.releaseQueue, { reportFailure: false });
  const show = async () => {
    if (inspecting.current) return;
    setInspectionError(null);
    setSnapshot(null);
    if (props.onStaged) {
      inspecting.current = true;
      setOpening(true);
      const result = await change({
        environmentId,
        input: { cwd, action: { kind: "inspect" } },
      }).finally(() => {
        inspecting.current = false;
        setOpening(false);
      });
      if (result._tag === "Success") setSnapshot(result.value);
      else
        setInspectionError(
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`Release queue unavailable`,
        );
    }
    setOpen(true);
  };
  const permitted = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(environmentId));
  const releases = useEnvironmentQuery(
    open || props.panel ? vcsEnvironment.projectReleases({ environmentId, input: { cwd } }) : null,
  );
  const queue = releases.data?.releaseQueue;
  const status = useReleaseStatusLabel(queue, releases.data?.latestReleaseTag);
  if (!permitted) return null;
  const content = (
    <>
      {opening ? <Spinner /> : <LayersIcon />}
      {props.projectId ? (props.panel ? gt`Release queue` : null) : gt`Stage`}
      {props.panel ? (
        <span className="ms-auto flex min-w-0 items-center gap-2 text-muted-foreground tabular-nums">
          <span className="truncate">{status}</span>
          {queue?.staged.length ? <span>{queue.staged.length}</span> : null}
        </span>
      ) : null}
    </>
  );
  return (
    <>
      {props.dismiss ? null : props.panel ? (
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          aria-label={props.projectId ? gt`Release queue` : gt`Stage`}
          aria-description={[
            status,
            queue?.staged.length ? gt`Staged` + " " + queue.staged.length : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          onClick={() => setOpen(true)}
        >
          {content}
        </ThreadDetailsControl>
      ) : (
        <Button
          size={props.projectId ? "icon-xs" : "xs"}
          variant="ghost"
          aria-label={props.projectId ? gt`Release queue` : gt`Stage`}
          disabled={opening}
          onClick={() => void show()}
        >
          {content}
        </Button>
      )}
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>{gt`Release queue`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              {queue ? (
                <QueueContent
                  {...props}
                  targetRef={releases.data?.targetRef ?? null}
                  releaseTag={releases.data?.latestReleaseTag ?? null}
                  initial={snapshot}
                  inspectionError={inspectionError}
                  queue={queue}
                  close={() => setOpen(false)}
                />
              ) : (
                (releases.error ??
                (releases.isPending ? gt`Loading…` : gt`Release queue unavailable`))
              )}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

type Source = { environmentId: EnvironmentId; cwd: string; queue: VcsReleaseQueue };
type Action = VcsReleaseQueueInput["action"];

function QueueContent({
  environmentId,
  cwd,
  threadId,
  projectId,
  title,
  onStaged,
  close,
  initial,
  inspectionError,
  queue,
  targetRef,
  releaseTag,
}: Props & {
  targetRef: string | null;
  releaseTag: string | null;
  initial: VcsReleaseQueueResult | null;
  inspectionError: string | null;
  queue: VcsReleaseQueue;
  close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const hosts = useEnvironmentIdentities();
  const entitled = useEnvironmentsWithScope(hosts, AuthSourceControlWriteScope);
  const label = (id: EnvironmentId) => hosts.find((item) => item.environmentId === id)?.label ?? id;
  const projects = useProjects().filter(
    (project) => entitled.has(project.environmentId) && !project.isScratch,
  );
  const changed = useEnvironmentQuerySelector(
    threadId ? vcsEnvironment.status({ environmentId, input: { cwd } }) : null,
    (result) => hasReleaseChanges(AsyncResult.getOrElse(result, () => null)),
  );
  const selectedId = threadId ?? queue.staged[0]?.threadId;
  const selected = useThreadShell(selectedId ? scopeThreadRef(environmentId, selectedId) : null);
  const { environments } = useEnvironments();
  const settings = environments.find((entry) => entry.environmentId === environmentId)?.serverConfig
    ?.settings;
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const instanceId = providers.find((entry) => entry.auth.status !== "unauthenticated")?.instanceId;
  const model = instanceId ? getDefaultProviderInstanceModel(providers, instanceId) : null;
  const modelSelection =
    settings?.defaultModelSelection ?? (instanceId && model ? { instanceId, model } : null);
  const thread =
    selected ??
    (projectId && modelSelection && settings
      ? {
          projectId,
          environmentId,
          modelSelection,
          runtimeMode: settings.defaultRuntimeMode,
          title,
        }
      : null);
  const canLaunch = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const change = useAtomCommand(vcsEnvironment.releaseQueue, { reportFailure: false });
  const read = useAtomCommand(vcsEnvironment.refreshProjectReleases, { reportFailure: false });
  const canFetch = useAtomValue(vcsEnvironment.fetchProjectReleases.permissionAtom(environmentId));
  const refresh = useAtomCommand(vcsEnvironment.fetchProjectReleases, { reportFailure: false });
  const launch = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const dialogContent = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(inspectionError);
  const [inspection, setInspection] = useState<VcsReleaseQueueResult["inspection"]>(
    initial?.inspection ?? null,
  );
  const [files, setFiles] = useState<string[]>(() => [...(initial?.inspection?.files ?? [])]);
  const [extra, setExtra] = useState<Source[]>([]);
  const [included, setIncluded] = useState(() =>
    queue.staged.map((item) => releaseKey({ environmentId, cwd }, item.revision)),
  );
  const [target, setTarget] = useState("");
  const [selectTarget, setSelectTarget] = useState(false);
  const [expected, setExpected] = useState<string | null>(
    initial?.queue.staged.find((item) => item.threadId === threadId)?.revision ?? null,
  );
  const previous = queue.staged.find((fix) => fix.threadId === threadId);
  const task = queue.current;
  const currentThread = useThreadShell(
    task ? scopeThreadRef(task.owner ?? environmentId, task.threadId) : null,
  );
  const primary = { environmentId, cwd, queue };
  const [priority, setPriority] = useState<string[]>([]);
  const sources = orderedReleaseSources([primary, ...extra], priority);
  const repositories = projects.filter(
    (project) =>
      (project.id !== (projectId ?? thread?.projectId) ||
        project.environmentId !== environmentId) &&
      !sources.some(
        (source) =>
          source.environmentId === project.environmentId && source.cwd === project.workspaceRoot,
      ),
  );
  const canReadFolders = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const folders = useEnvironmentQuery(
    canReadFolders && threadId && selected?.worktreePath && previous && !task
      ? filesystemEnvironment.taskFolder({
          environmentId,
          input: { threadId, worktreePath: selected.worktreePath },
        })
      : null,
  );
  const attached = repositories.filter(
    (project) =>
      project.environmentId === environmentId &&
      threadId &&
      selected &&
      (selected.projectId === project.id ||
        folders.data?.attachments?.some(
          (entry) =>
            entry.projectId === project.id &&
            entry.threadWorktreePath === selected.worktreePath &&
            entry.worktreePath &&
            entry.available !== false,
        )),
  );
  const selections = releaseSelection(sources, included);
  const related = threadId ? featureRevisions(sources, environmentId, threadId) : [];
  const missingDependency = selections.some((selection) =>
    selection.queue.staged.some(
      (fix) =>
        selection.revisions.includes(fix.revision) &&
        fix.dependencies?.some((id) => !selection.revisions.includes(id)),
    ),
  );
  const run = async (action: Action, source: Pick<Source, "cwd" | "environmentId"> = primary) => {
    const result = await change({
      environmentId: source.environmentId,
      input: { cwd: source.cwd, action },
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value;
  };
  const execute = async (fn: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    await fn()
      .catch((cause: unknown) =>
        setError(thrownErrorMessage(cause, m) ?? gt`Release queue unavailable`),
      )
      .finally(() => {
        working.current = false;
        setBusy(false);
      });
  };
  const openThread = (id: ThreadId, host = environmentId) => {
    close();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(host, id)),
    });
  };
  const inspect = async () => {
    const result = await run({ kind: "inspect" });
    setInspection(result.inspection);
    setExpected(result.queue.staged.find((fix) => fix.threadId === threadId)?.revision ?? null);
    setFiles([...(result.inspection?.files ?? [])]);
  };
  const stage = async () => {
    if (!inspection || !threadId) return;
    const saved = await run({
      kind: "stage",
      ...inspection,
      threadId,
      title: title ?? thread?.title ?? cwd,
      expected,
      files,
    });
    const staged = saved.queue.staged.find((item) => item.threadId === threadId);
    if (staged)
      setIncluded([
        ...included.filter((key) => !expected || key !== releaseKey(primary, expected)),
        releaseKey(primary, staged.revision),
      ]);
    setInspection(null);
    if (staged && onStaged && dialogContent.current) {
      close();
      onStaged(files.length === inspection.files.length);
    }
  };
  const readQueue = async (root: string, host: EnvironmentId) => {
    const result = await read({ environmentId: host, input: { cwd: root } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value.releaseQueue;
  };
  const selectFeature = async () => {
    if (!threadId) return;
    const additions: Source[] = [];
    for (const project of attached) {
      const other = await readQueue(project.workspaceRoot, environmentId);
      if (!other) throw new Error(project.title + " · " + gt`Release queue unavailable`);
      if (!other.staged.some((item) => item.threadId === threadId)) continue;
      if (other.current) throw new Error(project.title + " · " + gt`Release in progress`);
      additions.push({ environmentId, cwd: project.workspaceRoot, queue: other });
    }
    setExtra([...extra, ...additions]);
    setIncluded(featureRevisions([...sources, ...additions], environmentId, threadId));
  };
  const attach = async (root: string, host: EnvironmentId) => {
    const other = await readQueue(root, host);
    if (!other?.staged.length) throw new Error(gt`No staged changes`);
    if (other.current) throw new Error(gt`Release in progress`);
    const added = { environmentId: host, cwd: root, queue: other };
    setExtra([...extra, added]);
    setIncluded([...included, ...other.staged.map((item) => releaseKey(added, item.revision))]);
  };
  const prepare = async (mode: "ship" | "preview", reuse = false) => {
    if (!thread || !canLaunch || !selections.length) return;
    const project = readProject(scopeProjectRef(environmentId, projectId ?? thread.projectId));
    if (!project) throw new Error(gt`Release queue unavailable`);
    const id = newThreadId();
    const label = mode === "ship" ? gt`Ship` : gt`Preview`;
    await launchReleaseBatch({
      thread,
      id,
      messageId: newMessageId(),
      mode,
      title: label,
      target,
      workspaceRoot: project.workspaceRoot,
      projectId: project.id,
      targets: reuse
        ? selections
        : selections.map(({ environmentId, cwd, revisions }) => ({
            environmentId,
            cwd,
            revisions,
          })),
      change: (repository, action) => run(action, repository),
      launch,
    });
    if (dialogContent.current) close();
  };
  const blocked =
    busy ||
    missingDependency ||
    !thread ||
    !canLaunch ||
    !!task ||
    !selections.some((item) => item.queue === queue);
  return (
    <div ref={dialogContent} className="space-y-4 text-sm">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{title ?? thread?.title ?? cwd}</span>
        {threadId && changed ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void execute(inspect)}
          >{gt`Inspect files`}</Button>
        ) : null}
      </div>
      {targetRef ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1">
            <GitBranchIcon className="size-3.5 shrink-0" />
            <span className="truncate">{targetRef}</span>
            {queue.targetHead ? <code>{queue.targetHead.slice(0, 8)}</code> : null}
          </span>
          {releaseTag ? (
            <span className="flex min-w-0 items-center gap-1">
              <TagIcon className="size-3.5 shrink-0" />
              <span className="truncate">{releaseTag}</span>
            </span>
          ) : null}
          {canFetch ? (
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`Fetch merges and releases`}
              onClick={() =>
                void execute(async () => {
                  const result = await refresh({ environmentId, input: { cwd } });
                  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
                })
              }
            >
              <RefreshCwIcon />
            </Button>
          ) : null}
        </div>
      ) : null}
      {inspection ? (
        <div className="space-y-2">
          <div className="max-h-56 overflow-y-auto">
            {inspection.files.length === 0
              ? gt`No changes`
              : inspection.files.map((file) => (
                  <label key={file} className="flex min-h-7 items-center gap-2">
                    <Checkbox
                      aria-label={file}
                      checked={files.includes(file)}
                      disabled={busy}
                      onCheckedChange={(v) =>
                        setFiles(v ? [...files, file] : files.filter((f) => f !== file))
                      }
                    />
                    <span className="break-all font-mono text-xs">{file}</span>
                  </label>
                ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <code className="text-xs text-muted-foreground">
              {inspection.base.slice(0, 8)} → {inspection.tree.slice(0, 8)}
            </code>
            <Button
              size="sm"
              disabled={busy || !files.length || expected !== (previous?.revision ?? null)}
              onClick={() => void execute(stage)}
            >
              {previous ? gt`Replace staged change` : gt`Stage for release`}
            </Button>
          </div>
        </div>
      ) : null}
      {sources.map((source, i) => (
        <div key={source.environmentId + source.cwd} className="border-t pt-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {sources.length > 1
                ? String(i + 1) + ". " + label(source.environmentId) + " · " + source.cwd
                : gt`Staged`}
            </span>
            {i > 0 ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => setPriority(releaseFirst(source, priority))}
              >{gt`Deploy first`}</Button>
            ) : null}
            {source !== primary ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setExtra(extra.filter((row) => row !== source));
                  setIncluded(withoutReleaseSource(included, source));
                }}
              >{gt`Remove`}</Button>
            ) : null}
          </div>
          {source.queue.staged.map((fix) => (
            <div key={fix.revision} className="flex items-center gap-2 py-1">
              <Checkbox
                aria-label={fix.title}
                disabled={busy || !!task}
                checked={included.includes(releaseKey(source, fix.revision))}
                onCheckedChange={(v) =>
                  setIncluded(
                    v
                      ? [...included, releaseKey(source, fix.revision)]
                      : included.filter((x) => x !== releaseKey(source, fix.revision)),
                  )
                }
              />
              <div className="min-w-0 flex-1">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => openThread(fix.threadId, source.environmentId)}
                >
                  <span className="max-w-52 truncate">{fix.title}</span>
                  <ArrowUpRightIcon />
                </Button>
                {source.queue.staged
                  .filter((prerequisite) => fix.dependencies?.includes(prerequisite.revision))
                  .map((prerequisite) => (
                    <div
                      key={prerequisite.revision}
                      className="truncate text-xs text-muted-foreground"
                    >
                      ↳ {prerequisite.title}
                    </div>
                  ))}
              </div>
              <code className="text-xs text-muted-foreground">
                {fix.base.slice(0, 7)} → {fix.revision.slice(0, 8)}
              </code>
              {source === primary ? (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={
                    busy ||
                    task?.revisions.includes(fix.revision) ||
                    source.queue.staged.some((child) => child.dependencies?.includes(fix.revision))
                  }
                  onClick={() =>
                    void execute(async () => {
                      await run({ kind: "unstage", revision: fix.revision });
                      setIncluded(
                        included.filter((key) => key !== releaseKey(source, fix.revision)),
                      );
                    })
                  }
                >{gt`Unstage`}</Button>
              ) : null}
            </div>
          ))}
          {!source.queue.staged.length ? (
            <div className="py-2 text-xs text-muted-foreground">{gt`No staged changes`}</div>
          ) : null}
        </div>
      ))}
      {task ? (
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => openThread(task.threadId, task.owner)}>
            {currentThread?.title ?? gt`Release in progress`}
            <ArrowUpRightIcon />
          </Button>
          {canLaunch && currentThread && !currentThread.source.activeRunId ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void execute(async () => {
                  await retryRelease({
                    thread: currentThread,
                    batch: task,
                    messageId: newMessageId(),
                    launch,
                    read: () => readQueue(cwd, environmentId),
                  });
                  close();
                })
              }
            >{gt`Retry`}</Button>
          ) : null}
          {!currentThread?.source.activeRunId ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() =>
                void execute(async () => {
                  await run({ kind: "release", revision: task.revision });
                })
              }
            >{gt`Release lock`}</Button>
          ) : null}
        </div>
      ) : null}
      {included.length && !selections.length && !task ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() =>
            setIncluded(
              sources.flatMap((source) =>
                source.queue.staged.map((fix) => releaseKey(source, fix.revision)),
              ),
            )
          }
        >
          {gt`Refresh`} · {gt`Staged`}
        </Button>
      ) : null}
      {selectTarget ? (
        <Input
          placeholder={gt`Device, simulator or test URL`}
          value={target}
          onChange={(event) => setTarget(event.currentTarget.value)}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {related.length &&
        (attached.length ||
          sources.some((repo) =>
            repo.queue.staged.some((item) => !related.includes(releaseKey(repo, item.revision))),
          )) ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || !!task}
            onClick={() => void execute(selectFeature)}
          >{gt`Only this feature`}</Button>
        ) : null}
        {repositories.length ? (
          <div className="me-auto">
            <Menu>
              <MenuTrigger
                render={<Button variant="ghost" size="sm" disabled={busy || !!task} />}
              >{gt`Add repository`}</MenuTrigger>
              <MenuPopup>
                {repositories.map((project) => (
                  <MenuItem
                    key={project.environmentId + project.id}
                    onClick={() =>
                      void execute(() => attach(project.workspaceRoot, project.environmentId))
                    }
                  >
                    {label(project.environmentId)} · {project.title}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          </div>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={blocked || (selectTarget && !target.trim())}
          onClick={() =>
            selectTarget ? void execute(() => prepare("preview")) : setSelectTarget(true)
          }
        >{gt`Preview`}</Button>
        {selections.length > 0 && selections.every((item) => item.preview) ? (
          <Button
            size="sm"
            variant="outline"
            disabled={blocked}
            onClick={() => void execute(() => prepare("ship", true))}
          >{gt`Ship preview`}</Button>
        ) : null}
        <Button size="sm" disabled={blocked} onClick={() => void execute(() => prepare("ship"))}>
          <RocketIcon />
          {gt`Ship`}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {queue.history.length ? (
        <div className="divide-y border-t">
          {queue.history.map((item) => (
            <div key={item.revision} className="py-2">
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => openThread(item.threadId, item.owner)}
                >
                  {item.mode === "ship" ? gt`Ship` : gt`Preview`} · {item.target}{" "}
                  {item.result?.slice(0, 8) ?? gt`Unconfirmed`}
                  <ArrowUpRightIcon />
                </Button>
                {item.part ? (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {item.part.index + 1}/{item.part.total}
                  </span>
                ) : null}
                {item.mode === "preview" && queue.targetHead && queue.targetHead !== item.base ? (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    {gt`Git`}{" "}
                    <code>
                      {item.base.slice(0, 8)} → {queue.targetHead.slice(0, 8)}
                    </code>
                  </span>
                ) : null}
              </div>
              {item.proof ? (
                <div className="space-y-1 px-2 pt-1 text-xs">
                  <div className="font-medium text-muted-foreground">{gt`Agent report`}</div>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
                    {[
                      [gt`Checks`, item.proof.checks],
                      [item.mode === "preview" ? gt`Preview` : gt`Publish`, item.proof.delivery],
                      [gt`Install`, item.proof.deployed],
                      [gt`Running`, item.proof.running],
                      [gt({ context: "verb, opens a running device" })`Open`, item.proof.open],
                      [gt`Stop`, item.proof.stop],
                      [
                        gt({ context: "fixes left out of a release" })`Held`,
                        item.proof.held
                          ?.map(
                            (revision) =>
                              queue.staged.find((fix) => fix.revision === revision)?.title ??
                              revision.slice(0, 8),
                          )
                          .join(", "),
                      ],
                    ].map(([label, value]) =>
                      value ? (
                        <div key={label} className="contents">
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="select-text wrap-anywhere">
                            {/^https?:\/\/\S+$/.test(value) ? (
                              <a
                                href={value}
                                target="_blank"
                                rel="noreferrer"
                                className="underline underline-offset-2"
                              >
                                {value}
                              </a>
                            ) : (
                              value
                            )}
                          </dd>
                        </div>
                      ) : null,
                    )}
                  </dl>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
