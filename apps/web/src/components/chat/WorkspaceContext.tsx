import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { hasReleaseChanges } from "@t3tools/client-runtime/release-batch";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  FileDiffIcon,
  GitBranchIcon,
  LaptopIcon,
  Undo2Icon,
} from "lucide-react";
import { useClientSettings } from "../../hooks/useSettings";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "../../lib/utils";
import { attachDetailsDock } from "../../shelfDockStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { resolveThreadDetailsVisibility } from "./threadDetailsItems";
import { ReleaseQueueButton } from "./ReleaseQueue";
import { resolveChangesTotals } from "../GitActionsControl.logic";

export function WorkspaceContext({
  project,
  threadId,
  title,
  machine,
  branch,
  cwd,
  ownsCheckout,
  working,
  settled,
  status,
  context,
  detailsOpen,
  onDetails,
  onDiff,
  onSettle,
}: {
  project: EnvironmentProject;
  threadId?: ThreadId | undefined;
  title?: string | undefined;
  machine: string | undefined;
  branch: string | null;
  cwd: string | null;
  ownsCheckout: boolean;
  working: boolean;
  settled: boolean;
  status: ReturnType<typeof vcsEnvironment.status> | null;
  context: ContextWindowSnapshot | null;
  detailsOpen: boolean;
  onDetails: () => void;
  onDiff: () => void;
  onSettle: ((staged?: ScopedThreadRef) => void) | undefined;
}) {
  const gt = useGT();
  const tall = useMediaQuery("(min-height: 1000px)");
  const visible = useClientSettings(resolveThreadDetailsVisibility);
  const git = useEnvironmentQuery(status).data;
  const changes = resolveChangesTotals(git);
  const { environmentId } = project;
  const permitted = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(environmentId));
  const queue = useEnvironmentQuery(
    cwd && permitted ? vcsEnvironment.projectReleases({ environmentId, input: { cwd } }) : null,
  ).data?.releaseQueue;
  const staged = queue?.staged.some((fix) => fix.worktree && fix.threadId === threadId);
  const summary = tall && !detailsOpen;
  const showHeaderMachine = Boolean(machine) && (!detailsOpen || !visible.environment);
  const target = { environmentId, projectId: project.id, ...(threadId ? { threadId } : {}) };
  return (
    <div
      data-workspace-context=""
      className="order-2 flex max-h-[min(68%,44rem)] min-h-0 min-w-0 shrink-0 flex-col overflow-hidden rounded-xl border border-border/60 bg-sidebar p-1"
    >
      <button
        type="button"
        aria-label={gt`Thread details`}
        aria-expanded={detailsOpen}
        onClick={onDetails}
        className="flex h-7 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ProjectFavicon project={project} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{project.title}</span>
        {showHeaderMachine ? (
          <span className="flex min-w-0 max-w-[48%] items-center gap-1.5 text-xs text-secondary-label">
            <LaptopIcon className="size-3.5 shrink-0" />
            <span className="truncate">{machine}</span>
          </span>
        ) : null}
        <ChevronDownIcon
          className={cn("size-3.5 shrink-0 text-muted-foreground", !detailsOpen && "rotate-180")}
        />
      </button>
      <div
        ref={attachDetailsDock}
        className="flex min-h-0 flex-1 flex-col overflow-hidden empty:hidden"
      />
      {summary && branch ? (
        <ThreadDetailsControl size="sm" variant="ghost" onClick={onDetails}>
          <GitBranchIcon />
          <span className="min-w-0 truncate" dir="auto">
            {branch}
          </span>
        </ThreadDetailsControl>
      ) : null}
      {summary && changes ? (
        <ThreadDetailsControl size="sm" variant="ghost" onClick={onDiff}>
          <FileDiffIcon />
          {gt`Changes`}
          <span className="ms-auto flex gap-2 text-xs tabular-nums">
            <span className="text-success">+{changes.insertions}</span>
            <span className="text-error">−{changes.deletions}</span>
          </span>
        </ThreadDetailsControl>
      ) : null}
      {summary && context ? <ThreadDetailsContext usage={context} /> : null}
      {queue || onSettle ? (
        <div className="flex shrink-0 items-center gap-1 border-t border-border/50 px-1 pt-1.5 pb-0.5">
          {queue && cwd && threadId ? (
            <ReleaseQueueButton
              {...target}
              cwd={cwd}
              card="stage"
              title={title ?? project.title}
              direct={ownsCheckout}
              disabled={working || !hasReleaseChanges(git)}
              onStaged={(complete) => {
                if (complete && !settled) onSettle?.(scopeThreadRef(environmentId, threadId));
              }}
            />
          ) : null}
          {queue && cwd ? <ReleaseQueueButton {...target} cwd={cwd} card="staged" /> : null}
          {onSettle && !(settled && staged) ? (
            <Button
              size="compact"
              variant="outline"
              className="min-w-0 flex-1"
              disabled={working}
              onClick={() => onSettle()}
            >
              {settled ? <Undo2Icon /> : <CheckIcon />}
              <span className="truncate">{settled ? gt`Un-settle` : gt`Settle`}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
