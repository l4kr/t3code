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
  launchRelease,
  unreleasedWork,
  releaseSelection,
  releaseKey,
  withoutReleaseSource,
  featureRevisions,
  projectInstructions,
  unfinishedChange,
} from "@t3tools/client-runtime/release-batch";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthSourceControlWriteScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
  type ProjectId,
  type VcsProjectReleaseCommit,
  type VcsReleaseQueue,
  type VcsReleaseQueueInput,
  type VcsReleaseQueueResult,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  LayersIcon,
  PlusIcon,
  ArrowUpRightIcon,
  RocketIcon,
  GitBranchIcon,
  TagIcon,
  RefreshCwIcon,
  Undo2Icon,
} from "lucide-react";
import { onReleaseQueue } from "../../releaseQueueShortcut";
import { AsyncResult } from "effect/reactivity";
import { useSyncExternalStore, useRef, useState } from "react";
import { newThreadId, newMessageId } from "../../lib/utils";
import { readProject, readThreadShell, useProjects, useThreadShell } from "../../state/entities";
import { useThreadActions } from "../../hooks/useThreadActions";
import { environmentServerConfigsAtom } from "../../state/server";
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
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Spinner } from "../ui/spinner";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { StagedChange } from "./StagedChange";
import { ThreadDetailsControl } from "./ThreadDetailsControl";

interface Props {
  environmentId: EnvironmentId;
  threadId?: ThreadId;
  projectId?: ProjectId;
  title?: string;
  cwd: string;
  panel?: boolean;
  dismiss?: () => void;
  direct?: boolean;
  card?: "stage" | "staged";
  disabled?: boolean;
  onStaged?: (complete: boolean) => void;
}

type Fix = VcsReleaseQueue["staged"][number];

function useThreadStaging(environmentId: EnvironmentId) {
  const { settleThread, unsettleThread } = useThreadActions();
  const change = useAtomCommand(vcsEnvironment.releaseQueue, { reportFailure: false });
  const supported =
    useAtomValue(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .releaseQueueMarks === true;
  const run = async (cwd: string, action: VcsReleaseQueueInput["action"]) => {
    const result = await change({ environmentId, input: { cwd, action } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return result.value.queue.staged;
  };
  const stage = async (cwd: string, threadId: ThreadId, title: string) =>
    (await run(cwd, { kind: "mark", threadId, title })).find((fix) => fix.threadId === threadId);
  const settle = async (threadId: ThreadId) => {
    const settled = await settleThread(scopeThreadRef(environmentId, threadId));
    if (settled._tag === "Failure") throw squashAtomCommandFailure(settled);
  };
  const unstage = async (cwd: string, fix: Fix) => {
    await run(cwd, { kind: "unstage", revision: fix.revision });
    const thread = scopeThreadRef(environmentId, fix.threadId);
    if (!fix.worktree || readThreadShell(thread)?.settledOverride !== "settled") return;
    const unsettled = await unsettleThread(thread);
    if (unsettled._tag === "Failure") throw squashAtomCommandFailure(unsettled);
  };
  return { supported, stage, settle, unstage };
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
    ? (current.mode === "preview" ? gt`Preview` : current.mergeOnly ? gt`Merge` : gt`Ship`) + "…"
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
  const staging = useThreadStaging(environmentId);
  const toggle = async (threadId: ThreadId, fix: Fix | undefined) => {
    inspecting.current = true;
    setOpening(true);
    const failed = await (async () => {
      if (fix) return staging.unstage(cwd, fix);
      await staging.stage(cwd, threadId, props.title ?? cwd);
      props.onStaged?.(true);
    })().then(
      () => null,
      (cause: unknown) => thrownErrorMessage(cause, m) ?? gt`Release queue unavailable`,
    );
    inspecting.current = false;
    setOpening(false);
    if (!failed) return;
    setInspectionError(failed);
    setOpen(true);
  };
  const show = async () => {
    if (inspecting.current) return;
    setInspectionError(null);
    setSnapshot(null);
    if (props.threadId && (held || (staging.supported && props.direct && props.onStaged)))
      return toggle(props.threadId, held);
    if (props.onStaged) {
      inspecting.current = true;
      setOpening(true);
      const result = await change({
        environmentId,
        input: { cwd, action: { kind: "inspect" } },
      });
      const inspection = result._tag === "Success" ? result.value.inspection : null;
      const { threadId } = props;
      const saved =
        props.direct && threadId && result._tag === "Success" && inspection?.files.length
          ? await change({
              environmentId,
              input: {
                cwd,
                action: {
                  kind: "stage",
                  ...inspection,
                  threadId,
                  title: props.title ?? cwd,
                  expected:
                    result.value.queue.staged.find((fix) => fix.threadId === threadId)?.revision ??
                    null,
                },
              },
            })
          : null;
      inspecting.current = false;
      setOpening(false);
      if (saved?._tag === "Success") {
        props.onStaged(true);
        return;
      }
      if (result._tag === "Success") setSnapshot(result.value);
      const failed = saved ?? result;
      if (failed._tag === "Failure")
        setInspectionError(
          thrownErrorMessage(squashAtomCommandFailure(failed), m) ?? gt`Release queue unavailable`,
        );
    }
    setOpen(true);
  };
  const permitted = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(environmentId));
  const releases = useEnvironmentQuery(
    open || props.panel || props.card
      ? vcsEnvironment.projectReleases({ environmentId, input: { cwd } })
      : null,
  );
  const queue = releases.data?.releaseQueue;
  const held = props.threadId
    ? queue?.staged.find((fix) => fix.worktree && fix.threadId === props.threadId)
    : undefined;
  const status = useReleaseStatusLabel(queue, releases.data?.latestReleaseTag);
  if (!permitted) return null;
  const stagedAlready = queue?.staged.some((fix) => fix.threadId === props.threadId);
  const label = held ? gt`Unstage` : gt`Stage`;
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
      {props.dismiss ? null : props.card === "staged" ? (
        <Button
          size="compact"
          variant="outline"
          className="min-w-0 flex-1"
          aria-description={queue?.current ? (status ?? undefined) : undefined}
          onClick={() => setOpen(true)}
        >
          <LayersIcon />
          <span className="truncate">{queue?.current ? status : gt`Staged`}</span>
          {queue?.staged.length ? (
            <>
              {" "}
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {queue.staged.length}
              </span>
            </>
          ) : null}
        </Button>
      ) : props.card === "stage" ? (
        <Button
          size="compact"
          variant="outline"
          className="min-w-0 flex-1"
          disabled={
            opening || (held ? queue?.current?.revisions.includes(held.revision) : props.disabled)
          }
          onClick={() => void show()}
        >
          {opening ? <Spinner /> : held ? <Undo2Icon /> : <PlusIcon />}
          <span className="truncate">{stagedAlready && !held ? gt`Stage again` : label}</span>
        </Button>
      ) : props.panel ? (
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
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{gt`Staged`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              {queue ? (
                <QueueContent
                  {...props}
                  targetRef={releases.data?.targetRef ?? null}
                  releaseTag={releases.data?.latestReleaseTag ?? null}
                  unreleased={unreleasedWork(releases.data)}
                  merged={releases.data?.commits ?? []}
                  mergedCount={releases.data?.unshippedCount ?? 0}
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

function useReleaseThread({
  environmentId,
  threadId,
  projectId,
  title,
}: Pick<Props, "environmentId" | "threadId" | "projectId" | "title">) {
  const selected = useThreadShell(threadId ? scopeThreadRef(environmentId, threadId) : null);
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
  return { selected, thread, settings };
}

function QueueContent({
  environmentId,
  cwd,
  card,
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
  unreleased,
  merged,
  mergedCount,
}: Props & {
  merged: readonly VcsProjectReleaseCommit[];
  mergedCount: number;
  unreleased: ReturnType<typeof unreleasedWork>;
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
  const { selected, thread, settings } = useReleaseThread({
    environmentId,
    ...(selectedId ? { threadId: selectedId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(title ? { title } : {}),
  });
  const canLaunch = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const staging = useThreadStaging(environmentId);
  const configs = useAtomValue(environmentServerConfigsAtom);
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
    queue.staged.map((item) => releaseKey({ environmentId, cwd }, item)),
  );
  const [target, setTarget] = useState("");
  const [selectTarget, setSelectTarget] = useState(false);
  const [expected, setExpected] = useState<string | null>(
    initial?.queue.staged.find((item) => item.threadId === threadId)?.revision ?? null,
  );
  const previous = queue.staged.find((fix) => fix.threadId === threadId);
  const task = queue.current;
  const whole =
    staging.supported &&
    !!selected?.worktreePath &&
    projects.every((project) => project.workspaceRoot !== cwd);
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
        ...included.filter((key) => !previous || key !== releaseKey(primary, previous)),
        releaseKey(primary, staged),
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
    setIncluded([...included, ...other.staged.map((item) => releaseKey(added, item))]);
  };
  const instructionsFor = (id: ProjectId) =>
    projectInstructions({ ...primary, projectId: id }, projects, (host) =>
      host === environmentId ? settings : configs.get(host)?.settings,
    );
  const prepare = async (mode: "ship" | "merge" | "preview", reuse = false) => {
    if (!thread || !canLaunch || !selections.length) return;
    const project = readProject(scopeProjectRef(environmentId, projectId ?? thread.projectId));
    if (!project) throw new Error(gt`Release queue unavailable`);
    const unfinished = unfinishedChange(selections, (host, threadId) =>
      readThreadShell(scopeThreadRef(host, threadId)),
    );
    if (unfinished) throw new Error(unfinished + " · " + gt`Working`);
    const id = newThreadId();
    const label = mode === "ship" ? gt`Ship` : mode === "merge" ? gt`Merge` : gt`Preview`;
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
        : selections.map(({ environmentId, cwd, revisions, fixes }) => ({
            environmentId,
            cwd,
            revisions,
            fixes,
          })),
      change: (repository, action) => run(action, repository),
      launch,
      instructions: instructionsFor(project.id),
    });
    if (dialogContent.current) close();
  };
  const releaseMerged = async () => {
    if (!thread || !canLaunch || !unreleased) return;
    const project = readProject(scopeProjectRef(environmentId, projectId ?? thread.projectId));
    if (!project) throw new Error(gt`Release queue unavailable`);
    await launchRelease({
      ...unreleased,
      thread,
      id: newThreadId(),
      messageId: newMessageId(),
      title: gt`Ship`,
      workspaceRoot: project.workspaceRoot,
      projectId: project.id,
      launch,
      instructions: instructionsFor(project.id)(primary),
    });
    if (dialogContent.current) close();
  };
  const count = selections.reduce((sum, item) => sum + item.revisions.length, 0);
  const onlyMerged = !!unreleased && !queue.staged.length && !extra.length && !task;
  const blocked =
    busy ||
    missingDependency ||
    !thread ||
    !canLaunch ||
    !!task ||
    !selections.some((item) => item.queue === queue);
  return (
    <div ref={dialogContent} className="space-y-4 text-sm">
      {card === "staged" ? null : (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">
            {title ?? thread?.title ?? cwd}
          </span>
          {threadId && changed && !previous?.worktree ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || (whole && !!selected?.source.activeRunId)}
              onClick={() =>
                void execute(async () => {
                  if (!whole) return inspect();
                  const fix = await staging.stage(cwd, threadId, title ?? thread?.title ?? cwd);
                  if (fix) setIncluded([...included, releaseKey(primary, fix)]);
                  if (selected?.worktreePath === cwd) await staging.settle(threadId);
                })
              }
            >
              {whole ? gt`Stage` : gt`Inspect files`}
            </Button>
          ) : null}
        </div>
      )}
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
          {sources.length > 1 ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">
                {String(i + 1) + ". " + label(source.environmentId) + " · " + source.cwd}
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
          ) : null}
          <ul>
            {source.queue.staged.map((fix) => (
              <StagedChange
                key={fix.revision}
                repository={source}
                fix={fix}
                prerequisites={source.queue.staged
                  .filter((item) => fix.dependencies?.includes(item.revision))
                  .map((item) => item.title)}
                leading={
                  <Checkbox
                    aria-label={fix.title}
                    disabled={busy || !!task}
                    checked={included.includes(releaseKey(source, fix))}
                    onCheckedChange={(v) =>
                      setIncluded(
                        v
                          ? [...included, releaseKey(source, fix)]
                          : included.filter((x) => x !== releaseKey(source, fix)),
                      )
                    }
                  />
                }
                actions={
                  <>
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Open thread`}
                      onClick={() => openThread(fix.threadId, source.environmentId)}
                    >
                      <ArrowUpRightIcon />
                    </Button>
                    {source === primary ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={
                          busy ||
                          task?.revisions.includes(fix.revision) ||
                          source.queue.staged.some(
                            (child) =>
                              !child.worktree && child.dependencies?.includes(fix.revision),
                          )
                        }
                        onClick={() =>
                          void execute(async () => {
                            await staging.unstage(cwd, fix);
                            setIncluded(included.filter((key) => key !== releaseKey(source, fix)));
                          })
                        }
                      >{gt`Unstage`}</Button>
                    ) : null}
                  </>
                }
              />
            ))}
          </ul>
          {!source.queue.staged.length ? (
            <div className="py-2 text-xs text-muted-foreground">{gt`No staged changes`}</div>
          ) : null}
        </div>
      ))}
      {unreleased && merged.length ? (
        <div className="border-t pt-3">
          <div className="text-xs text-muted-foreground">
            {gt`Merged`} <span className="tabular-nums">{mergedCount}</span>
          </div>
          <ul className="max-h-40 overflow-y-auto">
            {merged.map((commit) => (
              <li key={commit.sha} className="flex h-7 min-w-0 items-center gap-2 px-1.5">
                <PullRequestGlyph.merged className="size-3.5 shrink-0 text-merged-foreground" />
                <span className="min-w-0 flex-1 truncate" dir="auto">
                  {commit.subject}
                </span>
                <code className="text-xs text-muted-foreground">{commit.shortSha}</code>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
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
                source.queue.staged.map((fix) => releaseKey(source, fix)),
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
            repo.queue.staged.some((item) => !related.includes(releaseKey(repo, item))),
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
        <Button
          size="sm"
          variant="outline"
          disabled={blocked}
          onClick={() => void execute(() => prepare("merge"))}
        >
          <PullRequestGlyph.merged />
          {count ? gt`Merge ${{ count }}` : gt`Merge`}
        </Button>
        <Button
          size="sm"
          disabled={onlyMerged ? busy || !thread || !canLaunch : blocked}
          onClick={() => void execute(() => (onlyMerged ? releaseMerged() : prepare("ship")))}
        >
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
        <details className="border-t pt-3">
          <summary className="cursor-pointer text-xs text-muted-foreground">{gt`History`}</summary>
          <div className="divide-y">
            {queue.history.map((item) => (
              <div key={item.revision} className="py-2">
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => openThread(item.threadId, item.owner)}
                  >
                    {item.mode === "preview" ? gt`Preview` : item.mergeOnly ? gt`Merge` : gt`Ship`}{" "}
                    · {item.target} {item.result?.slice(0, 8) ?? gt`Unconfirmed`}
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
        </details>
      ) : null}
    </div>
  );
}
