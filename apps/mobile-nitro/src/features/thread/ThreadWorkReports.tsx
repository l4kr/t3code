import { environmentSession } from "../../state/server.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createWorkRevisionAtom,
  presentThreadWork,
} from "@t3tools/client-runtime/state/filesystem";
import type { ScopedThreadRef, ThreadWork } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { type ReactNode, useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { filesystemEnvironment } from "../../state/filesystem.ts";
import { formatQueryError } from "../../state/forge.ts";
import {
  environmentProjects,
  environmentThreadShells,
  projectAtomOrNone,
} from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const workRevisionAtom = createWorkRevisionAtom({
  shells: environmentThreadShells,
  projects: environmentProjects,
  sessions: environmentSession,
  files: filesystemEnvironment,
  vcs: vcsEnvironment,
});

function WorkReport({ work, threadRef }: { work: ThreadWork; threadRef: ScopedThreadRef }) {
  const { environmentId } = threadRef;
  const revision = useAtomValue(workRevisionAtom(threadRef, work));
  const project = useAtomValue(projectAtomOrNone(environmentId, work.projectId));
  const theme = useTheme();
  const { progress, attention, kind, workers, revisionWarning } = presentThreadWork(
    work,
    useMessages(),
    revision,
  );
  const [expanded, setExpanded] = useState(false);
  return (
    <View
      layout={{ gap: 8, padding: 12, borderWidth: 1 }}
      style={{ cornerRadius: 12, borderColor: theme.separator }}
    >
      <Pressable onPress={() => setExpanded(!expanded)} layout={{ minHeight: 44, gap: 4 }}>
        <View layout={{ flexDirection: "row", gap: 8 }}>
          <Text
            layout={{ flex: 1 }}
            numberOfLines={0}
            fontWeight="semibold"
            fontSize={15}
            color={theme.foreground}
          >
            {expanded ? "▾ " : "▸ "}
            {work.task}
          </Text>
          <Text fontSize={14} color={theme.foreground}>
            {progress}
          </Text>
        </View>
        <Text numberOfLines={0} fontSize={12} color={theme.muted}>
          {project?.title ?? work.projectId} · {kind} · {work.target}
          {revisionWarning ? ` · ${revisionWarning}` : ""}
        </Text>
        {attention ? (
          <Text numberOfLines={0} fontSize={14} color={theme.danger}>
            {attention}
          </Text>
        ) : null}
      </Pressable>
      {expanded ? (
        <View layout={{ gap: 12 }}>
          <Text numberOfLines={0} fontSize={12} color={theme.muted}>
            {work.revision}
          </Text>
          {workers.map((worker) => (
            <View key={worker.worker} layout={{ gap: 4, paddingLeft: 8 }}>
              <Text numberOfLines={0} fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {worker.worker} · {worker.host}
              </Text>
              <Text numberOfLines={0} fontSize={12} color={theme.muted}>
                {worker.label} · {worker.range}
              </Text>
              {worker.dependencies ? (
                <Text numberOfLines={0} fontSize={12} color={theme.muted}>
                  {worker.dependencies}
                </Text>
              ) : null}
              <Text numberOfLines={0} fontSize={14} color={theme.foreground}>
                {worker.message}
              </Text>
              <Text numberOfLines={0} fontSize={12} color={theme.muted}>
                {worker.time}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function ThreadWorkReports({
  target,
  empty,
}: {
  target: ScopedThreadRef;
  empty: ReactNode;
}) {
  const theme = useTheme();
  const m = useMessages();
  const atom = filesystemEnvironment.threadWork({
    environmentId: target.environmentId,
    input: { threadId: target.threadId },
  });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const data = AsyncResult.getOrElse(result, () => null);
  const error = result._tag === "Failure" ? formatQueryError(result.cause, m) : null;
  if (!data?.length && !error) return result.waiting ? null : empty;
  return (
    <View layout={{ gap: 8 }}>
      <Text fontSize={15} fontWeight="semibold" color={theme.foreground}>
        {m(msg("Agent-reported work"))}
      </Text>
      {error ? (
        <Text numberOfLines={0} fontSize={14} color={theme.danger}>
          {error}
        </Text>
      ) : null}
      {data?.map((work) => (
        <WorkReport
          key={JSON.stringify([
            target.environmentId,
            work.threadId,
            work.projectId,
            work.attachmentId,
            work.task,
            work.kind,
            work.revision,
            work.target,
          ])}
          work={work}
          threadRef={target}
        />
      ))}
      <Button
        label={m(msg("Refresh work reports"))}
        compact
        tone="text"
        disabled={result.waiting}
        onPress={refresh}
      />
    </View>
  );
}
