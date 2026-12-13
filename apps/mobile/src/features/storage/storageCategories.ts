import { msg } from "gt-react-native";

import type { StorageCategory } from "@t3tools/client-runtime/state/storageMap";

export const STORAGE_CATEGORY_SWATCH_CLASS: Record<StorageCategory, string> = {
  worktree: "bg-sky-500",
  "worktree-settled": "bg-amber-500",
  scratch: "bg-violet-500",
  project: "bg-emerald-500",
  t3: "bg-indigo-500",
  cache: "bg-orange-500",
  "build-output": "bg-rose-500",
  directory: "bg-foreground-muted",
  file: "bg-foreground-tertiary",
  rest: "bg-foreground-tertiary",
  unscanned: "bg-subtle-strong",
  free: "bg-subtle",
};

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

const TAGGED: ReadonlySet<StorageCategory> = new Set([
  "worktree",
  "worktree-settled",
  "scratch",
  "project",
  "t3",
  "cache",
  "build-output",
]);

export function isTaggedStorageCategory(category: StorageCategory): boolean {
  return TAGGED.has(category);
}
