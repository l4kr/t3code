import { attachedReleaseTarget } from "@t3tools/client-runtime/release-batch";
import { type OpenReleaseThread, ReleaseQueueSection } from "./ReleaseQueueSection.tsx";
import { View } from "nitro-ui-renderer";
import { SourceView } from "../../files/SourceView.tsx";
import { Markdown } from "../../markdown/Markdown.tsx";
import { isMarkdownPreviewFile } from "../../../../../mobile/src/features/files/filePath.ts";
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
import { msg } from "gt-i18n";
import { useMessages } from "../../../i18n/messages.ts";
import { randomUUID } from "../../../platform/native.ts";
import { appAtomRegistry } from "../../../state/registry.ts";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  serverEnvironment,
} from "../../../state/server.ts";
import { environmentProjects } from "../../../state/threads.ts";
import { GroupedSection, GroupedRow } from "../../../ui/Grouped.tsx";
import { ChoiceRow, FieldRow, TextBlock } from "../../settings/controls.tsx";
import { filesystemEnvironment } from "../../../state/filesystem.ts";
import { stagePendingTerminalLaunch } from "../../terminal/terminalLaunchContext.ts";

export function ThreadAttachments(props: {
  canLaunch: boolean;
  canWrite: boolean;
  thread: EnvironmentThreadShell;
  worktreePath: string;
  openTerminal: (id: string) => void;
  openThread: OpenReleaseThread;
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
      <GroupedSection title={m(msg("Attached repositories"))}>
        <GroupedRow
          title={m(msg("Refresh repositories"))}
          onPress={refresh}
          disabled={query.waiting}
        />
      </GroupedSection>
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
      <GroupedSection title={m(msg("Attached repositories"))} {...(error ? { footer: error } : {})}>
        {rows.map((row) => {
          if (row.type === "detail")
            return (
              <Fragment key={row.key}>
                <TextBlock lines={row.lines} />
                {row.key.endsWith("-details") ? reader : null}
              </Fragment>
            );
          if (row.type === "field")
            return (
              <FieldRow
                key={row.key}
                placeholder={row.placeholder}
                defaultValue={row.value}
                onChange={row.change}
              />
            );
          return row.selected === undefined ? (
            <GroupedRow
              key={row.key}
              title={row.title}
              {...(row.subtitle ? { subtitle: row.subtitle } : {})}
              onPress={row.press}
              disabled={pending || !!row.disabled}
            />
          ) : (
            <ChoiceRow
              key={row.key}
              title={row.title}
              selected={row.selected}
              {...(row.subtitle ? { description: row.subtitle } : {})}
              onPress={row.press}
              disabled={pending || !!row.disabled}
            />
          );
        })}
      </GroupedSection>
      {release ? (
        <ReleaseQueueSection
          key={JSON.stringify([release.projectId, release.cwd])}
          thread={thread}
          {...release}
          canLaunch={props.canLaunch}
          openThread={props.openThread}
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
      <GroupedRow
        title={m(msg("Files")) + " · " + entry.baseline.slice(0, 8)}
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
      <GroupedRow
        title={"‹ " + (path || entry.name) + " · " + entry.baseline.slice(0, 8)}
        onPress={() => navigate(path === "" ? null : path.split("/").slice(0, -1).join("/"))}
      />
      {result.waiting ? (
        <GroupedRow title={m(msg("Loading…"))} disabled />
      ) : !file ||
        file.baseline !== entry.baseline ||
        file.content.includes("\0") ||
        AsyncResult.isFailure(result) ? (
        <GroupedRow
          title={m(msg("File unavailable")) + " · " + m(msg("Retry"))}
          onPress={refresh}
        />
      ) : file.entries ? (
        file.entries.map(({ name, directory }) => (
          <GroupedRow
            key={name}
            title={name + (directory ? "/" : "")}
            onPress={() => navigate(path ? path + "/" + name : name)}
          />
        ))
      ) : (
        <>
          {markdown ? (
            <GroupedRow
              title={source ? m(msg("Read")) : m(msg("Source"))}
              onPress={() => setSource(!source)}
            />
          ) : null}
          {markdown && !source ? (
            <Markdown text={file.content} />
          ) : (
            <View layout={{ height: 380 }}>
              <SourceView path={path} contents={file.content} wordWrap />
            </View>
          )}
        </>
      )}
      {file?.truncated ? <GroupedRow title={m(msg("File too large"))} disabled /> : null}
    </>
  );
}
