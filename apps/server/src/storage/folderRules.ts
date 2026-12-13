import type { StorageFolderRule } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";

const DAY_MS = 86_400_000;
export const DEFAULT_TRIM_DAYS = 7;

interface PathModule {
  readonly resolve: (...paths: string[]) => string;
  readonly relative: (from: string, to: string) => string;
  readonly isAbsolute: (path: string) => boolean;
  readonly dirname: (path: string) => string;
  readonly sep: string;
}

export interface PathKeys {
  readonly key: (target: string) => string;
  readonly same: (left: string, right: string) => boolean;
  readonly inside: (root: string, target: string) => boolean;
  readonly isRoot: (target: string) => boolean;
}

export function makePathKeys(path: PathModule, isWindows: boolean): PathKeys {
  const key = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  return {
    key,
    same: (left, right) => key(left) === key(right),
    inside: (root, target) => {
      const relative = path.relative(key(root), key(target));
      return (
        relative !== "" &&
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      );
    },
    isRoot: (target) => {
      const resolved = path.resolve(target);
      return path.dirname(resolved) === resolved;
    },
  };
}

export interface FolderRuleItem {
  readonly path: string;
  readonly bytes: number;
  readonly items: number;
  readonly modifiedAt: number | null;
  readonly symlink: boolean;
  readonly otherDevice: boolean;
  readonly qualified: boolean;
}

interface FolderRuleRemoval {
  readonly path: string;
  readonly bytes: number;
  readonly items: number;
  readonly modifiedAt: number | null;
  readonly reason: string;
}

export interface FolderRulePlan {
  readonly removals: ReadonlyArray<FolderRuleRemoval>;
  readonly skipped: ReadonlyArray<{ readonly path: string; readonly reason: string }>;
  readonly wouldRun: boolean;
}

interface ProtectedPaths {
  readonly home: string;
  readonly t3Base: string;
  readonly t3State: string;
  readonly projectRoots: ReadonlyArray<string>;
  readonly activeWorktrees: ReadonlyArray<string>;
  readonly threadWorktrees: ReadonlyArray<string>;
  readonly keepRules: ReadonlyArray<string>;
  readonly processCwds: ReadonlyArray<string>;
}

export type ProtectedReason = (item: FolderRuleItem) => string | null;

export function makeProtections(keys: PathKeys, paths: ProtectedPaths): ProtectedReason {
  const holds = (item: string, target: string) =>
    keys.same(item, target) || keys.inside(item, target);
  const touches = (item: string, target: string) =>
    holds(item, target) || keys.inside(target, item);
  const checks: ReadonlyArray<readonly [ReadonlyArray<string>, typeof holds, string]> = [
    [paths.keepRules, touches, "Kept by a folder rule"],
    [[paths.t3State], touches, "T3 Code's data"],
    [[paths.t3Base], holds, "Holds T3 Code's data"],
    [paths.activeWorktrees, touches, "Worktree of an active thread"],
    [paths.threadWorktrees, holds, "Thread worktree, removed by worktree cleanup"],
    [paths.projectRoots, holds, "Holds a project"],
    [[paths.home], holds, "Holds the home folder"],
    [paths.processCwds, holds, "A running program is using it"],
  ];
  return (item) => {
    if (item.symlink) return "Symbolic link";
    if (item.otherDevice) return "On another disk";
    for (const [targets, matches, reason] of checks)
      if (targets.some((target) => matches(item.path, target))) return reason;
    return null;
  };
}

export function isSpaceLow(
  volume: { readonly totalBytes: number; readonly freeBytes: number },
  lowSpacePercent: number,
): boolean {
  return volume.totalBytes > 0 && (volume.freeBytes / volume.totalBytes) * 100 < lowSpacePercent;
}

const formatDays = (days: number) => (days === 1 ? "1 day" : `${days} days`);

export function folderRuleBlockedReason(
  rule: StorageFolderRule,
  facts: {
    readonly exists: boolean;
    readonly directory: boolean;
    readonly home: string;
    readonly t3Base: string;
    readonly projectRoots: ReadonlyArray<string>;
  },
  keys: PathKeys,
): string | null {
  if (!facts.exists) return "The folder doesn't exist";
  if (!facts.directory) return "The path isn't a folder";
  if (rule.action === "keep") return null;
  if (keys.isRoot(rule.path)) return "Rules can't clean a whole filesystem root";
  if (rule.action === "trim") return null;
  const holds = (target: string) => keys.same(rule.path, target) || keys.inside(rule.path, target);
  if (holds(facts.home)) return "Rules can't clean the home folder or a folder holding it";
  if (holds(facts.t3Base)) return "This folder holds T3 Code's data";
  if (facts.projectRoots.some(holds)) return "This folder holds a project";
  if (rule.action === "expire" && rule.days === null) return "Set how many days to keep items";
  if (rule.action === "cap" && rule.maxBytes === null) return "Set a size cap";
  return null;
}

export function planFolderRule(input: {
  readonly rule: StorageFolderRule;
  readonly folderBytes: number;
  readonly items: ReadonlyArray<FolderRuleItem>;
  readonly now: number;
  readonly protectedReason: ProtectedReason;
  readonly spaceLow: boolean;
}): FolderRulePlan {
  const { rule } = input;
  const wouldRun = !rule.onlyWhenLow || input.spaceLow;
  const removals: FolderRuleRemoval[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const because = (reason: string) => (rule.onlyWhenLow ? `${reason} and space is low` : reason);
  const take = (item: FolderRuleItem, reason: string) => {
    const blocked = input.protectedReason(item);
    if (blocked !== null) {
      skipped.push({ path: item.path, reason: blocked });
      return false;
    }
    removals.push({
      path: item.path,
      bytes: item.bytes,
      items: item.items,
      modifiedAt: item.modifiedAt,
      reason: because(reason),
    });
    return true;
  };
  const olderThan = (item: FolderRuleItem, days: number) =>
    item.modifiedAt !== null && item.modifiedAt < input.now - days * DAY_MS;

  if (rule.action === "expire" && rule.days !== null) {
    const days = rule.days;
    for (const item of input.items)
      if (olderThan(item, days)) take(item, `Older than ${formatDays(days)}`);
  } else if (rule.action === "cap" && rule.maxBytes !== null) {
    const cap = rule.maxBytes;
    let total = input.folderBytes;
    const oldestFirst = [...input.items].sort(
      (left, right) =>
        (left.modifiedAt ?? Number.POSITIVE_INFINITY) -
        (right.modifiedAt ?? Number.POSITIVE_INFINITY),
    );
    for (const item of oldestFirst) {
      if (total <= cap) break;
      if (take(item, `Over the ${formatBytes(cap)} cap`)) total -= item.bytes;
    }
  } else if (rule.action === "trim") {
    const days = rule.days ?? DEFAULT_TRIM_DAYS;
    for (const item of input.items)
      if (item.qualified && olderThan(item, days))
        take(item, `Build output idle for ${formatDays(days)}`);
  }
  return { removals, skipped, wouldRun };
}
