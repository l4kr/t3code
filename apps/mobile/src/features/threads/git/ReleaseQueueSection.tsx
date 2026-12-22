import { useEnvironmentQuery } from "../../../state/query";
import { useAtomValue } from "@effect/atom-react";
import {
  initialReleaseDraft,
  projectInstructions,
  releaseRows,
} from "@t3tools/client-runtime/release-batch";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { MessageId, ThreadId, type VcsReleaseQueue } from "@t3tools/contracts";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { AppTextInput } from "../../../components/ui/AppText";
import { ListSection } from "../../../components/ui/ListSection";
import { Menu } from "../../../components/ui/Menu";
import { ListRow } from "../../../components/ui/ListRow";
import { uuidv4 as randomUUID } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentProjects } from "../../../state/projects";
import { environmentServerConfigsAtom } from "../../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../../state/threads";
import { vcsEnvironment } from "../../../state/vcs";
import { useOpenLinkedThread } from "../useOpenLinkedThread";
type Props = {
  name?: string;
  projectId?: EnvironmentThreadShell["projectId"];
  thread: EnvironmentThreadShell;
  cwd: string;
  workspaceRoot: string;
  canLaunch: boolean;
};
export function AttachedReleaseQueue(props: Props) {
  const status = useEnvironmentQuery(
    vcsEnvironment.projectReleases({
      environmentId: props.thread.environmentId,
      input: { cwd: props.cwd },
    }),
  );
  const queue = status.data?.releaseQueue;
  return queue ? <ReleaseQueueSection {...props} queue={queue} /> : null;
}
export function ReleaseQueueSection({
  thread,
  projectId,
  name,
  cwd,
  workspaceRoot,
  queue,
  canLaunch,
}: Props & { queue: VcsReleaseQueue }) {
  const gt = useGT();
  const openThread = useOpenLinkedThread();
  const source = { environmentId: thread.environmentId, cwd, queue };
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const [draft, setDraft] = useState(initialReleaseDraft);
  const current = queue.current;
  const coordinator = useAtomValue(
    environmentThreadShells.threadShellAtom({
      environmentId: current?.owner ?? thread.environmentId,
      threadId: current?.threadId ?? thread.id,
    }),
  );
  const status = useEnvironmentQuery(
    vcsEnvironment.status({ environmentId: thread.environmentId, input: { cwd } }),
  );
  const configs = useAtomValue(environmentServerConfigsAtom);
  const rows = releaseRows({
    instructions: projectInstructions(
      { ...source, projectId: projectId ?? thread.projectId },
      projects,
      (id) => configs.get(id)?.settings,
    ),
    readThread: (environmentId, threadId) =>
      appAtomRegistry.get(environmentThreadShells.threadShellAtom({ environmentId, threadId })),
    projectId,
    source,
    thread,
    status: status.data,
    workspaceRoot,
    canLaunch,
    coordinator,
    projects,
    draft,
    update: (patch) => setDraft((state) => ({ ...state, ...patch })),
    change: async (repo, action) => {
      const result = await runAtomCommand(appAtomRegistry, vcsEnvironment.releaseQueue, {
        environmentId: repo.environmentId,
        input: { cwd: repo.cwd, action },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return result.value;
    },
    launch: (command) => runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, command),
    read: async (environmentId, root) => {
      const result = await runAtomCommand(appAtomRegistry, vcsEnvironment.refreshProjectReleases, {
        environmentId,
        input: { cwd: root },
      });
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      return result.value.releaseQueue;
    },
    threadId: () => ThreadId.make(randomUUID()),
    messageId: () => MessageId.make(randomUUID()),
    open: (environmentId, threadId) => openThread({ environmentId, threadId }),
    copy: {
      retry: gt`Retry`,
      first: gt`Deploy first`,
      shipPreview: gt`Ship preview`,
      feature: gt`Only this feature`,
      open: gt`Open thread`,
      stage: gt`Stage for release`,
      replace: gt`Replace staged change`,
      noChanges: gt`No changes`,
      unstage: gt`Unstage`,
      remove: gt`Remove`,
      attach: gt`Add repository`,
      preview: gt`Preview`,
      merge: gt`Merge`,
      ship: gt`Ship`,
      lock: gt`Release lock`,
      active: gt`Release in progress`,
      empty: gt`No staged changes`,
      unconfirmed: gt`Unconfirmed`,
      unavailable: gt`Release queue unavailable`,
      working: gt`Working`,
    },
  });

  const title = (name ? name + " · " : "") + gt`Release queue` + " · " + queue.staged.length;
  const placeholder = gt`Device, simulator or test URL`;
  const target = (value: string) => setDraft((state) => ({ ...state, target: value }));
  return (
    <ListSection title={title} footer={draft.error}>
      {draft.preview ? (
        <AppTextInput
          className="px-4 py-3"
          placeholder={placeholder}
          value={draft.target}
          onChangeText={target}
        />
      ) : null}
      {rows.map((row) => {
        const item = (
          <ListRow
            key={row.key ?? row.title + row.subtitle}
            label={row.title}
            {...(row.subtitle ? { description: row.subtitle } : {})}
            {...(row.selected === undefined ? {} : { selected: row.selected })}
            disabled={draft.busy || !!row.disabled}
            onPress={row.onPress}
          />
        );
        const menu = row.menu;
        return menu && !draft.busy ? (
          <Menu
            key={row.key ?? row.title + row.subtitle}
            shouldOpenOnLongPress
            title={row.title}
            actions={menu.map((action) => ({
              id: action.id,
              title: action.title,
              attributes: { destructive: !!action.destructive, disabled: !!action.disabled },
            }))}
            onPressAction={({ nativeEvent }) =>
              menu.find((action) => action.id === nativeEvent.event)?.onPress()
            }
          >
            {item}
          </Menu>
        ) : (
          item
        );
      })}
    </ListSection>
  );
}
