import type { VcsProjectReleaseCommit, VcsProjectReleaseStatusResult } from "@t3tools/contracts";

export const DEFAULT_PROJECT_RELEASE_COMMIT_LIMIT = 50;
export const PROJECT_RELEASE_TAG_GLOB = "v[0-9]*";

const SAFE_GIT_REF_SEGMENT = /^[A-Za-z0-9._/-]+$/;
const RELEVANT_REF_ROOTS = new Set(["heads", "remotes", "tags", "l4code"]);

function isSafeRefValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.startsWith("-") || trimmed.startsWith("/")) return false;
  if (trimmed.endsWith("/") || trimmed.endsWith(".") || trimmed.endsWith(".lock")) return false;
  if (trimmed.includes("..") || trimmed.includes("//") || trimmed.includes("@{")) return false;
  return SAFE_GIT_REF_SEGMENT.test(trimmed);
}

export interface ParsedShipConfig {
  readonly branch?: string;
  readonly remote?: string;
}

export function parseShipConfig(raw: string): ParsedShipConfig | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const branch = isSafeRefValue(record.branch) ? record.branch.trim() : undefined;
    const remote = isSafeRefValue(record.remote) ? record.remote.trim() : undefined;
    return {
      ...(branch !== undefined ? { branch } : {}),
      ...(remote !== undefined ? { remote } : {}),
    };
  } catch {
    return null;
  }
}

export function isRelevantProjectReleaseRefPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.length === 0) return true;
  if (normalized.endsWith(".lock")) return false;
  const firstSegment = normalized.split("/")[0] ?? "";
  if (normalized === "notes/l4code/releases") return true;
  return RELEVANT_REF_ROOTS.has(firstSegment);
}

export function parseProjectReleaseCommits(stdout: string): ReadonlyArray<VcsProjectReleaseCommit> {
  if (stdout.trim().length === 0) return [];
  const commits: Array<VcsProjectReleaseCommit> = [];
  for (const rawRecord of stdout.split("\x1e")) {
    const record = rawRecord.replace(/^\r?\n+/, "");
    if (record.length === 0) continue;
    const fields = record.split("\x1f");
    if (fields.length < 4) continue;
    const sha = fields[0]?.trim() ?? "";
    const shortSha = fields[1]?.trim() ?? "";
    const subject = fields[2] ?? "";
    const committedAt = fields[3]?.trim() ?? "";
    if (sha.length === 0 || shortSha.length === 0 || committedAt.length === 0) continue;
    commits.push({ sha, shortSha, subject, committedAt });
  }
  return commits;
}

export function emptyProjectReleaseStatus(isRepo: boolean): VcsProjectReleaseStatusResult {
  return {
    isRepo,
    branch: null,
    targetRef: null,
    latestReleaseTag: null,
    latestReleaseAt: null,
    unshippedCount: 0,
    commits: [],
    hasMoreCommits: false,
  };
}
