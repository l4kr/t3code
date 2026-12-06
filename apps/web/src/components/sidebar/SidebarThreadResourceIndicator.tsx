import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  forceStopRunId,
  processSummary,
  threadActivityKey,
} from "@t3tools/client-runtime/state/machineActivity";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type MachineActivityResourceKind,
  type MachineActivityThread,
  type ThreadId,
  hostPressureCulprit,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CpuIcon, GaugeIcon, GpuIcon, MemoryStickIcon } from "lucide-react";
import { useState } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { machineActivityEnvironment } from "~/state/machineActivity";
import { environmentHostPressureAtom, environmentPresentations } from "~/state/presentation";
import { useEnvironmentScope } from "~/state/session";
import { terminalEnvironment } from "~/state/terminal";
import { useAtomCommand } from "~/state/use-atom-command";
import { useForceStopThread } from "../chat/useForceStopThread";
import { InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { threadUsage } from "./machineActivity.logic";

type GT = ReturnType<typeof useGT>;

export const RESOURCE_ICONS = {
  cpu: CpuIcon,
  memory: MemoryStickIcon,
  gpu: GpuIcon,
} as const satisfies Record<MachineActivityResourceKind, unknown>;

export function threadUsageText(
  gt: GT,
  usage: {
    readonly cpuShare: number;
    readonly memoryBytes: number;
    readonly gpuMemoryBytes: number | null;
  },
): string {
  const cpu = usage.cpuShare;
  const memory = formatBytes(usage.memoryBytes);
  if (usage.gpuMemoryBytes === null || usage.gpuMemoryBytes <= 0) {
    return gt`${{ cpu }}% CPU · ${{ memory }}`;
  }
  const vram = formatBytes(usage.gpuMemoryBytes);
  return gt`${{ cpu }}% CPU · ${{ memory }} · ${{ vram }} VRAM`;
}

function useConnected(environmentId: EnvironmentId) {
  return useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
}

export function SidebarThreadResourceIndicator(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const demand = useAtomValue(
    machineActivityEnvironment.threadDemand(threadActivityKey(props.environmentId, props.threadId)),
  );
  const flagged = useAtomValue(
    environmentHostPressureAtom,
    (pressures) => hostPressureCulprit(pressures.get(props.environmentId), props.threadId) !== null,
  );
  const connected = useConnected(props.environmentId);
  if (demand === null || flagged || !connected) return null;
  const Icon = RESOURCE_ICONS[demand.dominantResource];
  const label = threadUsageText(gt, demand);
  return (
    <SharedTooltipTrigger
      render={
        <span
          role="img"
          aria-label={label}
          data-demand={demand.demand}
          data-testid={`sidebar-thread-resource-${props.threadId}`}
          className="inline-flex shrink-0 items-center"
        />
      }
      side="top"
      label={label}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          demand.demand === "high" ? "text-warning-foreground" : "text-icon-muted",
        )}
      />
    </SharedTooltipTrigger>
  );
}

export function SidebarThreadResourceLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const activity = useAtomValue(
    machineActivityEnvironment.threadActivity(
      threadActivityKey(props.environmentId, props.threadId),
    ),
  );
  const connected = useConnected(props.environmentId);
  if (activity === null || !connected) return null;
  const processes = processSummary(activity.thread.topProcesses);
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2",
        activity.thread.demand === "high" ? "text-warning" : "text-foreground/75",
      )}
    >
      <GaugeIcon aria-hidden className="size-3 shrink-0 stroke-current" />
      <div className="min-w-0 truncate">
        <span className="tabular-nums">
          {threadUsageText(gt, threadUsage(activity.thread, activity.cpuCount))}
        </span>
        {processes === "" ? null : (
          <span className="text-muted-foreground">
            {" · "}
            {processes}
          </span>
        )}
      </div>
    </div>
  );
}

export function MachineActivityThreadControls(props: {
  readonly environmentId: EnvironmentId;
  readonly thread: MachineActivityThread;
}) {
  const forceStop = useForceStopThread(props.environmentId);
  const canStopTerminals = useEnvironmentScope(props.environmentId, AuthTerminalOperateScope);
  const closeTerminals = useAtomCommand(terminalEnvironment.close, "terminal close");
  const [closing, setClosing] = useState(false);
  const threadId = props.thread.threadId;
  const runId = forceStopRunId(useQuietThreadShell(scopeThreadRef(props.environmentId, threadId)));
  const showForceStop =
    props.thread.sources.includes("agent") && forceStop.canForceStop && runId !== undefined;
  const showStopTerminals = props.thread.sources.includes("terminal") && canStopTerminals;
  if (!showForceStop && !showStopTerminals) return null;
  const stopTerminals = async () => {
    setClosing(true);
    await closeTerminals({ environmentId: props.environmentId, input: { threadId } });
    setClosing(false);
  };
  return (
    <span className="flex shrink-0 items-center gap-2">
      {showForceStop ? (
        <InlineButton
          tone="muted"
          disabled={forceStop.stoppingThreadId !== null}
          onClick={() => void forceStop.forceStopThread(threadId, runId)}
        >
          {forceStop.stoppingThreadId === threadId ? <T>Force stopping...</T> : <T>Force stop</T>}
        </InlineButton>
      ) : null}
      {showStopTerminals ? (
        <InlineButton tone="muted" disabled={closing} onClick={() => void stopTerminals()}>
          <T>Stop terminals</T>
        </InlineButton>
      ) : null}
    </span>
  );
}
