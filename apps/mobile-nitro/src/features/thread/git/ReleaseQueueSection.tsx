import { useAtomValue } from "@effect/atom-react";
import {
  initialReleaseDraft,
  projectInstructions,
  releaseRows,
  unreleasedWork,
} from "@t3tools/client-runtime/release-batch";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { MessageId, ThreadId, type VcsReleaseQueue } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { Fragment, type ReactNode, useState } from "react";
import { msg } from "gt-i18n";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "../../../i18n/messages.ts";
import { randomUUID } from "../../../platform/native.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import {
  environmentProjects,
  environmentThreadShells,
  threadEnvironment,
} from "../../../state/threads.ts";
import { reviewEnvironment } from "../../../state/review.ts";
import { environmentServerConfigsAtom } from "../../../state/threadList.ts";
import { vcsEnvironment } from "../../../state/vcs.ts";
import { ActivityIndicator } from "../../../ui/ActivityIndicator.tsx";
import { showAlert } from "../../../ui/uikit.ts";
import { settleThread, unsettleThread } from "../../home/threadListActions.ts";
import { GroupedSection, GroupedRow } from "../../../ui/Grouped.tsx";
import { MenuOverlay } from "../../../ui/MenuButton.tsx";
import { View } from "nitro-ui-renderer";
import { ChoiceRow, FieldRow } from "../../settings/controls.tsx";
export type OpenReleaseThread = (
  environmentId: EnvironmentThreadShell["environmentId"],
  threadId: ThreadId,
  title: string,
) => void;
type Props = {
  openThread: OpenReleaseThread;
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
function StagedFiles(props: NonNullable<ReturnType<typeof releaseRows>[number]["change"]>) {
  const m = useMessages();
  const preview = useAtomValue(
    reviewEnvironment.diffPreview({
      environmentId: props.environmentId,
      input: props.worktree
        ? { cwd: props.worktree, sourceKind: "branch-range", metadataOnly: true }
        : { cwd: props.cwd, commitSha: props.revision, metadataOnly: true },
    }),
  );
  const files = AsyncResult.getOrElse(preview, () => null)?.sources.find(
    (source) => source.kind === (props.worktree ? "branch-range" : "commit"),
  )?.files;
  if (!files)
    return (
      <GroupedRow
        title={preview._tag === "Failure" ? m(msg("File unavailable")) : m(msg("Loading…"))}
        disabled
      />
    );
  return files.map((file) => (
    <GroupedRow
      key={file.path}
      title={file.path.split("/").at(-1) ?? file.path}
      subtitle={file.path}
      detail={`+${file.additions} −${file.deletions}`}
    />
  ));
}
function QueueRows({
  openThread,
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
  const source = { environmentId: thread.environmentId, cwd, queue };
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const [draft, setDraft] = useState(initialReleaseDraft);
  const [shown, setShown] = useState<string | null>(null);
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
  const configs = useAtomValue(environmentServerConfigsAtom);
  const config = configs.get(thread.environmentId);
  const readThread = (environmentId: EnvironmentThreadShell["environmentId"], id: ThreadId) =>
    appAtomRegistry.get(environmentThreadShells.threadShellAtom({ environmentId, threadId: id }));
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
    direct: cwd === workspaceRoot ? undefined : { inspect: m(msg("Inspect files")) },
    marks: config?.environment.capabilities.releaseQueueMarks === true,
    instructions: projectInstructions(
      { ...source, projectId: projectId ?? thread.projectId },
      projects,
      (id) => configs.get(id)?.settings,
    ),
    readThread,
    onStaged: cwd === thread.worktreePath ? () => void settleThread(thread) : undefined,
    onUnstaged: (environmentId, id) => {
      const staged = readThread(environmentId, id);
      if (staged?.settledOverride === "settled") void unsettleThread(staged);
    },
    describe: (cause) => thrownErrorMessage(cause, m),
    update: (patch) => {
      setDraft((state) => ({ ...state, ...patch }));
      if (patch.error) void showAlert(m(msg("Release queue")), patch.error);
    },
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
    open: openThread,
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
      working: m(msg("Working")),
    },
  });

  if (rows.length === 0 && !draft.error) return fallback ?? null;
  const title = (name ? name + " · " : "") + m(msg("Release queue")) + " · " + queue.staged.length;
  const placeholder = m(msg("Device, simulator or test URL"));
  const target = (value: string) => setDraft((state) => ({ ...state, target: value }));
  const section = (
    <GroupedSection title={title} {...(draft.error ? { footer: draft.error } : {})}>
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
            {...(row.pending ? { accessory: <ActivityIndicator /> } : {})}
          />
        ) : (
          <Fragment key={row.key ?? row.title + row.subtitle}>
            <View>
              <ChoiceRow
                pending={row.pending === true}
                title={row.title}
                {...(row.subtitle ? { description: row.subtitle } : {})}
                selected={row.selected}
                onPress={row.onPress}
                disabled={draft.busy || !!row.disabled}
              />
              {row.menu && !draft.busy ? (
                <MenuOverlay
                  accessibilityTitle={row.title}
                  items={[
                    {
                      id: "files",
                      title: m(msg("Files")),
                      group: "",
                      on: shown === row.change?.revision,
                    },
                    ...row.menu.map((action) => ({
                      id: action.id,
                      title: action.title,
                      group: "",
                      on: false,
                      ...(action.destructive ? { destructive: true } : {}),
                      ...(action.disabled ? { disabled: true } : {}),
                    })),
                  ]}
                  onSelect={(id) => {
                    const revision = row.change?.revision ?? null;
                    if (id === "files") setShown(shown === revision ? null : revision);
                    else row.menu?.find((action) => action.id === id)?.onPress();
                  }}
                  onPress={row.disabled ? () => {} : row.onPress}
                />
              ) : null}
            </View>
            {row.change && shown === row.change.revision ? <StagedFiles {...row.change} /> : null}
          </Fragment>
        ),
      )}
    </GroupedSection>
  );
  return unreleased && fallback ? (
    <View layout={{ gap: 24 }}>
      {section}
      {fallback}
    </View>
  ) : (
    section
  );
}
