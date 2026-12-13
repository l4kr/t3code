import type { StorageCategory } from "@t3tools/client-runtime/state/storageMap";
import type { StorageFolderRule } from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg, part, plural } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";

export const STORAGE_CATEGORY_LABEL = {
  worktree: msg({ context: "storage map category" })`Worktree`,
  "worktree-settled": msg({ context: "storage map category" })`Settled worktree`,
  scratch: msg({ context: "storage map category" })`Scratch`,
  project: msg({ context: "storage map category" })`Project`,
  t3: msg({ context: "storage map category" })`T3 Code data`,
  cache: msg({ context: "storage map category" })`Cache`,
  "build-output": msg({ context: "storage map category" })`Build output`,
  directory: msg({ context: "storage map category" })`Folder`,
  file: msg({ context: "storage map category" })`File`,
  rest: msg({ context: "storage map category" })`Smaller items`,
  unscanned: msg({ context: "storage map category" })`Not scanned`,
  free: msg({ context: "storage map category" })`Free space`,
} as const satisfies Record<StorageCategory, unknown>;

export const STORAGE_CATEGORY_COLOR: Partial<Record<StorageCategory, string>> = {
  worktree: "#0ea5e9",
  "worktree-settled": "#f59e0b",
  scratch: "#8b5cf6",
  project: "#10b981",
  t3: "#6366f1",
  cache: "#f97316",
  "build-output": "#f43f5e",
};

export function storageRuleActionLabel(
  m: MessageResolver,
  action: StorageFolderRule["action"] | "none",
): string {
  switch (action) {
    case "none":
      return m(msg({ context: "storage folder rule" })`No rule`);
    case "keep":
      return m(msg({ context: "storage folder rule, never clean this folder" })`Keep`);
    case "expire":
      return m(msg({ context: "storage folder rule" })`Delete old items`);
    case "cap":
      return m(msg({ context: "storage folder rule" })`Size cap`);
    case "trim":
      return m(msg({ context: "storage folder rule" })`Trim build output`);
  }
}

export function storageRuleSummary(m: MessageResolver, rule: StorageFolderRule): string {
  const days = rule.days ?? 0;
  const base =
    rule.action === "keep"
      ? m(msg({ context: "storage folder rule summary" })`Never clean`)
      : rule.action === "expire"
        ? m(
            msg`Delete items older than ${plural(
              { count: days },
              { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` },
            )}`,
          )
        : rule.action === "cap"
          ? m(msg`Keep under ${{ size: formatBytes(rule.maxBytes ?? 0) }}`)
          : m(
              msg`Trim build output idle ${plural(
                { count: days },
                { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` },
              )}`,
            );
  return rule.onlyWhenLow ? m(msg`${{ rule: base }} · when space is low`) : base;
}

export function storageLastSegment(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}
