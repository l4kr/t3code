import {
  type StorageEntry,
  type StorageFolderRule,
  type StorageFolderRuleAction,
  type StorageMap,
  type StorageVolume,
  WS_METHODS,
} from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const OVERVIEW_REFRESH_MS = 60_000;
const SCAN_REFRESH_MS = 1_500;
const PREVIEW_STALE_MS = 15_000;

export type StorageTone = "warning" | "error" | null;

export function storageTone(volume: StorageVolume, lowSpacePercent: number): StorageTone {
  if (volume.totalBytes <= 0) return null;
  const freePercent = (volume.freeBytes / volume.totalBytes) * 100;
  if (freePercent < lowSpacePercent) return "error";
  if (freePercent < lowSpacePercent * 2) return "warning";
  return null;
}

export function primaryVolume(volumes: ReadonlyArray<StorageVolume>): StorageVolume | null {
  const home = volumes.find((volume) => volume.roles.includes("home"));
  if (home !== undefined) return home;
  let fullest: StorageVolume | null = null;
  for (const volume of volumes) {
    if (volume.totalBytes <= 0) continue;
    const share = volume.freeBytes / volume.totalBytes;
    if (fullest === null || share < fullest.freeBytes / fullest.totalBytes) fullest = volume;
  }
  return fullest;
}

export function upsertStorageRule(
  rules: ReadonlyArray<StorageFolderRule>,
  rule: StorageFolderRule,
): ReadonlyArray<StorageFolderRule> {
  const index = rules.findIndex((entry) => entry.id === rule.id || entry.path === rule.path);
  if (index === -1) return [...rules, rule];
  return rules.flatMap((entry, position) => {
    if (position === index) return [rule];
    return entry.id === rule.id || entry.path === rule.path ? [] : [entry];
  });
}

export function removeStorageRule(
  rules: ReadonlyArray<StorageFolderRule>,
  id: string,
): ReadonlyArray<StorageFolderRule> {
  return rules.filter((rule) => rule.id !== id);
}

export function createStorageMapEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const overview = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:storage:overview",
    tag: WS_METHODS.serverGetStorageOverview,
    staleTimeMs: OVERVIEW_REFRESH_MS - 5_000,
    refreshIntervalMs: OVERVIEW_REFRESH_MS,
  });

  const map = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:storage:map",
    tag: WS_METHODS.serverGetStorageMap,
    refreshIntervalMs: SCAN_REFRESH_MS,
    isFinal: (value: StorageMap) => value.scanPhase === "idle",
  });

  const rescan = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:storage:rescan",
    tag: WS_METHODS.serverRescanStorage,
    concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
  });

  const previewRule = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:storage:preview-rule",
    tag: WS_METHODS.serverPreviewStorageRule,
    staleTimeMs: PREVIEW_STALE_MS,
  });

  return { overview, map, rescan, previewRule };
}

const GiB = 1024 ** 3;

const DEFAULT_RULE_DAYS = { expire: 14, trim: 7 } as const;
const DEFAULT_RULE_GIGABYTES = 20;

export type StorageCategory =
  | "worktree"
  | "worktree-settled"
  | "scratch"
  | "project"
  | "t3"
  | "cache"
  | "build-output"
  | "directory"
  | "file"
  | "rest"
  | "unscanned"
  | "free";

export function storageCategory(entry: StorageEntry): StorageCategory {
  if (entry.kind !== "directory") return entry.kind;
  const tag = entry.tag;
  if (tag === null) return "directory";
  if (tag.kind === "worktree") return tag.settled === true ? "worktree-settled" : "worktree";
  return tag.kind;
}

export function storageChildren(
  entries: ReadonlyArray<StorageEntry>,
): ReadonlyMap<string, ReadonlyArray<StorageEntry>> {
  const byParent = new Map<string, StorageEntry[]>();
  for (const entry of entries) {
    if (entry.parentPath === null) continue;
    const siblings = byParent.get(entry.parentPath);
    if (siblings === undefined) byParent.set(entry.parentPath, [entry]);
    else siblings.push(entry);
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => b.bytes - a.bytes);
  return byParent;
}

export interface PathCrumb {
  readonly path: string;
  readonly name: string;
}

export function pathCrumbs(path: string, mountPath: string): ReadonlyArray<PathCrumb> {
  const separator = mountPath.includes("\\") || path.includes("\\") ? "\\" : "/";
  const crumbs: PathCrumb[] = [{ path: mountPath, name: mountPath }];
  if (path === mountPath || !path.startsWith(mountPath)) return crumbs;
  const rest = path.slice(mountPath.length).split(separator).filter(Boolean);
  let current = mountPath;
  for (const name of rest) {
    current = current.endsWith(separator) ? `${current}${name}` : `${current}${separator}${name}`;
    crumbs.push({ path: current, name });
  }
  return crumbs;
}

export type RuleDraftAction = StorageFolderRuleAction | "none";

export interface RuleDraft {
  readonly action: RuleDraftAction;
  readonly days: number;
  readonly gigabytes: number;
  readonly onlyWhenLow: boolean;
}

export function ruleDraft(rule: StorageFolderRule | null): RuleDraft {
  if (rule === null) {
    return {
      action: "none",
      days: DEFAULT_RULE_DAYS.expire,
      gigabytes: DEFAULT_RULE_GIGABYTES,
      onlyWhenLow: false,
    };
  }
  return {
    action: rule.action,
    days: rule.days ?? (rule.action === "trim" ? DEFAULT_RULE_DAYS.trim : DEFAULT_RULE_DAYS.expire),
    gigabytes: rule.maxBytes === null ? DEFAULT_RULE_GIGABYTES : rule.maxBytes / GiB,
    onlyWhenLow: rule.onlyWhenLow,
  };
}

export function ruleFromDraft(
  draft: RuleDraft,
  id: string,
  path: string,
): StorageFolderRule | null {
  if (draft.action === "none") return null;
  const usesDays = draft.action === "expire" || draft.action === "trim";
  return {
    id,
    path,
    action: draft.action,
    days: usesDays ? Math.max(0, Math.round(draft.days)) : null,
    maxBytes: draft.action === "cap" ? Math.max(0, Math.round(draft.gigabytes * GiB)) : null,
    onlyWhenLow: draft.action === "keep" ? false : draft.onlyWhenLow,
  };
}

export function sameRule(a: StorageFolderRule | null, b: StorageFolderRule | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.action === b.action &&
    a.days === b.days &&
    a.maxBytes === b.maxBytes &&
    a.onlyWhenLow === b.onlyWhenLow &&
    a.path === b.path
  );
}

export interface StorageFolder {
  readonly root: StorageEntry;
  readonly children: ReadonlyArray<StorageEntry>;
  readonly usedBytes: number;
  readonly atVolumeRoot: boolean;
}

export function storageFolder(map: StorageMap | null): StorageFolder | null {
  if (map === null) return null;
  const root = map.entries.find((entry) => entry.path === map.rootPath);
  if (root === undefined) return null;
  const tiles = storageChildren(map.entries).get(root.path) ?? [];
  const freeBytes = tiles.reduce((sum, tile) => sum + (tile.kind === "free" ? tile.bytes : 0), 0);
  return {
    root,
    children: tiles.filter((tile) => tile.kind !== "free"),
    usedBytes: Math.max(0, root.bytes - freeBytes),
    atVolumeRoot: map.volume !== null && root.path === map.volume.mountPath,
  };
}

export function storageFolderRules(
  entry: StorageEntry,
  rules: ReadonlyArray<StorageFolderRule>,
): { readonly own: StorageFolderRule | null; readonly inherited: StorageFolderRule | null } {
  const own =
    rules.find((rule) => rule.id === entry.ruleId) ??
    rules.find((rule) => rule.path === entry.path) ??
    null;
  const inherited =
    own === null && entry.inheritedRuleId !== null
      ? (rules.find((rule) => rule.id === entry.inheritedRuleId) ?? null)
      : null;
  return { own, inherited };
}

export function opensInStorageMap(entry: StorageEntry): boolean {
  return entry.kind === "directory";
}

export const STORAGE_RULE_DAY_STEPS: ReadonlyArray<number> = [
  0, 1, 2, 3, 7, 14, 30, 60, 90, 180, 365,
];
export const STORAGE_RULE_GIGABYTE_STEPS: ReadonlyArray<number> = [
  1, 2, 5, 10, 20, 50, 100, 200, 500, 1000,
];

export function stepStorageRuleValue(
  value: number,
  steps: ReadonlyArray<number>,
  direction: 1 | -1,
): number {
  if (direction === 1) return steps.find((step) => step > value) ?? value;
  return steps.findLast((step) => step < value) ?? value;
}
