import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  forceStopRunId,
  isForceStopSuperseded,
  processSummary,
  threadActivityKey,
  type ThreadResourceDemand,
} from "@t3tools/client-runtime/state/machineActivity";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { Atom } from "effect/reactivity";
import { part, plural, useGT } from "gt-react-native";
import { use } from "react";
import type { AlertButton } from "react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { usePaneRole } from "../../components/ui/Pane";
import * as Dialog from "../../components/ui/Dialog";
import { useAppForeground } from "../../lib/appState";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useQuietThreadShell, useServerConfigs } from "../../state/entities";
import { machineActivityEnvironment } from "../../state/machineActivity";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { ThreadPrDemandContext } from "../../state/thread-pr-demand";
import { useAtomCommand } from "../../state/use-atom-command";

type GT = ReturnType<typeof useGT>;

const IDLE_SUBSCRIPTION = Atom.make(null);

export function threadUsageText(gt: GT, demand: ThreadResourceDemand): string {
  const cpu = demand.cpuShare;
  const memory = formatBytes(demand.memoryBytes);
  if (demand.gpuMemoryBytes === null || demand.gpuMemoryBytes <= 0) {
    return gt`${{ cpu }}% CPU · ${{ memory }}`;
  }
  const vram = formatBytes(demand.gpuMemoryBytes);
  return gt`${{ cpu }}% CPU · ${{ memory }} · ${{ vram }} VRAM`;
}

function useThreadResourceViewVisible(): boolean {
  const focused = useIsFocused();
  const inSidebar = usePaneRole() === "sidebar";
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const sidebarVisible = use(ThreadPrDemandContext);
  return (focused || inSidebar) && tabActive && sidebarVisible;
}

export function useThreadResourceDemand(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  enabled = true,
): ThreadResourceDemand | null {
  const demand = useAtomValue(
    machineActivityEnvironment.threadDemand(threadActivityKey(environmentId, threadId)),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const foreground = useAppForeground();
  const visible = useThreadResourceViewVisible();
  useAtomMount(
    enabled && connected && foreground && visible
      ? machineActivityEnvironment.snapshot({ environmentId, input: {} })
      : IDLE_SUBSCRIPTION,
  );
  return enabled && connected ? demand : null;
}

export function useShowThreadResources(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  demand: ThreadResourceDemand | null,
): (() => void) | null {
  const gt = useGT();
  const activity = useAtomValue(
    machineActivityEnvironment.threadActivity(threadActivityKey(environmentId, threadId)),
  );
  const thread = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const forceStopPermitted = useAtomValue(
    orchestrationEnvironment.forceStopThread.permissionAtom(environmentId),
  );
  const forceStopSupported =
    useServerConfigs().get(environmentId)?.environment.capabilities.threadForceStop === true;
  const canStopTerminals = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const forceStop = useAtomCommand(orchestrationEnvironment.forceStopThread, {
    reportFailure: false,
  });
  const closeTerminals = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  if (demand === null) return null;
  return () => {
    const sources = activity?.thread.sources ?? demand.sources;
    const buttons: AlertButton[] = [];
    const runId = forceStopRunId(thread);
    if (
      sources.includes("agent") &&
      forceStopPermitted &&
      forceStopSupported &&
      runId !== undefined
    ) {
      buttons.push({
        text: gt`Force stop`,
        style: "destructive",
        onPress: () =>
          void forceStop({
            environmentId,
            input: { threadId, runId },
          }).then((result) => {
            if (result._tag === "Failure") {
              if (isAtomCommandInterrupted(result)) return;
              Dialog.alert(
                isForceStopSuperseded(result)
                  ? gt`A new turn started, so nothing was force stopped`
                  : gt`Could not force stop the agent`,
              );
              return;
            }
            const others = result.value.sharedWithThreadIds.length;
            if (result.value.outcome === "releasing") {
              Dialog.alert(gt`Turn stopped; the agent is still shutting down`);
            }
            if (result.value.outcome === "shared") {
              Dialog.alert(
                gt`Turn stopped; the agent process kept running`,
                gt`${plural(
                  { count: others },
                  {
                    "=0": "It is shared with other working threads. Stop those to free it.",
                    one: part`It is shared with ${{ count: others }} working thread. Stop that thread to free it.`,
                    other: part`It is shared with ${{ count: others }} working threads. Stop those to free it.`,
                  },
                )}`,
              );
            }
          }),
      });
    }
    if (sources.includes("terminal") && canStopTerminals) {
      buttons.push({
        text: gt`Stop terminals`,
        style: "destructive",
        onPress: () =>
          void closeTerminals({ environmentId, input: { threadId } }).then((result) => {
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              Dialog.alert(gt`Could not stop the terminals`);
            }
          }),
      });
    }
    buttons.push({ text: gt`OK`, style: "cancel" });
    Dialog.alert(
      threadUsageText(gt, demand),
      processSummary(activity?.thread.topProcesses ?? []),
      buttons,
    );
  };
}

export function ThreadResourceIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly demand: ThreadResourceDemand;
  readonly tintColorClassName: string;
}) {
  const gt = useGT();
  const show = useShowThreadResources(props.environmentId, props.threadId, props.demand);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={threadUsageText(gt, props.demand)}
      hitSlop={8}
      onPress={() => show?.()}
      onLongPress={() => undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="cpu"
        size={11}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
    </Pressable>
  );
}
