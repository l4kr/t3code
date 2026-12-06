import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  forceStopRunId,
  isForceStopSuperseded,
  processSummary,
  threadActivityKey,
  type ThreadResourceDemand,
} from "@t3tools/client-runtime/state/machineActivity";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { Atom } from "effect/reactivity";
import { msg, part, plural } from "gt-i18n";

import { m as mNow, type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { machineActivityEnvironment } from "../../state/machineActivity.ts";
import { orchestrationEnvironment } from "../../state/orchestration.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope } from "../../state/server.ts";
import { terminalEnvironment } from "../../state/terminal.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { type AlertAction, alert, showAlert } from "../../ui/uikit.ts";

const IDLE_SUBSCRIPTION = Atom.make(null);

export function threadUsageText(m: MessageResolver, demand: ThreadResourceDemand): string {
  const cpu = demand.cpuShare;
  const memory = formatBytes(demand.memoryBytes);
  if (demand.gpuMemoryBytes === null || demand.gpuMemoryBytes <= 0) {
    return m(msg`${{ cpu }}% CPU · ${{ memory }}`);
  }
  const vram = formatBytes(demand.gpuMemoryBytes);
  return m(msg`${{ cpu }}% CPU · ${{ memory }} · ${{ vram }} VRAM`);
}

export function useThreadResourceDemand(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadResourceDemand | null {
  const demand = useAtomValue(
    machineActivityEnvironment.threadDemand(threadActivityKey(environmentId, threadId)),
  );
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  const foreground = useAppForeground();
  const focused = useIsFocused();
  useAtomMount(
    connected && foreground && focused
      ? machineActivityEnvironment.snapshot({ environmentId, input: {} })
      : IDLE_SUBSCRIPTION,
  );
  return connected ? demand : null;
}

export async function showThreadResources(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  demand: ThreadResourceDemand,
): Promise<void> {
  const activity = appAtomRegistry.get(
    machineActivityEnvironment.threadActivity(threadActivityKey(environmentId, threadId)),
  );
  const sources = activity?.thread.sources ?? demand.sources;
  const canForceStop =
    sources.includes("agent") &&
    appAtomRegistry.get(orchestrationEnvironment.forceStopThread.permissionAtom(environmentId)) &&
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .threadForceStop === true;
  const canStopTerminals =
    sources.includes("terminal") && readEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const runId = forceStopRunId(
    appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    ),
  );
  const actions: Array<AlertAction & { readonly run?: () => Promise<void> }> = [];
  if (canForceStop && runId !== undefined) {
    actions.push({
      title: mNow(msg("Force stop")),
      style: "destructive",
      run: async () => {
        const result = await runAtomCommand(
          appAtomRegistry,
          orchestrationEnvironment.forceStopThread,
          { environmentId, input: { threadId, runId } },
          { reportFailure: false },
        );
        if (result._tag === "Failure") {
          if (isAtomCommandInterrupted(result)) return;
          alert(
            isForceStopSuperseded(result)
              ? mNow(msg("A new turn started, so nothing was force stopped"))
              : mNow(msg("Could not force stop the agent")),
            "",
          );
          return;
        }
        const others = result.value.sharedWithThreadIds.length;
        if (result.value.outcome === "releasing") {
          alert(mNow(msg("Turn stopped; the agent is still shutting down")), "");
        }
        if (result.value.outcome === "shared") {
          alert(
            mNow(msg("Turn stopped; the agent process kept running")),
            mNow(
              msg`${plural(
                { count: others },
                {
                  "=0": "It is shared with other working threads. Stop those to free it.",
                  one: part`It is shared with ${{ count: others }} working thread. Stop that thread to free it.`,
                  other: part`It is shared with ${{ count: others }} working threads. Stop those to free it.`,
                },
              )}`,
            ),
          );
        }
      },
    });
  }
  if (canStopTerminals) {
    actions.push({
      title: mNow(msg("Stop terminals")),
      style: "destructive",
      run: async () => {
        const result = await runAtomCommand(
          appAtomRegistry,
          terminalEnvironment.close,
          { environmentId, input: { threadId } },
          { reportFailure: false },
        );
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          alert(mNow(msg("Could not stop the terminals")), "");
        }
      },
    });
  }
  actions.push({ title: mNow(msg("OK")), style: "cancel" });
  const chosen = await showAlert(
    threadUsageText(mNow, demand),
    processSummary(activity?.thread.topProcesses ?? []),
    actions,
  );
  await actions[chosen]?.run?.();
}

export function ThreadResourceIcon(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly demand: ThreadResourceDemand;
  readonly opacity?: number;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => void showThreadResources(props.environmentId, props.threadId, props.demand)}
      layout={{ padding: 2 }}
    >
      <Icon
        name="cpu"
        size={11}
        color={props.demand.demand === "high" ? theme.warningForeground : theme.muted}
        opacity={props.opacity}
      />
    </Pressable>
  );
}

export function useThreadResourceTitle(demand: ThreadResourceDemand | null): string | null {
  const m = useMessages();
  return demand === null ? null : threadUsageText(m, demand);
}
