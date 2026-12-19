import type { ProjectEntry } from "@t3tools/contracts";

const providers = ["AGENTS.chatgpt.md", "AGENTS.claude.md", "AGENTS.antigravity.md"];
const skillPath = /^skills\/[a-zA-Z0-9_-]+\/SKILL\.md$/u;

export function instructionSources(entries: readonly ProjectEntry[]) {
  const sources = entries.flatMap((entry) => {
    const path = entry.path.replaceAll("\\", "/") + "/SKILL.md";
    return entry.kind === "directory" && skillPath.test(path) ? [path] : [];
  });
  return [...providers, ...new Set(sources.sort())];
}

export function preparePublication(
  path: string,
  draft: { original: string; contents: string },
  current: string,
) {
  if (
    (!providers.includes(path) && !skillPath.test(path)) ||
    draft.original !== current ||
    draft.original === draft.contents ||
    draft.contents.trim() === ""
  )
    return null;
  return { relativePath: path, original: draft.original, contents: draft.contents };
}

export function classifyInstructionDraft(
  draft: { original: string; contents: string } | null,
  current: string | undefined,
) {
  if (!draft) return "clean";
  if (current === undefined) return "offline";
  if (current === draft.contents) return "applied";
  return current === draft.original ? "draft" : "conflict";
}
