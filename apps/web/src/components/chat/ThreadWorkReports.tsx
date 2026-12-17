import { environmentSession } from "~/state/session";
import { vcsEnvironment } from "~/state/vcs";
import { environmentThreadShells } from "~/state/threads";
import { environmentProjects } from "~/state/projects";
import { useAtomValue } from "@effect/atom-react";
import {
  createWorkRevisionAtom,
  presentThreadWork,
} from "@t3tools/client-runtime/state/filesystem";
import { type ScopedThreadRef, type ThreadWork } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useProject } from "~/state/entities";
import { useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { filesystemEnvironment } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const workRevisionAtom = createWorkRevisionAtom({
  shells: environmentThreadShells,
  projects: environmentProjects,
  sessions: environmentSession,
  files: filesystemEnvironment,
  vcs: vcsEnvironment,
});

function Report({ work, threadRef }: { work: ThreadWork; threadRef: ScopedThreadRef }) {
  const revision = useAtomValue(workRevisionAtom(threadRef, work));
  const project = useProject(scopeProjectRef(threadRef.environmentId, work.projectId));
  const { workers, progress, kind, attention, revisionWarning } = presentThreadWork(
    work,
    useMessages(),
    revision,
  );
  return (
    <details className="px-2.5 py-1 text-xs">
      <summary className="cursor-pointer break-words">
        <span className="float-end ps-1 tabular-nums">{progress}</span>
        {work.task}
        {revisionWarning ? <span className="ms-1 text-warning">{revisionWarning}</span> : null}
        {attention ? <span className="block text-destructive">{attention}</span> : null}
      </summary>
      <div className="mt-1 break-words text-muted-foreground">
        {project?.title ?? work.projectId} · {kind} · {work.target}
      </div>
      <code className="block break-all text-2xs text-muted-foreground">{work.revision}</code>
      {workers.map((worker) => (
        <div className="mt-2 space-y-0.5 border-s ps-2 break-words" key={worker.worker}>
          <div className="font-medium">
            {worker.worker} · {worker.host}
          </div>
          <div>
            {worker.label} · {worker.range}
          </div>
          {worker.dependencies ? <div>{worker.dependencies}</div> : null}
          <p className="whitespace-pre-wrap">{worker.message}</p>
          <time className="text-2xs text-muted-foreground" dateTime={worker.updatedAt}>
            {worker.time}
          </time>
        </div>
      ))}
    </details>
  );
}

export function ThreadWorkReports({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    filesystemEnvironment.threadWork({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  if (!query.data?.length) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-work-reports"
      title={gt`Agent-reported work`}
      actions={
        <ThreadDetailsControl
          size="sm"
          variant="ghost"
          part="icon"
          aria-label={gt`Refresh work reports`}
          onClick={query.refresh}
        >
          <RefreshCwIcon aria-hidden />
        </ThreadDetailsControl>
      }
    >
      {query.error ? <p className="px-2.5 text-xs text-destructive">{query.error}</p> : null}
      {query.data.map((work) => (
        <Report
          threadRef={threadRef}
          key={JSON.stringify([
            work.projectId,
            work.attachmentId,
            work.task,
            work.revision,
            work.kind,
            work.target,
          ])}
          work={work}
        />
      ))}
    </ThreadDetailsSection>
  );
}
