import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { CircleAlertIcon, FolderCodeIcon, GitBranchIcon } from "lucide-react";
import { ProjectFavicon, type ProjectFaviconProject } from "../ProjectFavicon";
import { cn } from "../../lib/utils";

export type WorkspaceProject = {
  project: ProjectFaviconProject;
  fallbackProjects?: readonly ProjectFaviconProject[];
};

export function WorkspaceIdentity({ info }: { info: WorkspaceProject | undefined }) {
  return (
    <span
      data-workspace-identity=""
      aria-hidden
      className="flex size-5 shrink-0 items-center justify-center"
    >
      {info ? (
        <ProjectFavicon {...info} defer className="size-5" />
      ) : (
        <FolderCodeIcon className="size-4 text-secondary-label" />
      )}
    </span>
  );
}

export function workspaceDetail(thread: EnvironmentThreadShell) {
  const message = thread.source.latestVisibleMessage;
  const text = message?.text
    .slice(0, 360)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/^[\s#>*-]+|[*`]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  const failure = thread.latestRun?.status === "failed";
  const detail =
    (failure && thread.runtime?.lastError) ||
    (text && text !== thread.title && text) ||
    thread.goal?.lastCheck ||
    thread.goal?.objective;
  return {
    text: detail || thread.branch || thread.modelSelection.model,
    branch: !detail && !!thread.branch,
    failure,
    user: !!text && text === detail && message?.role === "user",
  };
}

export function WorkspaceDetail({
  thread,
  project,
}: {
  thread: EnvironmentThreadShell;
  project?: string | null | undefined;
}) {
  const detail = workspaceDetail(thread);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-secondary-label">
      {detail.failure ? (
        <CircleAlertIcon className="size-3 shrink-0 text-error" />
      ) : detail.branch ? (
        <GitBranchIcon className="size-3 shrink-0" />
      ) : null}
      {project && project !== detail.text ? (
        <span
          className={cn(
            "max-w-[35%] shrink-0 truncate font-medium",
            detail.user ? "text-info" : "text-success",
          )}
        >
          {project}
        </span>
      ) : null}
      <span dir="auto" className={cn("truncate", detail.failure && "text-error")}>
        {detail.text}
      </span>
    </span>
  );
}
