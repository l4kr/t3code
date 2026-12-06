import type { VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import { part, plural, useGT } from "gt-react-native";
import { View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListSection } from "../../../components/ui/ListSection";
import { PullRequestGlyph } from "../../pull-requests/pullRequestGlyphs";

export function ProjectMergesSection({ releases }: { releases: VcsProjectReleaseStatusResult }) {
  const gt = useGT();
  if (!releases.isRepo || releases.targetRef === null) return null;
  if (releases.commits.length === 0 && releases.latestReleaseTag === null) return null;
  const count = releases.unshippedCount;
  const tag = releases.latestReleaseTag;
  const releasedAt = releases.latestReleaseAt;

  if (count === 0 && tag !== null) {
    return (
      <ListSection>
        <ListRowLayout
          leading={
            <SymbolView
              name="checkmark.circle"
              size={22}
              tintColorClassName="accent-adaptive-emerald-600-400"
              type="monochrome"
              weight="regular"
            />
          }
          label={tag}
          meta={
            <Text textRole="footnote" className="text-foreground-muted">
              <Text textRole="footnote" className="font-t3-medium text-adaptive-emerald-600-400">
                {gt({ context: "release state" })`Shipped`}
              </Text>
              {releasedAt === null ? null : (
                <>
                  {" · "}
                  <RelativeTime timestamp={releasedAt} />
                </>
              )}
            </Text>
          }
        />
      </ListSection>
    );
  }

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
      titleIcon={
        <SymbolView
          name={PullRequestGlyph.merged}
          size={15}
          tintColorClassName="accent-adaptive-violet-600-400"
          type="monochrome"
          weight="semibold"
        />
      }
      {...(leftOut > 0 ? { footer: gt`+${{ count: leftOut }} more` } : {})}
    >
      {releases.commits.map((commit) => (
        <ListRowLayout
          key={commit.sha}
          leading={<View className="size-2 rounded-full bg-adaptive-violet-600-400" />}
          label={commit.subject || commit.shortSha}
          meta={
            <Text textRole="footnote" className="text-foreground-muted">
              <Text textRole="footnote" className="font-mono text-foreground-muted">
                {commit.shortSha}
              </Text>
              {" · "}
              <RelativeTime timestamp={commit.committedAt} />
            </Text>
          }
        />
      ))}
      {tag !== null ? (
        <ListRowLayout
          icon="tag"
          label={tag}
          {...(releasedAt === null
            ? {}
            : {
                meta: (
                  <Text textRole="footnote" className="text-foreground-muted">
                    <RelativeTime timestamp={releasedAt} />
                  </Text>
                ),
              })}
        />
      ) : null}
    </ListSection>
  );
}
