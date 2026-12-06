import type { VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";

export function ProjectMergesSection({ releases }: { releases: VcsProjectReleaseStatusResult }) {
  const gt = useGT();
  if (!releases.isRepo || releases.targetRef === null) return null;
  if (releases.commits.length === 0 && releases.latestReleaseTag === null) return null;
  const count = releases.unshippedCount;
  const tag = releases.latestReleaseTag;
  const leftOut = releases.hasMoreCommits ? Math.max(0, count - releases.commits.length) : 0;
  const title =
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
    <ListSection
      title={title}
      {...(leftOut > 0 ? { footer: gt`+${{ count: leftOut }} more` } : {})}
    >
      {releases.commits.map((commit) => (
        <ListRowLayout
          key={commit.sha}
          label={commit.subject || commit.shortSha}
          meta={
            <Text textRole="footnote" className="text-foreground-muted">
              {commit.shortSha} · <RelativeTime timestamp={commit.committedAt} />
            </Text>
          }
        />
      ))}
      {releases.latestReleaseTag !== null ? (
        <ListRowLayout
          icon="tag"
          label={releases.latestReleaseTag}
          {...(releases.latestReleaseAt === null
            ? {}
            : {
                meta: (
                  <Text textRole="footnote" className="text-foreground-muted">
                    <RelativeTime timestamp={releases.latestReleaseAt} />
                  </Text>
                ),
              })}
        />
      ) : null}
    </ListSection>
  );
}
