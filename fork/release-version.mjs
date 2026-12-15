#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const forkBuild = (upstreamTag, tag) => {
  const base = upstreamTag.replace(/^v/, "").replaceAll(".", "\\.");
  const n = Number(new RegExp(`^v${base}-l4kr\\.(\\d+)$`).exec(tag)?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function latestForkTag(upstreamTag, tags) {
  let best = null;
  for (const tag of tags) {
    const n = forkBuild(upstreamTag, tag);
    if (n !== null && (best === null || n > best.n)) best = { tag, n };
  }
  return best?.tag ?? null;
}

export function mergedUpstreamTag(releases, isMerged) {
  return releases.find((r) => !r.prerelease && !r.draft && isMerged(r.tag))?.tag ?? null;
}

export function nextRelease({ upstreamTag, last, mainSha }) {
  const base = upstreamTag.replace(/^v/, "");
  const lastBuild = last ? forkBuild(upstreamTag, last.tag) : null;
  if (lastBuild !== null && last.sha === mainSha) return null;
  const n = (lastBuild ?? 0) + 1;
  return { version: `${base}-l4kr.${n}`, tag: `v${base}-l4kr.${n}` };
}

if (
  process.argv[1] &&
  NodeFS.existsSync(process.argv[1]) &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const gh = (...args) => NodeChildProcess.execFileSync("gh", args, { encoding: "utf8" }).trim();
  const repo = process.env.REPO;
  const upstream = process.env.UPSTREAM;
  const mainSha = gh("api", `repos/${repo}/commits/main`, "--jq", ".sha");
  const releases = gh(
    "api",
    "--paginate",
    `repos/${upstream}/releases?per_page=100`,
    "--jq",
    ".[] | select(.prerelease or .draft | not) | .tag_name",
  )
    .split("\n")
    .filter(Boolean)
    .map((tag) => ({ tag, prerelease: false, draft: false }));
  const upstreamTag = mergedUpstreamTag(releases, (tag) => {
    const sha = gh("api", `repos/${upstream}/commits/${tag}`, "--jq", ".sha");
    const compare = NodeChildProcess.spawnSync(
      "gh",
      ["api", `repos/${repo}/compare/${sha}...${mainSha}`, "--jq", ".status"],
      { encoding: "utf8" },
    );
    if (compare.status !== 0) {
      if (compare.stderr.includes("HTTP 404")) return false;
      throw new Error(`Comparing ${tag} with main failed: ${compare.stderr.trim()}`);
    }
    return ["ahead", "identical"].includes(compare.stdout.trim());
  });
  if (!upstreamTag) throw new Error(`main has not merged any ${upstream} release.`);
  const tags = gh(
    "api",
    "--paginate",
    `repos/${repo}/releases?per_page=100`,
    "--jq",
    ".[].tag_name",
  )
    .split("\n")
    .filter(Boolean);
  const lastTag = latestForkTag(upstreamTag, tags);
  const last = lastTag
    ? { tag: lastTag, sha: gh("api", `repos/${repo}/commits/${lastTag}`, "--jq", ".sha") }
    : null;
  const next = nextRelease({ upstreamTag, last, mainSha });
  const lines = [
    `upstream_tag=${upstreamTag}`,
    `upstream_version=${upstreamTag.replace(/^v/, "")}`,
    `main_sha=${mainSha}`,
    ...(next ? [`version=${next.version}`, `tag=${next.tag}`] : ["skip=true"]),
  ];
  console.log(next ? `Releasing ${next.tag}` : `${lastTag} is current.`);
  if (process.env.GITHUB_OUTPUT)
    NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  else console.log(lines.join("\n"));
}
