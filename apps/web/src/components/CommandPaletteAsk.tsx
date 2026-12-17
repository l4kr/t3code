import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { threadContextRecord } from "@t3tools/shared/composerContextReferences";
import { askThreadId } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Link } from "@tanstack/react-router";
import {
  CpuIcon,
  ArrowLeftIcon,
  HistoryIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useCommandPaletteStore, dispatchCommandPalette } from "~/commandPaletteStore";
import { isMacPlatform, newMessageId, randomUUID } from "~/lib/utils";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
} from "~/providerInstances";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useQuietThreadShell } from "~/state/entities";
import { machineActivityEnvironment } from "~/state/machineActivity";
import { useEnvironmentQuery } from "~/state/query";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadShells, threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { askNeedsAttention, askTurn, type PaletteFileTarget } from "./CommandPaletteAsk.logic";
import { MachineQueue } from "./sidebar/MachineQueue";
import { machineReadout } from "@t3tools/client-runtime/state/machineActivity";
import { Popover, PopoverTrigger, PopoverPopup } from "./ui/popover";
import { Button, InlineButton } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { useProjectFileQuery } from "./files/projectFilesQueryState";

const ThreadPane = lazy(() => import("./workflows/WorkflowThreadPane"));
const SourcePreview = lazy(() => import("./files/ReadOnlySourcePreview"));

export type PaletteDetail =
  | { kind: "history"; query: string }
  | { kind: "conversation"; threadRef: ScopedThreadRef }
  | { kind: "file"; target: PaletteFileTarget; path: string; query: string };

function useAskDestination() {
  const { environments } = useEnvironments();
  const providers = useEnvironmentProviders();
  const machines = environments.filter(
    (entry) => availableScratchWorkspaceRoot(entry.connection.phase, entry.serverConfig) !== null,
  );
  const [selectedMachine, selectMachine] = useState<EnvironmentId | null>(() =>
    machines.length === 1 ? machines[0]!.environmentId : null,
  );
  const machine = machines.find((entry) => entry.environmentId === selectedMachine);
  const canOperate = useEnvironmentScope(
    machine?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const settings = machine?.serverConfig?.settings;
  const snapshots = machine ? (providers.get(machine.environmentId) ?? []) : [];
  const choices = settings
    ? applyProviderInstanceSettings(deriveProviderInstanceEntries(snapshots), settings, null)
        .filter(
          (entry) =>
            isProviderInstancePickerReady(entry) &&
            entry.snapshot.auth.status !== "unauthenticated",
        )
        .flatMap((entry) => {
          const instanceId = entry.instanceId;
          const configured = settings.defaultModelSelection;
          const model = getDefaultProviderInstanceModel(snapshots, instanceId);
          const selection =
            configured?.instanceId === instanceId
              ? configured
              : model
                ? { instanceId, model }
                : null;
          return selection ? [{ label: entry.displayName, selection }] : [];
        })
    : [];
  const [picked, setPicked] = useState<string | null>(null);
  const choice =
    picked === null
      ? (choices.find(
          (entry) => entry.selection.instanceId === settings?.defaultModelSelection?.instanceId,
        ) ?? choices[0])
      : choices.find((entry) => entry.selection.instanceId === picked);
  return { machines, machine, canOperate, choices, choice, setPicked, selectMachine };
}

export function usePaletteAsk(
  query: string,
  show: (detail: PaletteDetail) => void,
  active: { environmentId: EnvironmentId; id: ThreadId; title: string } | null,
) {
  const gt = useGT();
  const m = useMessages();
  const { machines, machine, canOperate, choices, choice, setPicked, selectMachine } =
    useAskDestination();
  const openScratch = useOrchestrationCommand(projectEnvironment.openScratch, {
    reportFailure: false,
  });
  const start = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const attention = useAtomValue(environmentThreadShells.askThreadShellsAtom, (threads) =>
    threads.some(askNeedsAttention),
  );
  const [attached, attach] = useState<ThreadId | null>(null);
  const candidate =
    active && active.environmentId === machine?.environmentId && canOperate ? active : null;
  const reference =
    candidate && attached === candidate.id
      ? threadContextRecord(scopeThreadRef(candidate.environmentId, candidate.id), candidate.title)
      : null;
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const reason = !machines.length
    ? gt`Connect a machine that supports No project.`
    : !machine
      ? gt`Choose a machine.`
      : !canOperate
        ? gt`This connection cannot change threads.`
        : !choice
          ? gt`Choose a signed-in provider in Settings.`
          : null;
  const send = async () => {
    if (sending.current || !query.trim() || !machine || !choice || reason) return;
    sending.current = true;
    setPending(true);
    setFailure(null);
    const { environmentId } = machine;
    const threadId = askThreadId(randomUUID());
    const session = useCommandPaletteStore.getState().session;
    const project = await openScratch({ environmentId, input: {} });
    const result =
      project._tag === "Failure"
        ? project
        : await start({
            environmentId,
            input: askTurn({
              text: query,
              ...(reference ? { reference } : {}),
              projectId: project.value.id,
              threadId,
              messageId: newMessageId(),
              modelSelection: choice.selection,
              createdAt: new Date().toISOString(),
            }),
          });
    sending.current = false;
    setPending(false);
    const palette = useCommandPaletteStore.getState();
    const stillOpen = palette.open && palette.session === session && palette.mode === "command";
    if (result._tag === "Failure") {
      const error =
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
        gt`Could not send your question.`;
      if (stillOpen) setFailure(error);
      else
        toastManager.add(stackedThreadToast({ type: "error", title: gt`Ask`, description: error }));
      return;
    }
    if (stillOpen) {
      show({ kind: "conversation", threadRef: scopeThreadRef(environmentId, threadId) });
    }
  };
  const history = () => show({ kind: "history", query });
  const shortcut = isMacPlatform(navigator.platform) ? "⌘ Enter" : "Ctrl Enter";
  const controls = (
    <div className="absolute inset-e-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Ask history`}
        title={gt`Ask history`}
        onClick={history}
        disabled={pending}
      >
        <HistoryIcon />
        {attention ? <span className="size-1.5 rounded-full bg-destructive" /> : null}
      </Button>
      <Button
        size="xs"
        variant="outline"
        aria-label={gt`Ask`}
        title={`${gt`Ask`} (${shortcut})`}
        disabled={pending || !query.trim() || reason !== null}
        onClick={() => void send()}
      >
        {pending ? gt`Sending…` : gt`Ask`}
      </Button>
    </div>
  );
  const destination = (
    <div className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      {candidate ? (
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={pending}
          aria-label={gt`Include current thread`}
          aria-pressed={!!reference}
          title={`${gt`Include current thread`} · ${candidate.title}`}
          onClick={() => attach(reference ? null : candidate.id)}
        >
          <MessageSquarePlusIcon />
        </Button>
      ) : null}
      {machines.length > 1 || (!machine && machines.length > 0) ? (
        <Select
          value={machine?.environmentId ?? null}
          disabled={pending}
          onValueChange={(id) => {
            selectMachine(id);
            attach(null);
            setPicked(null);
            setFailure(null);
          }}
        >
          <SelectTrigger size="xs" variant="ghost" aria-label={gt`Ask on machine`}>
            <SelectValue>{machine?.label ?? gt`Choose machine`}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end">
            {machines.map((entry) => (
              <SelectItem key={entry.environmentId} value={entry.environmentId}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : (
        <span className="truncate">
          {machine?.label}
          {choice && canOperate ? " ·" : null}
        </span>
      )}
      {canOperate && (choices.length > 1 || (!choice && choices.length > 0)) ? (
        <Select
          value={choice?.selection.instanceId ?? null}
          disabled={pending}
          onValueChange={setPicked}
        >
          <SelectTrigger size="xs" variant="ghost" aria-label={gt`Ask provider`}>
            <SelectValue>{choice?.selection.model ?? gt`Choose provider`}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end">
            {choices.map((entry) => (
              <SelectItem key={entry.selection.instanceId} value={entry.selection.instanceId}>
                {entry.label} · {entry.selection.model}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : canOperate && choice ? (
        <span className="truncate">
          {choice.label} · {choice.selection.model}
        </span>
      ) : null}
      {reason && query.trim() && (machine || !machines.length) ? (
        <span role="status">{reason}</span>
      ) : null}
    </div>
  );
  const context = reference ? (
    <div className="flex items-center gap-2 border-b px-3 py-1 text-xs">
      <span className="truncate">{reference.title}</span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Remove thread`}
        disabled={pending}
        onClick={() => attach(null)}
      >
        <XIcon />
      </Button>
    </div>
  ) : null;
  return { controls, destination, context, pending, send, failure };
}

function FileResult({ target, path }: { target: PaletteFileTarget; path: string }) {
  const { data, error } = useProjectFileQuery(target.environmentId, target.cwd, path);
  if (error)
    return (
      <p role="alert" className="p-3 text-sm text-destructive">
        {error}
      </p>
    );
  if (!data)
    return (
      <p className="p-3 text-sm">
        <T>Loading file…</T>
      </p>
    );
  return (
    <>
      {data.truncated ? (
        <p role="status" className="p-2 text-xs">
          <T>Showing the beginning of this file.</T>
        </p>
      ) : null}
      <SourcePreview name={path} text={data.contents} />
    </>
  );
}

function AskMachineControl({
  environmentId,
  label,
}: {
  environmentId: EnvironmentId;
  label: string;
}) {
  const gt = useGT();
  const { data } = useEnvironmentQuery(
    machineActivityEnvironment.snapshot({ environmentId, input: {} }),
  );
  const held = (data?.queue?.reservation ?? data?.knownReservation)?.scope === "machine";
  const status = held ? gt`Reserved` : data?.queueUnavailable ? gt`Unknown` : null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size={status ? "xs" : "icon-sm"}
            variant="ghost"
            aria-label={[gt`Machine status`, status].filter(Boolean).join(" · ")}
            title={gt`Machine status`}
          />
        }
      >
        <CpuIcon />
        {status}
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" padding="compact" width="md">
        <AskMachine environmentId={environmentId} label={label} />
      </PopoverPopup>
    </Popover>
  );
}

function AskMachine({ environmentId, label }: { environmentId: EnvironmentId; label: string }) {
  const gt = useGT();
  const close = () => dispatchCommandPalette({ _tag: "SetOpen", open: false });
  const { data, error, refresh } = useEnvironmentQuery(
    machineActivityEnvironment.snapshot({ environmentId, input: {} }),
  );
  const route = useThreadRouteTarget();
  const underlying = useQuietThreadShell(
    route?.kind === "server" && route.threadRef.environmentId === environmentId
      ? route.threadRef
      : null,
  );
  const m = useMessages();
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{label}</span>
        <InlineButton
          render={<Link to="/settings/scheduled-tasks" search={{ environmentId }} />}
          onClick={close}
        >
          <T>Scheduled tasks</T>
        </InlineButton>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <>
          <div className="whitespace-pre-line tabular-nums">{machineReadout(data, m)}</div>
          {data.queue || data.knownReservation || data.unreadableReservation ? (
            <>
              {underlying?.runtime?.activeRunId ? (
                <span className="truncate">
                  {gt`Current run`} · {underlying.title}
                </span>
              ) : null}
              <MachineQueue
                activity={data}
                queue={data.queue}
                environmentId={environmentId}
                refresh={refresh}
                device={(id) => data.devices.find((entry) => entry.id === id)?.name ?? id}
                stopAll={null}
                onClose={close}
              />
            </>
          ) : (
            <span className="text-muted-foreground">
              <T>Machine queue unavailable</T>
            </span>
          )}
        </>
      ) : (
        <span>
          <T>Loading…</T>
        </span>
      )}
    </div>
  );
}

export function PaletteDetailView({
  detail,
  show,
}: {
  detail: PaletteDetail;
  show: (detail: PaletteDetail) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const threads = useAtomValue(environmentThreadShells.askThreadShellsAtom);
  const { environments } = useEnvironments();
  const label = (id: EnvironmentId) =>
    environments.find((entry) => entry.environmentId === id)?.label ?? id;
  const current =
    detail.kind === "conversation"
      ? threads.find(
          (thread) =>
            thread.environmentId === detail.threadRef.environmentId &&
            thread.id === detail.threadRef.threadId,
        )
      : null;
  const canReadMachine = useEnvironmentScope(
    current?.environmentId ?? null,
    AuthOrchestrationReadScope,
  );
  const search = (query: string) => dispatchCommandPalette({ _tag: "OpenSearch", query });
  const history = detail.kind === "history";
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-palette-detail>
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Back to search`}
          onClick={() => search(detail.kind === "conversation" ? "" : detail.query)}
        >
          <ArrowLeftIcon />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-medium">
            {history
              ? gt`Ask history`
              : detail.kind === "file"
                ? detail.path
                : (current?.title ?? gt`Ask`)}
          </h2>
          {detail.kind === "file" ? (
            <div className="truncate text-xs text-muted-foreground">
              {label(detail.target.environmentId)} · {detail.target.title} · {detail.target.cwd}
            </div>
          ) : current ? (
            <div className="truncate text-xs text-muted-foreground">
              {label(current.environmentId)} · {current.modelSelection.model}
            </div>
          ) : null}
        </div>
        {current && canReadMachine ? (
          <AskMachineControl
            environmentId={current.environmentId}
            label={label(current.environmentId)}
          />
        ) : null}
        {detail.kind === "conversation" ? (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Ask history`}
            onClick={() => show({ kind: "history", query: "" })}
          >
            <HistoryIcon />
          </Button>
        ) : null}
        {detail.kind !== "file" ? (
          <Button size="xs" variant="outline" onClick={() => search("")}>
            <PlusIcon />
            <T>New Ask</T>
          </Button>
        ) : null}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Close`}
          onClick={() => dispatchCommandPalette({ _tag: "SetOpen", open: false })}
        >
          <XIcon />
        </Button>
      </div>
      {history ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {threads.length === 0 ? (
            <p className="p-4 text-center text-sm text-muted-foreground">
              <T>No questions yet.</T>
            </p>
          ) : null}
          {threads
            .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map((thread) => {
              const threadRef = scopeThreadRef(thread.environmentId, thread.id);
              return (
                <button
                  type="button"
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-start hover:bg-accent focus-visible:bg-accent"
                  key={scopedThreadKey(threadRef)}
                  onClick={() => show({ kind: "conversation", threadRef })}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{thread.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {label(thread.environmentId)} · {thread.modelSelection.model} ·{" "}
                      {formatRelativeTimeLabel(thread.updatedAt, undefined, m)}
                    </span>
                  </span>
                  {askNeedsAttention(thread) ? (
                    <span className="text-xs text-destructive">
                      {thread.latestRun?.status === "failed" ? gt`Failed` : gt`Needs input`}
                    </span>
                  ) : thread.latestRun?.status === "running" ? (
                    <span className="text-xs">
                      <T>Running</T>
                    </span>
                  ) : null}
                </button>
              );
            })}
        </div>
      ) : (
        <Suspense
          fallback={
            <p className="p-3 text-sm">
              <T>Loading…</T>
            </p>
          }
        >
          {detail.kind === "file" ? (
            <FileResult target={detail.target} path={detail.path} />
          ) : current ? (
            <ThreadPane
              key={scopedThreadKey(detail.threadRef)}
              viaEnvironmentId={detail.threadRef.environmentId}
              threadRef={detail.threadRef}
            />
          ) : (
            <p role="status" className="p-3 text-sm">
              <T>Waiting for this conversation to sync…</T>
            </p>
          )}
        </Suspense>
      )}
    </div>
  );
}
