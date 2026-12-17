import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type MachineActivity,
  type MachineActivityDevice,
  type MachineActivityThread,
} from "@t3tools/contracts";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { machineSignals, processSummary } from "@t3tools/client-runtime/state/machineActivity";
import { useRouter } from "@tanstack/react-router";
import { ChevronRightIcon, CpuIcon, MemoryStickIcon, Smartphone } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShelfDockStore } from "~/shelfDockStore";
import { RelativeTimeLabel } from "./SidebarThreadRow";
import { MachineMeter } from "./MachineMeter";
import { MachineQueue, QueueStatus } from "./MachineQueue";

import { buildThreadRouteParams } from "~/threadRoutes";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { deviceEnvironment, useDeviceState } from "~/state/device";
import { readThreadShells, useThreadShell } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { machineActivityEnvironment } from "~/state/machineActivity";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  deviceWindowThread,
  listedDevice,
  machineMeters,
  machineShare,
  machineSummary,
  type PressureTone,
  threadUsage,
} from "./machineActivity.logic";
import { MachineStorageIndicator, MachineStorageSection } from "./SidebarMachineStorage";
import {
  MachineActivityThreadControls,
  RESOURCE_ICONS,
  threadUsageText,
} from "./SidebarThreadResourceIndicator";

export function SidebarMachineActivity() {
  const dock = useShelfDockStore((state) => state.host);
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  if (connected.length === 0) return null;
  const rows = (
    <div
      className={cn(
        "flex min-w-0 flex-col empty:hidden",
        dock &&
          "dropdown-glass order-last row-start-3 col-start-1 mt-2 max-h-40 shrink-0 overflow-y-auto rounded-2xl p-1",
      )}
    >
      {connected.map((environment) => (
        <MachineActivityRow
          key={environment.environmentId}
          environmentId={environment.environmentId}
          label={environment.label}
          docked={dock !== null}
        />
      ))}
    </div>
  );
  return dock ? createPortal(rows, dock) : rows;
}

function Usage({
  cpuPercent,
  memoryBytes,
  cpuCount,
}: {
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly cpuCount: number;
}) {
  return (
    <span className="shrink-0 text-muted-foreground tabular-nums">
      {machineShare(cpuPercent, cpuCount)}% · {formatBytes(memoryBytes)}
    </span>
  );
}

function MachineActivityRow({
  environmentId,
  label,
  docked,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly docked: boolean;
}) {
  const query = useEnvironmentQuery(
    machineActivityEnvironment.snapshot({ environmentId, input: {} }),
  );
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const m = useMessages();
  const activity = query.data;
  if (activity === null) return null;
  const meters = machineMeters(activity);
  const signals = machineSignals(activity, m);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="flex min-h-7 w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl px-2 py-1.5 text-xs text-muted-foreground outline-hidden ring-ring hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset data-popup-open:bg-sidebar-row-hover"
          />
        }
      >
        <span className="min-w-0 flex-auto truncate text-left font-medium text-foreground">
          {label}
        </span>
        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5">
          {signals.map((signal) => (
            <span
              key={signal.key}
              className={signal.severe ? "text-destructive" : "text-warning-foreground"}
            >
              {signal.label}
            </span>
          ))}
          <QueueStatus activity={activity} />
          <MachineMeter
            icon={CpuIcon}
            label={gt({ context: "machine load row label" })`CPU`}
            percent={meters.cpu.percent}
            value={`${meters.cpu.percent}%`}
            tone={meters.cpu.tone}
          />
          <MachineMeter
            icon={MemoryStickIcon}
            label={gt({ context: "machine load row label" })`Memory`}
            percent={meters.memory.percent}
            value={`${formatBytes(meters.memory.usedBytes)} / ${formatBytes(meters.memory.totalBytes)}`}
            tone={meters.memory.tone}
          />
          <MachineStorageIndicator environmentId={environmentId} />
        </span>
      </PopoverTrigger>
      <PopoverPopup side="top" align={docked ? "end" : "start"} padding="compact" width="md">
        <MachineActivityDetails
          environmentId={environmentId}
          activity={activity}
          refresh={query.refresh}
          onClose={() => setOpen(false)}
        />
      </PopoverPopup>
    </Popover>
  );
}

function MachineActivityDetails({
  environmentId,
  activity,
  refresh,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly activity: MachineActivity;
  readonly refresh: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const routeTarget = useThreadRouteTarget();
  const router = useRouter();
  const stopDevice = useAtomCommand(machineActivityEnvironment.stopDevice, {
    reportFailure: false,
  });
  const listDevices = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const { state: knownDevices } = useDeviceState(environmentId);
  const openDevice = useAtomCommand(deviceEnvironment.open, { reportFailure: false });
  const [stopping, setStopping] = useState<ReadonlySet<number>>(new Set());
  const [opening, setOpening] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = async (device: MachineActivityDevice) => {
    setError(null);
    setOpening(device.pid);
    const shownFrom = router.state.location.pathname;
    let devices = knownDevices;
    let target = listedDevice(devices.devices, device);
    if (!target) {
      const listed = await listDevices({ environmentId, input: {} });
      if (listed._tag === "Failure") {
        setOpening(null);
        setError(formatEnvironmentQueryError(listed.cause, m));
        return;
      }
      devices = listed.value;
      target = listedDevice(devices.devices, device);
    }
    const threadRef = target
      ? deviceWindowThread({
          environmentId,
          device: target,
          activeThreadRef: routeTarget?.kind === "server" ? routeTarget.threadRef : null,
          sessions: devices.sessions,
          threads: readThreadShells(),
        })
      : null;
    if (!target || !threadRef) {
      setOpening(null);
      setError(
        target
          ? gt`Start a thread on this machine to open its devices.`
          : gt`l4code cannot open this device.`,
      );
      return;
    }
    if (
      router.state.location.pathname === shownFrom &&
      (routeTarget?.kind !== "server" ||
        scopedThreadKey(routeTarget.threadRef) !== scopedThreadKey(threadRef))
    ) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    }
    const tab = {
      hostId: target.hostId,
      deviceId: target.id,
      platform: target.platform,
      name: target.name,
    };
    useRightPanelStore.getState().openDevice(threadRef, tab);
    const opened = await openDevice({
      environmentId,
      input: {
        threadId: threadRef.threadId,
        hostId: target.hostId,
        deviceId: target.id,
        platform: target.platform,
        boot: false,
      },
    });
    setOpening(null);
    if (opened._tag === "Failure") {
      setError(formatEnvironmentQueryError(opened.cause, m));
      return;
    }
    onClose();
  };

  const stop = async (devices: ReadonlyArray<MachineActivityDevice>) => {
    setError(null);
    setStopping((current) => new Set([...current, ...devices.map((device) => device.pid)]));
    const results = await Promise.all(
      devices.map((device) =>
        stopDevice({
          environmentId,
          input: { platform: device.platform, id: device.id, pid: device.pid },
        }).finally(() =>
          setStopping((current) => {
            const next = new Set(current);
            next.delete(device.pid);
            return next;
          }),
        ),
      ),
    );
    const failure = results.find((result) => result._tag === "Failure");
    if (failure?._tag === "Failure") setError(formatEnvironmentQueryError(failure.cause, m));
  };

  const listedDevices = activity.queue ? [] : activity.devices;
  const deviceName = (device: MachineActivityDevice) =>
    canOperate ? (
      <button
        type="button"
        className="-mx-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded px-1 outline-hidden ring-ring hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-default disabled:opacity-60"
        disabled={opening !== null || stopping.has(device.pid)}
        onClick={() => void show(device)}
      >
        <Smartphone aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{device.name}</span>
      </button>
    ) : (
      <span className="flex min-w-0 items-center gap-1.5">
        <Smartphone aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{device.name}</span>
      </span>
    );
  const deviceUsage = (device: MachineActivityDevice) => (
    <span className="flex shrink-0 items-center gap-2">
      <Usage {...device} cpuCount={activity.cpuCount} />
      {canOperate ? (
        <Button
          size="xs"
          variant="outline"
          disabled={stopping.has(device.pid)}
          onClick={() => void stop([device])}
        >
          {gt({ context: "verb, powers off a running device" })`Stop`}
        </Button>
      ) : null}
    </span>
  );
  const stopAll =
    canOperate && activity.devices.length > 1 ? (
      <div className="flex justify-end">
        <Button
          size="xs"
          variant="outline"
          disabled={activity.devices.every((device) => stopping.has(device.pid))}
          onClick={() => void stop(activity.devices)}
        >
          <T>Stop all devices</T>
        </Button>
      </div>
    ) : null;
  const queuedDevice = (deviceId: string) => {
    const device = activity.devices.find((candidate) => candidate.id === deviceId);
    return device ? (
      <>
        {deviceName(device)}
        {deviceUsage(device)}
      </>
    ) : null;
  };

  const threads = activity.threads ?? [];
  const processRows = activity.processes.map((process) => (
    <div key={process.name} className="flex items-center justify-between gap-3">
      <span className="min-w-0 truncate">
        {process.name}
        {process.count > 1 ? (
          <span className="text-muted-foreground tabular-nums"> ×{process.count}</span>
        ) : null}
      </span>
      <Usage {...process} cpuCount={activity.cpuCount} />
    </div>
  ));

  return (
    <div className="flex flex-col gap-1 text-xs">
      {activity.queue || activity.knownReservation || activity.unreadableReservation ? (
        <MachineQueue
          activity={activity}
          environmentId={environmentId}
          queue={activity.queue}
          refresh={refresh}
          onClose={onClose}
          device={queuedDevice}
          stopAll={stopAll}
        />
      ) : null}
      <MachineSummary activity={activity} />
      {threads.length > 0 ? (
        <ul className="flex flex-col gap-1.5 not-first:border-t not-first:pt-1.5">
          {threads.map((thread) => (
            <MachineActivityThreadRow
              key={thread.threadId}
              environmentId={environmentId}
              thread={thread}
              cpuCount={activity.cpuCount}
              onNavigated={onClose}
            />
          ))}
        </ul>
      ) : null}
      {threads.length === 0 ? (
        processRows
      ) : activity.processes.length > 0 ? (
        <AllProcesses>{processRows}</AllProcesses>
      ) : null}
      {listedDevices.length > 0 || error ? (
        <div
          className={cn(
            "flex flex-col gap-1",
            (activity.processes.length > 0 || threads.length > 0) && "mt-1 border-t pt-1",
          )}
        >
          {listedDevices.map((device) => (
            <div key={device.pid} className="flex items-center justify-between gap-2">
              {deviceName(device)}
              {deviceUsage(device)}
            </div>
          ))}
          {activity.queue ? null : stopAll}
          {error !== null ? <span className="break-words text-destructive">{error}</span> : null}
        </div>
      ) : null}
      <MachineStorageSection environmentId={environmentId} onNavigated={onClose} />
    </div>
  );
}

const TONE_CLASS_NAME = {
  error: "text-destructive",
  warning: "text-warning",
} as const;

function Stat(props: {
  readonly label: string;
  readonly value: string;
  readonly tone: PressureTone;
}) {
  return (
    <span className="flex min-w-0 items-baseline gap-1">
      <span className="text-muted-foreground">{props.label}</span>
      <span className={cn("tabular-nums", props.tone !== null && TONE_CLASS_NAME[props.tone])}>
        {props.value}
      </span>
    </span>
  );
}

function MachineSummary({ activity }: { readonly activity: MachineActivity }) {
  const gt = useGT();
  const summary = machineSummary(activity);
  const gpu = summary.gpu;
  const sample = activity.sampledAt === undefined ? null : new Date(activity.sampledAt);
  const missing = [
    summary.cpuPercent === null ? gt`CPU` : null,
    summary.memoryUsedBytes === null ? gt`Memory` : null,
    gpu === null ? gt`GPU` : null,
    activity.pressure ? null : gt`Pressure`,
    sample === null ? gt`Sample time` : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 pb-0.5">
      {sample ? (
        <time
          aria-label={sample.toLocaleString()}
          dateTime={sample.toISOString()}
          className="text-muted-foreground"
        >
          <RelativeTimeLabel timestamp={sample.toISOString()} />
        </time>
      ) : null}
      {summary.cpuPercent === null ? null : (
        <Stat
          label={gt({ context: "machine load label" })`CPU`}
          value={`${summary.cpuPercent}%`}
          tone={summary.cpuTone}
        />
      )}
      {summary.memoryUsedBytes === null ? null : (
        <Stat
          label={gt({ context: "machine load label" })`Memory`}
          value={`${formatBytes(summary.memoryUsedBytes)} / ${formatBytes(summary.memoryTotalBytes)}`}
          tone={summary.memoryTone}
        />
      )}
      {gpu === null ? null : (
        <Stat
          label={gt({ context: "machine load label" })`GPU`}
          value={
            gpu.utilizationPercent === null
              ? `${formatBytes(gpu.memoryUsedBytes)} / ${formatBytes(gpu.memoryTotalBytes)}`
              : `${Math.round(gpu.utilizationPercent)}% · ${formatBytes(gpu.memoryUsedBytes)} / ${formatBytes(gpu.memoryTotalBytes)}`
          }
          tone={null}
        />
      )}
      {missing.length ? (
        <span className="text-muted-foreground">
          {missing.join(", ")} · {gt`Unknown`}
        </span>
      ) : null}
    </div>
  );
}

function AllProcesses({ children }: { readonly children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1 border-t pt-1">
      <InlineButton
        tone="muted"
        aria-expanded={open}
        className="self-start"
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3 transition-transform", open && "rotate-90")}
        />
        <T>All processes</T>
      </InlineButton>
      {open ? children : null}
    </div>
  );
}

const DEMAND_ICON_CLASS_NAME = {
  low: "text-muted-foreground/50",
  moderate: "text-icon-muted",
  high: "text-warning-foreground",
} as const;

function MachineActivityThreadRow(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: MachineActivityThread;
  readonly cpuCount: number;
  readonly onNavigated: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const threadRef = scopeThreadRef(props.environmentId, props.thread.threadId);
  const shell = useThreadShell(threadRef);
  const title = shell?.title ?? gt`Unknown thread`;
  const Icon = RESOURCE_ICONS[props.thread.dominantResource];
  const processes = processSummary(props.thread.topProcesses);
  return (
    <li className="flex min-w-0 flex-col gap-0.5" data-demand={props.thread.demand}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon
          aria-hidden
          className={cn("size-3 shrink-0", DEMAND_ICON_CLASS_NAME[props.thread.demand])}
        />
        <span className="min-w-0 flex-1 truncate">
          <InlineButton
            onClick={() => {
              void router.navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(threadRef),
              });
              props.onNavigated();
            }}
          >
            {title}
          </InlineButton>
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {threadUsageText(gt, threadUsage(props.thread, props.cpuCount))}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2 pl-4.5 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{processes}</span>
        <MachineActivityThreadControls environmentId={props.environmentId} thread={props.thread} />
      </div>
    </li>
  );
}
