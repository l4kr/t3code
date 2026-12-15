#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const DIFFERENCES_HEADING = "## How this fork differs from T3 Code";
const MAX_RELEASE_BODY_LENGTH = 120_000;
const TOOLING = (file) =>
  file.startsWith("fork/") ||
  file.startsWith(".github/") ||
  file === "FORK.md" ||
  file === "README.md";

export function forkChanges(dir, previousTag) {
  if (!previousTag) return [];
  const git = (...args) =>
    NodeChildProcess.execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const lines = (text) => text.split("\n").filter(Boolean);
  return lines(git("rev-list", "--first-parent", "--reverse", `${previousTag}..HEAD`)).flatMap(
    (sha) => {
      const [author, subject] = git("show", "-s", "--format=%an%x1f%s", sha).split("\x1f");
      if (author === "github-actions[bot]") return [];
      const merge = git("rev-list", "--parents", "-n", "1", sha).split(" ").length > 2;
      if (merge) return subject.startsWith("Merge pingdotgg/") ? [] : [subject];
      const files = lines(git("diff-tree", "--no-commit-id", "--name-only", "-r", sha));
      return files.every(TOOLING) ? [] : [subject];
    },
  );
}

export function forkDifferences(readme) {
  const lines = readme.split("\n");
  const start = lines.indexOf(DIFFERENCES_HEADING);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  const section = end === -1 ? rest : rest.slice(0, end);
  const list = section.findIndex((line) => line.startsWith("- "));
  return list === -1 ? "" : section.slice(list).join("\n").trim();
}

export function releaseNotes({
  previousTag,
  previousUpstreamTag,
  upstreamTag,
  upstreamRepo,
  forkChanges: changes,
  upstreamNotes,
  differences,
  maxLength = MAX_RELEASE_BODY_LENGTH,
}) {
  const before = [];
  if (changes.length > 0) {
    before.push(
      [
        "## This fork",
        previousTag ? `Since ${previousTag}:` : null,
        changes.map((change) => `- ${change}`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n"),
    );
  }
  const after = [];
  if (differences) {
    after.push(
      `<details>\n<summary>Everything this fork changes from T3 Code</summary>\n\n${differences}\n\n</details>`,
    );
  }
  const upstreamUnchanged = previousTag && previousUpstreamTag === upstreamTag;
  const upstreamHeader = `## Upstream T3 Code ${upstreamTag}\n\n`;
  const upstreamBody = upstreamUnchanged ? `Unchanged since ${previousTag}.` : upstreamNotes.trim();
  const assemble = (body) => `${[...before, `${upstreamHeader}${body}`, ...after].join("\n\n")}\n`;
  const full = assemble(upstreamBody);
  if (full.length <= maxLength) return full;
  const suffix = upstreamRepo
    ? `\n\n…\n\nFull upstream release notes: https://github.com/${upstreamRepo}/releases/tag/${upstreamTag}`
    : "\n\n…";
  const overhead = assemble(suffix).length;
  const budget = Math.max(0, maxLength - overhead);
  let trimmed = upstreamBody.slice(0, budget);
  const lastNewline = trimmed.lastIndexOf("\n");
  if (lastNewline > 0) trimmed = trimmed.slice(0, lastNewline);
  return assemble(`${trimmed.trimEnd()}${suffix}`);
}

if (
  process.argv[1] &&
  NodeFS.existsSync(process.argv[1]) &&
  NodeFS.realpathSync(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const option = (name) => args[args.indexOf(`--${name}`) + 1];
  const gh = (...ghArgs) =>
    NodeChildProcess.execFileSync("gh", ghArgs, { encoding: "utf8" }).trim();
  const upstreamTag = option("upstream-tag");
  let previousTag = null;
  try {
    previousTag =
      gh("api", `repos/${process.env.REPO}/releases/latest`, "--jq", ".tag_name") || null;
  } catch {
    previousTag = null;
  }
  const notes = releaseNotes({
    previousTag,
    previousUpstreamTag: previousTag?.replace(/-l4kr\.\d+$/, "") ?? null,
    upstreamTag,
    upstreamRepo: process.env.UPSTREAM,
    forkChanges: forkChanges(".", previousTag),
    upstreamNotes: gh(
      "release",
      "view",
      upstreamTag,
      "--repo",
      process.env.UPSTREAM,
      "--json",
      "body",
      "--jq",
      ".body",
    ),
    differences: forkDifferences(NodeFS.readFileSync("README.md", "utf8")),
  });
  NodeFS.writeFileSync(option("out"), notes);
  console.log(notes);
}
