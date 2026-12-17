import { openWorkspaceSheet } from "../threads/WorkspaceSheet";
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironment } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { scheduledTaskDefaultModel } from "../settings/scheduledTaskDraft";
import { useHomeAskLauncher } from "../threads/useHomeAskLauncher";
import type { OpenThread } from "./HostPressurePill";

export function useHomeAsk(props: {
  visible: boolean;
  searchQuery: string;
  onOpenThread: OpenThread;
}) {
  const gt = useGT();
  const messages = useMessages();
  const permissions = useAtomValue(threadRowPermissionsAtom);
  const environments = useWorkspaceEnvironments();
  const scratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const launch = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const title = gt`Ask`;
  return useHomeAskLauncher({
    visible: props.visible,
    query: props.searchQuery,
    environments,
    uuid: uuidv4,
    canOperate: (id) => permissions.get(id)?.canOperateThread === true,
    config: (id) => appAtomRegistry.get(serverEnvironment.configValueAtom(id)) ?? null,
    defaultModel: scheduledTaskDefaultModel,
    prompt: (hosts, initial, send) => {
      const first = hosts[0];
      if (!first) return;
      openWorkspaceSheet({
        kind: "ask",
        title,
        initial,
        send,
        hosts,
        environmentId: first.environmentId,
        resume: (thread) =>
          props.onOpenThread({ environmentId: thread.environmentId, threadId: thread.id }),
      });
    },
    offline: () => Dialog.alert(title, gt`Offline`),
    failed: (cause) =>
      Dialog.alert(
        title,
        cause === null
          ? gt`No model is available on this environment.`
          : (errorDisplayMessage(cause, messages) ?? String(cause)),
      ),
    scratch: (environmentId) => scratch({ environmentId, input: {} }),
    launch: (environmentId, input) => launch({ environmentId, input }),
    open: (environmentId, threadId) => props.onOpenThread({ environmentId, threadId }),
  });
}
