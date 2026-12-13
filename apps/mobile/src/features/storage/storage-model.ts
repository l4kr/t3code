import type { StorageFolderRule, StorageVolume } from "@t3tools/contracts";
import {
  removeStorageRule,
  sameRule,
  upsertStorageRule,
  type RuleDraft,
  type RuleDraftAction,
} from "@t3tools/client-runtime/state/storageMap";

export const STORAGE_RULE_ACTIONS: ReadonlyArray<RuleDraftAction> = [
  "none",
  "keep",
  "expire",
  "cap",
  "trim",
];
export const STORAGE_RULE_MAX_DAYS = 365;
export const STORAGE_RULE_GIGABYTES = { min: 1, max: 4000, step: 5 } as const;
export const STORAGE_RULE_PREVIEW_DELAY_MS = 350;

const TRIM_DAYS = 7;

export function withRuleAction(draft: RuleDraft, action: RuleDraftAction): RuleDraft {
  return {
    ...draft,
    action,
    days: action === "trim" && draft.action !== "trim" ? TRIM_DAYS : draft.days,
  };
}

interface StorageRuleFields {
  readonly days: { readonly min: number; readonly idle: boolean } | null;
  readonly gigabytes: boolean;
  readonly onlyWhenLow: boolean;
}

export function storageRuleFields(draft: RuleDraft): StorageRuleFields {
  const { action } = draft;
  return {
    days:
      action === "expire" || action === "trim"
        ? { min: action === "trim" ? 1 : 0, idle: action === "trim" }
        : null,
    gigabytes: action === "cap",
    onlyWhenLow: action !== "none" && action !== "keep",
  };
}

export function storageRuleChange(
  own: StorageFolderRule | null,
  next: StorageFolderRule | null,
): "save" | "remove" | null {
  if (sameRule(next, own)) return null;
  return next === null ? "remove" : "save";
}

export function storageRuleShowsPreview(rule: StorageFolderRule | null): boolean {
  return rule !== null && rule.action !== "keep";
}

export function storageRulesAfter(
  rules: ReadonlyArray<StorageFolderRule>,
  path: string,
  rule: StorageFolderRule | null,
): ReadonlyArray<StorageFolderRule> {
  if (rule !== null) return upsertStorageRule(rules, rule);
  const existing = rules.find((entry) => entry.path === path);
  return existing === undefined ? rules : removeStorageRule(rules, existing.id);
}

export function storageVolumePath(volume: StorageVolume): string | null {
  return volume.roles.includes("home") ? null : volume.mountPath;
}

export function storageShare(bytes: number, totalBytes: number): number {
  if (totalBytes <= 0) return 0;
  return Math.max(0, Math.min(1, bytes / totalBytes));
}

export function storagePathName(path: string): string {
  return path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? path;
}
