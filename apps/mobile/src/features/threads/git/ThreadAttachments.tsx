import { attachedReleaseTarget } from "@t3tools/client-runtime/release-batch";
import { AttachedReleaseQueue } from "./ReleaseQueueSection";
import { View } from "react-native";
import { SourceFileSurface } from "../../files/SourceFileSurface";
import { useMarkdownPreviewStyles } from "../../files/FileMarkdownPreview";
import { SelectableMarkdownText } from "../../../native/SelectableMarkdownText";
import { isMarkdownPreviewFile } from "../../files/filePath";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  runAtomCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  initialAttachmentSelection,
  threadAttachmentRows,
  type ThreadRepositorySection,
} from "@t3tools/client-runtime/state/thread-repositories";
import {
  AuthFilesystemReadScope,
  type ThreadRepositoryAttachment,
  AuthTerminalOperateScope,
  type ThreadRepositoryChange,
} from "@t3tools/contracts";
import { nextTerminalId } from "@t3tools/shared/terminalLabels";
import { AsyncResult } from "effect/reactivity";
import { Fragment, useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { AppTextInput, AppText as Text } from "../../../components/ui/AppText";
import { ListRow } from "../../../components/ui/ListRow";
import { ListSection } from "../../../components/ui/ListSection";
import { uuidv4 as randomUUID } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentProjects } from "../../../state/projects";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../../state/session";
import { filesystemEnvironment } from "../../../state/filesystem";
import { stagePendingTerminalLaunch } from "../../terminal/terminalLaunchContext";

export function ThreadAttachments(props: {
  canLaunch: boolean;
  canWrite: boolean;
  thread: EnvironmentThreadShell;
  worktreePath: string;
  openTerminal: (id: string) => void;
  openGit: (section: ThreadRepositorySection) => void;
}) {
  const m = useMessages();
  const { thread, worktreePath } = props;
  const { environmentId, id: threadId, projectId } = thread;
  const atom = filesystemEnvironment.taskFolder({
    environmentId,
    input: { threadId, worktreePath },
  });
  const refresh = useAtomRefresh(atom);
  const query = useAtomValue(atom);
  const folder = AsyncResult.getOrElse(query, () => null);
  const attachments = folder?.attachments;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const settings = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings;
  const command = filesystemEnvironment.changeThreadRepository;
  const permitted = useAtomValue(command.permissionAtom(environmentId));
  const canRun = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [draft, setDraft] = useState(initialAttachmentSelection);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canChange = permitted && thread.archivedAt === null && thread.worktreePath === worktreePath;
  const change = async (request: ThreadRepositoryChange) => {
    if (!canChange || busy || query.waiting) return;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      command,
      { environmentId, input: { threadId, ...request } },
      { reportFailure: false },
    );
    setBusy(false);
    refresh();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result))
        setError(
          errorDisplayMessage(squashAtomCommandFailure(result), m) ??
            m(msg("Could not update repositories")),
        );
      return;
    }
    const expanded =
      result.value.find((item) => item.projectId === request.projectId)?.attachmentId ?? null;
    setDraft({ ...initialAttachmentSelection, expanded });
  };
  if (!attachments)
    return query._tag === "Failure" ? (
      <ListSection title={m(msg("Attached repositories"))}>
        <ListRow
          label={m(msg("Refresh repositories"))}
          onPress={refresh}
          disabled={query.waiting}
        />
      </ListSection>
    ) : null;
  const rows = threadAttachmentRows(
    {
      environmentId,
      projectId,
      worktreePath,
      attachments,
      projects,
      settings,
      draft,
      canChange,
      canRun,
      refresh,
      change: (request) => void change(request),
      update: (patch) => {
        setError(null);
        setDraft((current) => ({ ...current, ...patch }));
      },
      openGit: props.openGit,
      run: (launch) => {
        if (
          !readEnvironmentScope(environmentId, AuthTerminalOperateScope) ||
          !appAtomRegistry.get(command.permissionAtom(environmentId))
        )
          return;
        const terminalId = nextTerminalId([], randomUUID());
        stagePendingTerminalLaunch({ target: { environmentId, threadId, terminalId }, launch });
        props.openTerminal(terminalId);
      },
    },
    m,
  );
  if (!rows.length) return null;
  const pending = busy || query.waiting;
  const expanded = attachments.find((item) => item.attachmentId === draft.expanded);
  const release =
    props.canWrite && thread.archivedAt === null && thread.worktreePath === worktreePath
      ? attachedReleaseTarget({ attachment: expanded, worktreePath, environmentId, projects })
      : null;
  const reader =
    canRead &&
    folder?.canBrowseRevisions &&
    expanded &&
    expanded.available !== false &&
    expanded.threadWorktreePath === worktreePath ? (
      <RevisionBrowser key={expanded.attachmentId} entry={expanded} thread={thread} />
    ) : null;
  return (
    <>
      <ListSection title={m(msg("Attached repositories"))} {...(error ? { footer: error } : {})}>
        {rows.map((row) => {
          if (row.type === "detail")
            return (
              <Fragment key={row.key}>
                <Text selectable className="px-4 py-3 font-mono text-xs text-foreground-secondary">
                  {row.lines.join("\n")}
                </Text>
                {row.key.endsWith("-details") ? reader : null}
              </Fragment>
            );
          if (row.type === "field")
            return (
              <AppTextInput
                key={row.key}
                placeholder={row.placeholder}
                accessibilityLabel={row.placeholder}
                className="px-4 py-3"
                value={row.value}
                maxLength={320}
                editable={!busy}
                onChangeText={row.change}
              />
            );
          return (
            <ListRow
              key={row.key}
              label={row.title}
              {...(row.subtitle ? { description: row.subtitle } : {})}
              {...(row.selected === undefined ? {} : { selected: row.selected })}
              disabled={pending || !!row.disabled}
              onPress={row.press}
            />
          );
        })}
      </ListSection>
      {release ? (
        <AttachedReleaseQueue
          key={JSON.stringify([release.projectId, release.cwd])}
          thread={thread}
          {...release}
          canLaunch={props.canLaunch}
        />
      ) : null}
    </>
  );
}

function RevisionBrowser({
  entry,
  thread,
}: {
  entry: ThreadRepositoryAttachment;
  thread: EnvironmentThreadShell;
}) {
  const m = useMessages();
  const [path, setPath] = useState<string | null>(null);
  if (path === null)
    return (
      <ListRow
        label={m(msg("Files")) + " · " + entry.baseline.slice(0, 8)}
        onPress={() => setPath("")}
      />
    );
  return <RevisionPage key={path} entry={entry} thread={thread} path={path} navigate={setPath} />;
}

function RevisionPage({
  entry,
  thread,
  path,
  navigate,
}: {
  entry: ThreadRepositoryAttachment;
  thread: EnvironmentThreadShell;
  path: string;
  navigate: (next: string | null) => void;
}) {
  const m = useMessages();
  const [source, setSource] = useState(false);
  const styles = useMarkdownPreviewStyles();
  const atom = filesystemEnvironment.readThreadRepository({
    environmentId: thread.environmentId,
    input: { threadId: thread.id, attachmentId: entry.attachmentId, ...(path ? { path } : {}) },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const file = AsyncResult.getOrElse(result, () => null);
  const markdown = isMarkdownPreviewFile(path);
  return (
    <>
      <ListRow
        label={"‹ " + (path || entry.name) + " · " + entry.baseline.slice(0, 8)}
        onPress={() => navigate(path === "" ? null : path.split("/").slice(0, -1).join("/"))}
      />
      {result.waiting ? (
        <Text className="px-4 py-3">{m(msg("Loading…"))}</Text>
      ) : !file ||
        file.baseline !== entry.baseline ||
        file.content.includes("\0") ||
        AsyncResult.isFailure(result) ? (
        <ListRow label={m(msg("File unavailable")) + " · " + m(msg("Retry"))} onPress={refresh} />
      ) : file.entries ? (
        file.entries.map(({ name, directory }) => (
          <ListRow
            key={name}
            label={name + (directory ? "/" : "")}
            onPress={() => navigate(path ? path + "/" + name : name)}
          />
        ))
      ) : (
        <>
          {markdown ? (
            <ListRow
              label={source ? m(msg("Read")) : m(msg("Source"))}
              onPress={() => setSource(!source)}
            />
          ) : null}
          {markdown && !source ? (
            <SelectableMarkdownText markdown={file.content} textStyle={styles.nativeTextStyle} />
          ) : (
            <View style={{ height: 380 }}>
              <SourceFileSurface embedded contents={file.content} path={path} />
            </View>
          )}
        </>
      )}
      {file?.truncated ? <Text className="px-4 py-3">{m(msg("File too large"))}</Text> : null}
    </>
  );
}
