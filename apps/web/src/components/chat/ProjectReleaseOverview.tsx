import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopedProjectKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, FoldersIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useProjects, useDestinationThreadShells } from "../../state/entities";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ReleaseQueueButton, useReleaseStatusLabel } from "./ReleaseQueue";

type Counts = { threads: number; running: number };
type OpenQueue = (project: EnvironmentProject) => void;

function ProjectRow({
  project,
  host,
  online,
  counts,
  openQueue,
}: {
  project: EnvironmentProject;
  host: string;
  online: boolean;
  counts: Counts;
  openQueue: OpenQueue;
}) {
  const gt = useGT();
  const { environmentId, workspaceRoot: cwd, title } = project;
  const permitted = useAtomValue(vcsEnvironment.releaseQueue.permissionAtom(environmentId));
  const releases = useEnvironmentQuery(
    online && permitted ? vcsEnvironment.projectReleases({ environmentId, input: { cwd } }) : null,
  );
  const queue = releases.error ? undefined : releases.data?.releaseQueue;
  const current = queue?.current;
  const previous = queue?.history[0];
  const status = useReleaseStatusLabel(queue, releases.data?.latestReleaseTag) ?? gt`Release queue`;
  const name = title + " · " + host + " · " + cwd;
  return (
    <tr className="border-t border-border/60 hover:bg-muted/40 focus-within:bg-muted/40">
      <th scope="row" className="min-w-0 px-3 py-1 text-start font-medium">
        <SharedTooltipTrigger label={name} render={<span className="block" />}>
          <span className="block truncate">{title}</span>{" "}
          <span className="block truncate text-2xs font-normal text-muted-foreground">{host}</span>
        </SharedTooltipTrigger>
      </th>
      <td>{counts.threads}</td>
      <td className={counts.running ? "text-info" : undefined}>{counts.running}</td>
      <td className={queue?.staged.length ? "font-semibold text-success" : undefined}>
        {queue?.staged.length ?? "–"}
      </td>
      <td className="pe-2 text-end">
        {queue ? (
          <SharedTooltipTrigger
            label={[status, current?.target, current ? null : previous?.proof?.delivery]
              .filter(Boolean)
              .join(" · ")}
            render={
              <Button
                variant="ghost"
                size="xs"
                aria-label={gt`Release queue` + " · " + name}
                onClick={() => openQueue(project)}
              />
            }
          >
            <span className="max-w-28 truncate">{status}</span>
            <ArrowUpRightIcon />
          </SharedTooltipTrigger>
        ) : (
          <span className="block truncate text-muted-foreground">
            {!online
              ? gt`Offline`
              : !permitted
                ? gt`Read-only`
                : releases.isPending
                  ? gt`Loading…`
                  : releases.data?.isRepo === false
                    ? gt`Not a Git repository`
                    : gt`Unavailable`}
          </span>
        )}
      </td>
    </tr>
  );
}

function ProjectTable({ openQueue }: { openQueue: OpenQueue }) {
  const gt = useGT();
  const projects = useProjects().filter((project) => !project.isScratch && !project.archivedAt);
  const identities = useEnvironmentIdentities();
  const hosts = new Map(identities.map((host) => [host.environmentId, host.label]));
  const connected = useConnectedEnvironmentIds();
  const threads = useDestinationThreadShells(true);
  const totals = new Map<string, Counts>();
  for (const thread of threads) {
    if (thread.archivedAt) continue;
    const key = scopedProjectKey(thread);
    const count = totals.get(key) ?? { threads: 0, running: 0 };
    totals.set(key, {
      threads: count.threads + 1,
      running: count.running + Number(isThreadWorking(thread)),
    });
  }
  if (!projects.length)
    return <p className="px-3 py-2 text-xs text-muted-foreground">{gt`No projects yet`}</p>;
  return (
    <div className="max-h-[min(65vh,var(--available-height))] w-[min(36rem,calc(100vw-2rem))] overflow-auto overscroll-contain">
      <table
        aria-label={gt`Projects`}
        className="w-full min-w-[30rem] table-fixed text-center text-xs tabular-nums"
      >
        <thead className="sticky top-0 bg-popover text-2xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 text-start font-medium">
              {gt`Projects`} · {projects.length}
            </th>
            <th scope="col" className="w-[13%] font-medium">{gt`Threads`}</th>
            <th scope="col" className="w-[13%] font-medium">{gt`Running`}</th>
            <th scope="col" className="w-[13%] font-medium">{gt`Staged`}</th>
            <th scope="col" className="w-[29%] pe-3 text-end font-medium">{gt`Release queue`}</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((project) => {
            const key = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
            return (
              <ProjectRow
                key={key}
                project={project}
                host={hosts.get(project.environmentId) ?? project.environmentId}
                online={connected.includes(project.environmentId)}
                counts={totals.get(key) ?? { threads: 0, running: 0 }}
                openQueue={openQueue}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ProjectReleaseOverview() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [selected, select] = useState<EnvironmentProject | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button ref={trigger} size="xs" variant="ghost-muted" />}>
          <FoldersIcon />
          {gt`Projects`}
        </PopoverTrigger>
        <PopoverPopup
          padding="none"
          align="start"
          finalFocus={selected ? false : undefined}
          aria-label={gt`Projects`}
          touchBackdrop
        >
          {open ? (
            <ProjectTable
              openQueue={(project) => {
                setOpen(false);
                select(project);
              }}
            />
          ) : null}
        </PopoverPopup>
      </Popover>
      {selected ? (
        <ReleaseQueueButton
          environmentId={selected.environmentId}
          projectId={selected.id}
          cwd={selected.workspaceRoot}
          title={selected.title}
          dismiss={() => {
            select(null);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}
