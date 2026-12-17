import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ThreadId,
  VcsProjectReleaseCommit,
  VcsProjectReleaseStatusResult,
} from "@t3tools/contracts";
import { msg, part, plural, T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, PackageCheckIcon, RefreshCwIcon, TagIcon } from "lucide-react";
import { Schema } from "effect";
import { useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment, vcsProjectReleasesRevalidation } from "../../state/vcs";
import { formatFullTimestamp } from "../../timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ReleaseQueueButton } from "./ReleaseQueue";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "./threadDetailsPanelStyles";

export const THREAD_DETAILS_MERGES_EXPANDED_KEY = "t3code:fork:thread-details-merges-expanded";

const PENDING_ICON_CLASS = "text-merged-foreground";
const SHIPPED_ICON_CLASS = "text-success-foreground";
const RAIL_LINE_CLASS = "absolute left-1/2 w-px -translate-x-1/2 bg-merged/25";
const LIST_ROW_CLASS = "relative flex min-h-7 w-full min-w-0 gap-2.5 rounded-lg px-2.5 text-xs";
const FOCUS_RING_CLASS =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const ROW_HOVER_CLASS = "hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";
const LINE_CLASS = "flex h-7 shrink-0 items-center";

function Age({ timestamp }: { timestamp: string }) {
  const relative = useRelativeTimeState(timestamp);
  return relative.status === "relative" ? relative.value : null;
}

function Rail({ children, line }: { children?: ReactNode; line: string }) {
  return (
    <span aria-hidden className="relative flex w-4 shrink-0 justify-center self-stretch">
      <span className={cn(RAIL_LINE_CLASS, line)} />
      <span className={cn("relative", LINE_CLASS)}>{children}</span>
    </span>
  );
}

function MergeRow({
  commit,
  first,
  last,
}: {
  commit: VcsProjectReleaseCommit;
  first: boolean;
  last: boolean;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [open, setOpen] = useState(false);
  const details = (
    <>
      <span className="font-mono">{commit.shortSha}</span> ·{" "}
      {formatFullTimestamp(commit.committedAt, timestampFormat)}
    </>
  );
  return (
    <li className="flex min-w-0">
      <SharedTooltipTrigger
        disabled={open}
        render={
          <button
            type="button"
            aria-expanded={open}
            className={cn(
              LIST_ROW_CLASS,
              FOCUS_RING_CLASS,
              ROW_HOVER_CLASS,
              "cursor-pointer text-left",
            )}
            onClick={() => setOpen(!open)}
          />
        }
        label={
          <span className="flex max-w-80 flex-col gap-0.5">
            <span className="whitespace-normal break-words">{commit.subject}</span>
            <span className="text-muted-foreground">{details}</span>
          </span>
        }
        side="left"
      >
        <Rail
          line={cn(first ? "-top-1" : "top-0", last ? (first ? "h-[18px]" : "h-3.5") : "bottom-0")}
        >
          <span className="size-1.5 rounded-full bg-merged" />
        </Rail>
        {open ? (
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-1.5">
            <span className="whitespace-normal break-words text-foreground/80">
              {commit.subject}
            </span>
            <span className="text-muted-foreground">{details}</span>
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate leading-7 text-foreground/80">
            {commit.subject}
          </span>
        )}
        <span className={cn(LINE_CLASS, "tabular-nums text-muted-foreground")}>
          <Age timestamp={commit.committedAt} />
        </span>
      </SharedTooltipTrigger>
    </li>
  );
}

function MergeList({ releases }: { releases: VcsProjectReleaseStatusResult }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const leftOut = releases.hasMoreCommits
    ? Math.max(0, releases.unshippedCount - releases.commits.length)
    : 0;
  const hasTag = releases.latestReleaseTag !== null;
  return (
    <ul
      aria-label={gt`Unshipped merges`}
      data-thread-details-merge-list
      className="m-0 flex list-none flex-col p-0"
    >
      {releases.commits.map((commit, index) => (
        <MergeRow
          key={commit.sha}
          commit={commit}
          first={index === 0}
          last={index === releases.commits.length - 1 && leftOut === 0 && !hasTag}
        />
      ))}
      {leftOut > 0 ? (
        <li className={LIST_ROW_CLASS}>
          <Rail
            line={cn(
              "top-0 w-0 border-l border-dashed border-merged/40 bg-transparent",
              hasTag ? "bottom-0" : "bottom-1/2",
            )}
          />
          <span className="min-w-0 flex-1 truncate leading-7 text-muted-foreground">
            <T>
              +<Var>{leftOut}</Var> more
            </T>
          </span>
        </li>
      ) : null}
      {releases.latestReleaseTag !== null ? (
        <li className="flex min-w-0">
          <SharedTooltipTrigger
            render={<div tabIndex={0} className={cn(LIST_ROW_CLASS, FOCUS_RING_CLASS)} />}
            label={
              releases.latestReleaseAt === null
                ? releases.latestReleaseTag
                : formatFullTimestamp(releases.latestReleaseAt, timestampFormat)
            }
            side="left"
          >
            <Rail line="top-0 h-1">
              <TagIcon className="size-3.5 text-muted-foreground" />
            </Rail>
            <span className="min-w-0 flex-1 truncate leading-7 font-medium text-muted-foreground">
              {releases.latestReleaseTag}
            </span>
            {releases.latestReleaseAt !== null ? (
              <span className={cn(LINE_CLASS, "tabular-nums text-muted-foreground")}>
                <Age timestamp={releases.latestReleaseAt} />
              </span>
            ) : null}
          </SharedTooltipTrigger>
        </li>
      ) : null}
    </ul>
  );
}

function FetchButton({ fetching, onFetch }: { fetching: boolean; onFetch: () => void }) {
  const gt = useGT();
  return (
    <div className="flex w-8 shrink-0 items-center justify-center">
      <SharedTooltipTrigger
        render={
          <ThreadDetailsControl
            size="icon-xs"
            variant="ghost"
            part="icon"
            tone="muted"
            aria-label={gt`Fetch merges and releases`}
            disabled={fetching}
            onClick={onFetch}
          />
        }
        label={<T>Fetch merges and releases</T>}
        side="left"
      >
        {fetching ? (
          <Spinner aria-hidden size="xs" />
        ) : (
          <RefreshCwIcon aria-hidden className="size-3.5" />
        )}
      </SharedTooltipTrigger>
    </div>
  );
}

export function ThreadDetailsMerges({
  environmentId,
  cwd,
  threadId,
}: {
  threadId?: ThreadId;
  environmentId: EnvironmentId;
  cwd: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const query = useEnvironmentQuery(
    vcsEnvironment.projectReleases({ environmentId, input: { cwd } }),
  );
  useAtomMount(vcsProjectReleasesRevalidation({ environmentId, cwd }));
  const canFetch = useAtomValue(vcsEnvironment.fetchProjectReleases.permissionAtom(environmentId));
  const fetchReleasesCommand = useAtomCommand(vcsEnvironment.fetchProjectReleases);
  const [expanded, setExpanded] = useLocalStorage(
    THREAD_DETAILS_MERGES_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [fetching, setFetching] = useState(false);
  const releases = query.data;
  if (releases === null || !releases.isRepo) return null;

  if (threadId && releases.releaseQueue && canFetch) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-merges-heading"
        title={gt`Release queue`}
        showHeading={false}
      >
        <ReleaseQueueButton environmentId={environmentId} cwd={cwd} threadId={threadId} panel />
      </ThreadDetailsSection>
    );
  }

  const fetchReleases = async () => {
    if (fetching || !canFetch) return;
    setFetching(true);
    const result = await fetchReleasesCommand({ environmentId, input: { cwd } });
    setFetching(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Could not fetch merges and releases")),
        description: thrownErrorMessage(error, m) ?? undefined,
      });
    }
  };
  const onFetch = () => void fetchReleases();
  const count = releases.unshippedCount;
  const tag = releases.latestReleaseTag;

  if (releases.targetRef === null) {
    if (!canFetch) return null;
    return (
      <ThreadDetailsSection
        headingId="thread-details-merges-heading"
        title={gt`Unshipped merges`}
        showHeading={false}
      >
        <div className="flex flex-col">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            tone="muted"
            disabled={fetching}
            onClick={onFetch}
          >
            {fetching ? (
              <Spinner aria-hidden size="xs" />
            ) : (
              <RefreshCwIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            )}
            <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
              {gt`Fetch merges and releases`}
            </span>
          </ThreadDetailsControl>
        </div>
      </ThreadDetailsSection>
    );
  }

  if (tag === null) return null;

  const countLabel = gt`${plural(
    { count },
    { one: part`${{ count }} merge`, other: part`${{ count }} merges` },
  )}`;
  const summary = gt`${plural(
    { count },
    {
      one: part`${{ count }} merge since ${{ tag }}`,
      other: part`${{ count }} merges since ${{ tag }}`,
    },
  )}`;

  if (count === 0) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-merges-heading"
        title={gt`Unshipped merges`}
        showHeading={false}
      >
        <div className="flex items-center">
          <SharedTooltipTrigger
            render={
              <div
                tabIndex={0}
                className={cn(
                  "flex flex-1 items-center",
                  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
                  FOCUS_RING_CLASS,
                )}
              />
            }
            label={
              <span className="flex flex-col gap-0.5">
                <span>{gt({ context: "release state" })`Shipped`}</span>
                {releases.latestReleaseAt !== null ? (
                  <span className="text-muted-foreground">
                    {formatFullTimestamp(releases.latestReleaseAt, timestampFormat)}
                  </span>
                ) : null}
              </span>
            }
            side="left"
          >
            <PackageCheckIcon aria-hidden className={cn("size-4 shrink-0", SHIPPED_ICON_CLASS)} />
            <span className="sr-only">{gt({ context: "release state" })`Shipped`}</span>
            <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
              {tag}
            </span>
            {releases.latestReleaseAt !== null ? (
              <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                <Age timestamp={releases.latestReleaseAt} />
              </span>
            ) : null}
          </SharedTooltipTrigger>
          {canFetch ? <FetchButton fetching={fetching} onFetch={onFetch} /> : null}
        </div>
      </ThreadDetailsSection>
    );
  }

  return (
    <ThreadDetailsSection
      headingId="thread-details-merges-heading"
      title={gt`Unshipped merges`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <div className="flex items-center">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            aria-label={summary}
            aria-expanded={expanded}
            className="flex-1"
            onClick={() => setExpanded(!expanded)}
          >
            <PullRequestGlyph.merged
              aria-hidden
              className={cn("size-4 shrink-0", PENDING_ICON_CLASS)}
            />
            <span className="flex h-5 shrink-0 items-center rounded-md bg-merged-surface px-1.5 text-xs tabular-nums text-merged-foreground">
              {countLabel}
            </span>
            <span className="min-w-0 flex-1 truncate text-end text-xs font-normal text-muted-foreground">
              {expanded ? null : tag}
            </span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                "transition-transform duration-150 motion-reduce:transition-none",
                expanded && "rotate-180",
              )}
            />
          </ThreadDetailsControl>
          {canFetch ? <FetchButton fetching={fetching} onFetch={onFetch} /> : null}
        </div>
        {expanded ? <MergeList releases={releases} /> : null}
      </div>
    </ThreadDetailsSection>
  );
}
