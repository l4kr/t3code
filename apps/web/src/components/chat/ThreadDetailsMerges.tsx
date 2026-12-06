import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import { msg, part, plural, T, useGT, Var } from "gt-react";
import { ChevronDownIcon, RefreshCwIcon, TagIcon } from "lucide-react";
import { Schema } from "effect";
import { useState } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";
import { useClientSettings } from "../../hooks/useSettings";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment, vcsProjectReleasesRevalidation } from "../../state/vcs";
import { formatFullTimestamp } from "../../timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Spinner } from "../ui/spinner";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

export const THREAD_DETAILS_MERGES_EXPANDED_KEY = "t3code:fork:thread-details-merges-expanded";

function Age({ timestamp }: { timestamp: string }) {
  const relative = useRelativeTimeState(timestamp);
  return relative.status === "relative" ? relative.value : null;
}

function MergeList({ releases }: { releases: VcsProjectReleaseStatusResult }) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const leftOut = releases.hasMoreCommits
    ? Math.max(0, releases.unshippedCount - releases.commits.length)
    : 0;
  const rowClass = "flex h-7 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-xs";
  return (
    <ul
      aria-label={gt`Unshipped merges`}
      data-thread-details-merge-list
      className="m-0 flex list-none flex-col p-0"
    >
      {releases.commits.map((commit) => (
        <SharedTooltipTrigger
          key={commit.sha}
          render={<li className={rowClass} />}
          label={
            <span className="flex max-w-80 flex-col gap-0.5">
              <span className="whitespace-normal break-words">{commit.subject}</span>
              <span className="text-muted-foreground">
                {formatFullTimestamp(commit.committedAt, timestampFormat)}
              </span>
            </span>
          }
          side="left"
        >
          <span className="w-12 shrink-0 font-mono text-2xs text-muted-foreground">
            {commit.shortSha}
          </span>
          <span className="min-w-0 flex-1 truncate text-foreground/80">{commit.subject}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            <Age timestamp={commit.committedAt} />
          </span>
        </SharedTooltipTrigger>
      ))}
      {leftOut > 0 ? (
        <li className={rowClass}>
          <span className="w-12 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            <T>
              +<Var>{leftOut}</Var> more
            </T>
          </span>
        </li>
      ) : null}
      {releases.latestReleaseTag !== null ? (
        <SharedTooltipTrigger
          render={<li className={rowClass} />}
          label={
            releases.latestReleaseAt === null
              ? releases.latestReleaseTag
              : formatFullTimestamp(releases.latestReleaseAt, timestampFormat)
          }
          side="left"
        >
          <span className="flex w-12 shrink-0 items-center">
            <TagIcon aria-hidden className="size-3.5 text-muted-foreground" />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-muted-foreground">
            {releases.latestReleaseTag}
          </span>
          {releases.latestReleaseAt !== null ? (
            <span className="shrink-0 tabular-nums text-muted-foreground">
              <Age timestamp={releases.latestReleaseAt} />
            </span>
          ) : null}
        </SharedTooltipTrigger>
      ) : null}
    </ul>
  );
}

export function ThreadDetailsMerges({
  environmentId,
  cwd,
}: {
  environmentId: EnvironmentId;
  cwd: string;
}) {
  const gt = useGT();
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
            onClick={() => void fetchReleases()}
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

  const count = releases.unshippedCount;
  const tag = releases.latestReleaseTag;
  const summary =
    tag === null
      ? gt`${plural({ count }, { one: part`${{ count }} merge`, other: part`${{ count }} merges` })}`
      : gt`${plural(
          { count },
          {
            one: part`${{ count }} merge since ${{ tag }}`,
            other: part`${{ count }} merges since ${{ tag }}`,
          },
        )}`;

  return (
    <ThreadDetailsSection
      headingId="thread-details-merges-heading"
      title={gt`Unshipped merges`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <div className="group relative flex items-center">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <PullRequestGlyph.merged aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span
              className={cn(
                "min-w-0 flex-1 truncate tabular-nums",
                canFetch && "pe-7",
                THREAD_DETAILS_PANEL_LABEL_CLASS,
              )}
            >
              {summary}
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
          {canFetch ? (
            <div
              className={cn(
                "absolute right-8 top-1/2 flex -translate-y-1/2 items-center",
                !fetching &&
                  "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
              )}
            >
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    aria-label={gt`Fetch merges and releases`}
                    disabled={fetching}
                    onClick={() => void fetchReleases()}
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
          ) : null}
        </div>
        {expanded ? <MergeList releases={releases} /> : null}
      </div>
    </ThreadDetailsSection>
  );
}
