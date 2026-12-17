import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, part, plural } from "gt-i18n";

import { useMessages } from "../../../i18n/messages.ts";
import { vcsEnvironment } from "../../../state/vcs.ts";
import { GroupedRow, GroupedSection } from "../../../ui/Grouped.tsx";
import { useTheme } from "../../../ui/theme.ts";
import { relativeTime } from "../../home/threadRowStatus.ts";
import { useNowMinuteMs } from "../../usage/UsageLimits.tsx";

const noReleasesAtom = Atom.make(AsyncResult.initial<VcsProjectReleaseStatusResult, never>());

export function useProjectReleases(
  environmentId: EnvironmentId,
  cwd: string | null,
): VcsProjectReleaseStatusResult | null {
  const result = useAtomValue(
    cwd === null
      ? noReleasesAtom
      : vcsEnvironment.projectReleases({ environmentId, input: { cwd } }),
  );
  return AsyncResult.getOrElse(result, () => null);
}

export function ProjectMergesSection(props: {
  readonly releases: VcsProjectReleaseStatusResult;
  readonly tag: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const nowMs = useNowMinuteMs();
  const { releases, tag } = props;
  const count = releases.unshippedCount;
  const released =
    releases.latestReleaseAt === null ? null : relativeTime(releases.latestReleaseAt, nowMs, m);
  if (count === 0) {
    return (
      <GroupedSection>
        <GroupedRow
          icon="checkmark.circle"
          iconColor={theme.done}
          title={tag}
          subtitle={[m(msg({ context: "release state" })`Shipped`), released]
            .filter(Boolean)
            .join(" · ")}
        />
      </GroupedSection>
    );
  }
  const leftOut = releases.hasMoreCommits ? Math.max(0, count - releases.commits.length) : 0;
  return (
    <GroupedSection
      title={m(
        msg`${plural({ count }, { one: part`${{ count }} merge since ${{ tag }}`, other: part`${{ count }} merges since ${{ tag }}` })}`,
      )}
      {...(leftOut > 0 ? { footer: m(msg`+${{ count: leftOut }} more`) } : {})}
    >
      {releases.commits.map((commit) => (
        <GroupedRow
          key={commit.sha}
          icon="point.topleft.down.curvedto.point.bottomright.up"
          iconColor={theme.merged}
          title={commit.subject || commit.shortSha}
          subtitle={`${commit.shortSha} · ${relativeTime(commit.committedAt, nowMs, m)}`}
        />
      ))}
      <GroupedRow
        key="release"
        icon="tag"
        title={tag}
        {...(released === null ? {} : { subtitle: released })}
      />
    </GroupedSection>
  );
}
