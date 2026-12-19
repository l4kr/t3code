import { useAtomValue } from "@effect/atom-react";
import {
  initialReleaseDraft,
  releaseRows,
  unreleasedWork,
} from "@t3tools/client-runtime/release-batch";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { MessageId, ThreadId, type VcsReleaseQueue } from "@t3tools/contracts";
import { type ReactNode, useState } from "react";
import { msg } from "gt-i18n";
import { AsyncResult } from "effect/reactivity";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import type { DetailRoutes } from "../../../routes.ts";
import { useMessages } from "../../../i18n/messages.ts";
import { randomUUID } from "../../../platform/native.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../../state/threads.ts";
import { vcsEnvironment } from "../../../state/vcs.ts";
import { GroupedSection, GroupedRow } from "../../../ui/Grouped.tsx";
import { MenuOverlay } from "../../../ui/MenuButton.tsx";
import { View } from "nitro-ui-renderer";
import { ChoiceRow, FieldRow } from "../../settings/controls.tsx";
type Props = {
  name?: string;
  projectId?: EnvironmentThreadShell["projectId"];
  thread: EnvironmentThreadShell;
  cwd: string;
  workspaceRoot: string;
  canLaunch: boolean;
  fallback?: ReactNode;
};
export function ReleaseQueueSection(props: Props) {
  const status = useAtomValue(
    vcsEnvironment.projectReleases({
      environmentId: props.thread.environmentId,
      input: { cwd: props.cwd },
    }),
  );
  const releases = AsyncResult.getOrElse(status, () => null);
  return releases?.releaseQueue ? (
    <QueueRows {...props} queue={releases.releaseQueue} unreleased={unreleasedWork(releases)} />
  ) : null;
}
function QueueRows({
  thread,
  projectId,
  name,
  cwd,
  workspaceRoot,
  queue,
  canLaunch,
  fallback,
  unreleased,
}: Props & { queue: VcsReleaseQueue; unreleased: ReturnType<typeof unreleasedWork> }) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const source = { environmentId: thread.environmentId, cwd, queue };
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const [draft, setDraft] = useState(() => initialReleaseDraft(source));
  const current = queue.current;
  const coordinator = useAtomValue(
    environmentThreadShells.threadShellAtom({
      environmentId: current?.owner ?? thread.environmentId,
      threadId: current?.threadId ?? thread.id,
    }),
  );
  const status = useAtomValue(
    vcsEnvironment.status({ environmentId: thread.environmentId, input: { cwd } }),
  );
  const rows = releaseRows({
    projectId,
    source,
    thread,
    status: AsyncResult.getOrElse(status, () => null),
    workspaceRoot,
    canLaunch,
    unreleased,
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
    open: (environmentId, threadId, title) =>
      navigation.push("Thread", { environmentId, threadId, title, subtitle: cwd }),
    copy: {
      retry: m(msg("Retry")),
      first: m(msg("Deploy first")),
      shipPreview: m(msg("Ship preview")),
      feature: m(msg("Only this feature")),
      open: m(msg("Open thread")),
      stage: m(msg("Stage for release")),
      replace: m(msg("Replace staged change")),
      noChanges: m(msg("No changes")),
      unstage: m(msg("Unstage")),
      remove: m(msg("Remove")),
      attach: m(msg("Add repository")),
      preview: m(msg("Preview")),
      merge: m(msg("Merge")),
      ship: m(msg("Ship")),
      lock: m(msg("Release lock")),
      active: m(msg("Release in progress")),
      empty: m(msg("No staged changes")),
      unconfirmed: m(msg("Unconfirmed")),
      unavailable: m(msg("Release queue unavailable")),
    },
  });

  if (rows.length === 0 && !draft.error) return fallback ?? null;
  const title = (name ? name + " · " : "") + m(msg("Release queue")) + " · " + queue.staged.length;
  const placeholder = m(msg("Device, simulator or test URL"));
  const target = (value: string) => setDraft((state) => ({ ...state, target: value }));
  return (
    <GroupedSection title={title} footer={draft.error}>
      {draft.preview ? (
        <FieldRow placeholder={placeholder} defaultValue={draft.target} onChange={target} />
      ) : null}
      {rows.map((row) =>
        row.selected === undefined ? (
          <GroupedRow
            key={row.key ?? row.title + row.subtitle}
            title={row.title}
            {...(row.subtitle ? { subtitle: row.subtitle } : {})}
            onPress={row.onPress}
            disabled={draft.busy || !!row.disabled}
          />
        ) : (
          <View key={row.key ?? row.title + row.subtitle}>
            <ChoiceRow
              title={row.title}
              {...(row.subtitle ? { description: row.subtitle } : {})}
              selected={row.selected}
              onPress={row.onPress}
              disabled={draft.busy || !!row.disabled}
            />
            {row.menu && !draft.busy ? (
              <MenuOverlay
                accessibilityTitle={row.title}
                items={row.menu.map((action) => ({
                  id: action.id,
                  title: action.title,
                  group: "",
                  on: false,
                  ...(action.destructive ? { destructive: true } : {}),
                  ...(action.disabled ? { disabled: true } : {}),
                }))}
                onSelect={(id) => row.menu?.find((action) => action.id === id)?.onPress()}
                onPress={row.disabled ? () => {} : row.onPress}
              />
            ) : null}
          </View>
        ),
      )}
    </GroupedSection>
  );
}
