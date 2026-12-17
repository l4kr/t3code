import { useEnvironmentQuery } from "../../state/query";
import type { vcsEnvironment } from "../../state/vcs";
import type { ThreadId } from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import { ChevronRightIcon, FileDiffIcon, GitBranchIcon, LaptopIcon } from "lucide-react";
import { ProjectFavicon } from "../ProjectFavicon";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ReleaseQueueButton } from "./ReleaseQueue";
import { resolveChangesTotals } from "../GitActionsControl.logic";

export function WorkspaceContext({
  project,
  threadId,
  machine,
  branch,
  cwd,
  status,
  context,
  onDetails,
  onDiff,
}: {
  project: EnvironmentProject;
  threadId?: ThreadId | undefined;
  machine: string | undefined;
  branch: string | null;
  cwd: string | null;
  status: ReturnType<typeof vcsEnvironment.status> | null;
  context: ContextWindowSnapshot | null;
  onDetails: () => void;
  onDiff: () => void;
}) {
  const gt = useGT();
  const changes = resolveChangesTotals(useEnvironmentQuery(status).data);
  return (
    <div
      data-workspace-context=""
      className="row-start-2 col-start-1 mt-2 min-w-0 rounded-xl border border-border/60 bg-sidebar p-1"
    >
      <button
        type="button"
        aria-label={gt`Thread details`}
        onClick={onDetails}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ProjectFavicon project={project} className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.title}</span>
        {machine ? (
          <span className="flex min-w-0 max-w-[48%] items-center gap-1.5 text-xs text-secondary-label">
            <LaptopIcon className="size-3.5 shrink-0" />
            <span className="truncate">{machine}</span>
          </span>
        ) : null}
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {branch ? (
        <ThreadDetailsControl size="sm" variant="ghost" onClick={onDetails}>
          <GitBranchIcon />
          <span className="min-w-0 truncate" dir="auto">
            {branch}
          </span>
        </ThreadDetailsControl>
      ) : null}
      {changes ? (
        <ThreadDetailsControl size="sm" variant="ghost" onClick={onDiff}>
          <FileDiffIcon />
          {gt`Changes`}
          <span className="ms-auto flex gap-2 text-xs tabular-nums">
            <span className="text-success">+{changes.insertions}</span>
            <span className="text-error">−{changes.deletions}</span>
          </span>
        </ThreadDetailsControl>
      ) : null}
      {cwd ? (
        <ReleaseQueueButton
          key={JSON.stringify([project.environmentId, cwd, threadId])}
          {...(threadId ? { threadId } : {})}
          environmentId={project.environmentId}
          cwd={cwd}
          projectId={project.id}
          panel
        />
      ) : null}
      {context ? <ThreadDetailsContext usage={context} /> : null}
    </div>
  );
}
