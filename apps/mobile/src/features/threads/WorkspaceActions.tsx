import { hasReleaseChanges } from "@t3tools/client-runtime/release-batch";
import { openWorkspaceSheet } from "./WorkspaceSheet";
import { useHardwareKeyboardCommand } from "../keyboard/hardwareKeyboardCommands";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { requestThreadMessageJump } from "./threadMessageJump";
import { askFromThread } from "./workspaceAsk";
import { uuidv4 } from "../../lib/uuid";
import { projectEnvironment } from "../../state/projects";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { StageSheet } from "./StageSheet";
import { stageReview, type StageChoice, type StageProposal } from "./releaseSelection";
import { useGT, useMessages } from "gt-react-native";
import { type ComponentRef, useRef, useState } from "react";
import { ScrollView } from "react-native";

import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useThreadListActions } from "../home/useThreadListActions";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useEnvironmentQuery } from "../../state/query";
import {
  deferredReviewsAtom,
  reviewAvailable,
  reviewDeferred,
  workspaceBrief,
  workspaceReview,
} from "./workspaceQueue";

export interface WorkspaceTools {
  readonly releaseCwd?: string | null | undefined;
  readonly onOpenFiles?: (() => void) | undefined;
  readonly onOpenGit?: (() => void) | undefined;
  readonly onOpenTerminal?: (() => void) | undefined;
}

export function WorkspaceActions(
  props: WorkspaceTools & {
    thread: EnvironmentThreadShell;
    machine: string | null;
    send: (() => Promise<boolean>) | null;
    canOperate: boolean;
  },
) {
  const gt = useGT();
  const navigation = useNavigation();
  const select = useSelectWorkspaceDetail();
  const selectTab = useSelectWorkspaceTab();
  const { settleThread } = useThreadListActions();
  const lock = useRef(false);
  const mounted = useRef<ComponentRef<typeof ScrollView>>(null);
  const thread = props.thread;
  const m = useMessages();
  const isAsk = useAtomValue(environmentThreadShells.askThreadShellsAtom, (rows) =>
    rows.some((row) => row.environmentId === thread.environmentId && row.id === thread.id),
  );
  const canStage = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(thread.environmentId));
  const change = useAtomCommand(vcsEnvironment.releaseQueue, { reportFailure: false });
  const focused = () => mounted.current !== null && navigation.isFocused();
  const ref = { environmentId: thread.environmentId, threadId: thread.id };
  const deferred = reviewDeferred(thread, useAtomValue(deferredReviewsAtom));
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata);
  const review = () =>
    workspaceReview({
      current: thread,
      saveDisposition: async (later) => {
        if (!thread.latestRun) return false;
        const result = await updateMetadata({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            resultDisposition: { runId: thread.latestRun.runId, later },
          },
        });
        return result._tag === "Success";
      },
      lock,
      registry: appAtomRegistry,
      shells: environmentThreadShells.liveNavigationThreadShellsAtom,
      focused,
      open: (target) =>
        select({
          name: "Thread",
          params: { environmentId: target.environmentId, threadId: target.id },
        }),
    });
  const brief = () => {
    const result = workspaceBrief(
      thread,
      appAtomRegistry.get(environmentThreadDetails.visibleTurnItemsAtom(ref)),
      props.machine,
      {
        goal: gt`Goal`,
        update: gt`Latest update`,
        checks: gt`Checks`,
        error: gt`Error`,
        approval: gt`Approval needed`,
        input: gt`Input needed`,
        command: gt`Command`,
        decision: gt`Reply`,
      },
      m,
    );
    openWorkspaceSheet({
      kind: "brief",
      title: thread.title,
      environmentId: thread.environmentId,
      ...result,
      jump: (source) => {
        if (focused())
          requestThreadMessageJump(
            scopedThreadKey(thread.environmentId, thread.id),
            source.messageId,
          );
      },
    });
  };
  const [proposal, setProposal] = useState<{
    preview: StageProposal;
    finish: (choice: StageChoice) => void;
  } | null>(null);
  const stage = (cwd: string) =>
    review().stage(
      () =>
        stageReview({
          thread,
          cwd,
          focused,
          change,
          failed: (cause) =>
            Dialog.alert(
              gt`Stage for release`,
              errorDisplayMessage(cause, m) ?? gt`Release queue unavailable`,
            ),
          empty: () => Dialog.alert(gt`No changes`),
          confirm: (preview) =>
            new Promise<StageChoice>((resolve) =>
              setProposal({
                preview,
                finish: (choice) => {
                  setProposal(null);
                  resolve(choice);
                },
              }),
            ),
        }),
      () => settleThread(thread),
    );
  const scratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });
  const launch = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const ask = () => {
    const environmentId = thread.environmentId;
    openWorkspaceSheet({
      kind: "ask",
      title: gt`Ask` + " · " + (props.machine ?? environmentId),
      environmentId,
      initial: "",
      current: isAsk ? thread.id : undefined,
      resume: (target) => {
        if (focused() && target.id !== thread.id)
          select({ name: "Thread", params: { environmentId, threadId: target.id } });
      },
      send: (text) =>
        askFromThread({
          environmentId,
          thread,
          text,
          uuid: uuidv4,
          lock,
          focused,
          scratch: () => scratch({ environmentId, input: {} }),
          launch: (input) => launch({ environmentId, input }),
          failed: (cause) => Dialog.alert(gt`Ask`, errorDisplayMessage(cause, m) ?? String(cause)),
          open: (threadId) => {
            select({ name: "Thread", params: { environmentId, threadId } });
          },
        }),
    });
  };
  const cwd = props.releaseCwd;
  const status = useEnvironmentQuery(
    cwd ? vcsEnvironment.status({ environmentId: thread.environmentId, input: { cwd } }) : null,
  ).data;
  const send = props.send;
  const reviewing = props.canOperate && !isAsk && reviewAvailable(thread);
  const buttons = [
    { id: "brief", label: gt`Brief`, icon: "info.circle" },
    ...(reviewing && !deferred
      ? ([
          ...(canStage && cwd && hasReleaseChanges(status)
            ? [{ id: "stage", label: gt`Stage & next`, icon: "square.stack" } as const]
            : []),
          ...(send ? [{ id: "reply", label: gt`Reply & next`, icon: "arrow.up" } as const] : []),
          { id: "settle", label: gt`Settle & next`, icon: "checkmark" },
          { id: "later", label: gt`Later`, icon: "clock" },
          { id: "skip", label: gt`Skip`, icon: "forward" },
        ] as const)
      : []),
  ] as const;
  const shortcuts = [
    ...buttons.map((button) => button.id),
    ...(props.canOperate ? ["ask" as const] : []),
  ];
  const invoke = (id: (typeof shortcuts)[number]) => {
    switch (id) {
      case "brief":
        brief();
        break;
      case "stage":
        if (cwd) void stage(cwd);
        break;
      case "reply":
        if (send) void review().advance(send);
        break;
      case "settle":
        void review().advance(() => settleThread(thread));
        break;
      case "later":
        void review().later();
        break;
      case "skip":
        void review().skip();
        break;
      case "ask":
        void ask();
        break;
    }
  };
  useHardwareKeyboardCommand(proposal ? [] : shortcuts, (command) => {
    if (!focused()) return false;
    const shortcut = shortcuts.find((id) => id === command);
    if (!shortcut) return false;
    invoke(shortcut);
    return true;
  });
  return (
    <ScrollView
      ref={mounted}
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ gap: 8, paddingVertical: 5 }}
    >
      {proposal ? <StageSheet {...proposal} /> : null}
      {buttons.map((button) => (
        <Chip
          key={button.id}
          label={button.label}
          icon={button.icon}
          onPress={() => invoke(button.id)}
        />
      ))}
      {reviewing && deferred ? (
        <Chip
          label={gt`Back to Ready`}
          icon="arrow.uturn.backward"
          onPress={() => review().undo()}
        />
      ) : null}
      {props.onOpenFiles ? (
        <Chip label={gt`Files`} icon="folder" onPress={props.onOpenFiles} />
      ) : null}
      {props.onOpenGit ? (
        <Chip
          label={gt`Git`}
          icon="point.topleft.down.curvedto.point.bottomright.up"
          onPress={props.onOpenGit}
        />
      ) : null}
      {props.onOpenTerminal ? (
        <Chip label={gt`Terminal`} icon="terminal" onPress={props.onOpenTerminal} />
      ) : null}
      {props.canOperate ? (
        <Chip label={gt`Ask`} icon="questionmark.circle" onPress={() => void ask()} />
      ) : null}
      <Chip label={gt`Workflows`} icon="flowchart" onPress={() => selectTab("workflows")} />
    </ScrollView>
  );
}
