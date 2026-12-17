import { environmentSession } from "../../state/session";
import { vcsEnvironment } from "../../state/vcs";
import { environmentThreadShells } from "../../state/threads";
import { environmentProjects } from "../../state/projects";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  createWorkRevisionAtom,
  presentThreadWork,
} from "@t3tools/client-runtime/state/filesystem";
import type { ScopedThreadRef, ThreadWork } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useProject } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentQuery } from "../../state/query";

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
  const project = useProject(scopeProjectRef(environmentId, work.projectId));
  const { progress, attention, kind, workers, revisionWarning } = presentThreadWork(
    work,
    useMessages(),
    revision,
  );
  const [expanded, setExpanded] = useState(false);
  return (
    <View className="gap-2 rounded-xl border border-border p-3">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="min-h-11 gap-1"
      >
        <View className="flex-row gap-2">
          <Text className="flex-1 font-t3-medium">
            {expanded ? "▾ " : "▸ "}
            {work.task}
          </Text>
          <Text className="text-sm tabular-nums">{progress}</Text>
        </View>
        <Text className="text-xs text-foreground-muted">
          {project?.title ?? work.projectId} · {kind} · {work.target}
          {revisionWarning ? ` · ${revisionWarning}` : ""}
        </Text>
        {attention ? <Text className="text-sm text-danger-foreground">{attention}</Text> : null}
      </Pressable>
      {expanded ? (
        <View className="gap-3">
          <Text selectable className="font-mono text-xs text-foreground-muted">
            {work.revision}
          </Text>
          {workers.map((worker) => (
            <View key={worker.worker} className="gap-1 border-l border-border pl-2">
              <Text className="font-t3-medium text-sm">
                {worker.worker} · {worker.host}
              </Text>
              <Text className="text-xs text-foreground-secondary">
                {worker.label} · {worker.range}
              </Text>
              {worker.dependencies ? (
                <Text className="text-xs text-foreground-secondary">{worker.dependencies}</Text>
              ) : null}
              <Text selectable className="text-sm">
                {worker.message}
              </Text>
              <Text className="text-xs text-foreground-muted">{worker.time}</Text>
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
  const gt = useGT();
  const query = useEnvironmentQuery(
    filesystemEnvironment.threadWork({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    }),
  );
  if (!query.data?.length && !query.error) return query.isPending ? null : empty;
  return (
    <View className="gap-2">
      <Text className="font-t3-medium">
        <T>Agent-reported work</T>
      </Text>
      {query.error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {query.error}
        </Text>
      ) : null}
      {query.data?.map((work) => (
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
        label={gt`Refresh work reports`}
        size="compact"
        tone="text"
        loading={query.isPending}
        onPress={query.refresh}
      />
    </View>
  );
}
