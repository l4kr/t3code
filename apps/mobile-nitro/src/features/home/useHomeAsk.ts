import { openWorkspaceSheet } from "../thread/WorkspaceSheet.tsx";
import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { useHomeAskLauncher } from "../../../../mobile/src/features/threads/useHomeAskLauncher.ts";
import type { HomeAsk } from "../../../../mobile/src/features/threads/workspaceAsk.ts";
import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { workspaceConnections, environmentOperateScopesAtom } from "../../state/threadList.ts";
import { threadEnvironment } from "../../state/threads.ts";
import { showAlert } from "../../ui/uikit.ts";
import { scheduledTaskDefaultModel } from "../settings/scheduledTaskDraft.ts";

export function useHomeAsk(visible: boolean, query: string, open: HomeAsk["open"]) {
  const m = useMessages();
  const title = m(msg("Ask"));
  const permissions = useAtomValue(environmentOperateScopesAtom);
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  return useHomeAskLauncher({
    visible,
    query,
    environments,
    uuid: randomUUID,
    canOperate: (id) => permissions.get(id)?.canOperate === true,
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
        resume: (thread) => open(thread.environmentId, thread.id, thread.title),
      });
    },
    offline: () => void showAlert(title, m(msg("Offline"))),
    failed: (cause) =>
      void showAlert(
        title,
        cause === null
          ? m(msg("No model is available on this environment."))
          : (errorDisplayMessage(cause, m) ?? String(cause)),
      ),
    scratch: (environmentId) =>
      runAtomCommand(
        appAtomRegistry,
        projectEnvironment.openScratch,
        { environmentId, input: {} },
        { reportFailure: false },
      ),
    launch: (environmentId, input) =>
      runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        { environmentId, input },
        { reportFailure: false },
      ),
    open,
  });
}
