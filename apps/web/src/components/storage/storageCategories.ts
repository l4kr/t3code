import { msg } from "gt-react";

import type { StorageCategory } from "@t3tools/client-runtime/state/storageMap";

export const STORAGE_CATEGORY_TILE_CLASS: Record<StorageCategory, string> = {
  worktree: "border-sky-500/45 bg-sky-500/18 hover:bg-sky-500/28",
  "worktree-settled": "border-amber-500/55 bg-amber-500/22 hover:bg-amber-500/32",
  scratch: "border-violet-500/45 bg-violet-500/18 hover:bg-violet-500/28",
  project: "border-emerald-500/45 bg-emerald-500/18 hover:bg-emerald-500/28",
  t3: "border-indigo-500/45 bg-indigo-500/18 hover:bg-indigo-500/28",
  cache: "border-orange-500/45 bg-orange-500/18 hover:bg-orange-500/28",
  "build-output": "border-rose-500/45 bg-rose-500/18 hover:bg-rose-500/28",
  directory: "border-foreground/14 bg-foreground/6 hover:bg-foreground/11",
  file: "border-foreground/10 bg-foreground/3 hover:bg-foreground/8",
  rest: "border-foreground/10 bg-foreground/4 hover:bg-foreground/8",
  unscanned:
    "border-foreground/12 bg-[repeating-linear-gradient(135deg,color-mix(in_oklab,var(--color-foreground)_7%,transparent)_0_6px,transparent_6px_12px)] hover:bg-foreground/8",
  free: "border-dashed border-foreground/20 bg-transparent hover:bg-foreground/4",
};

export const STORAGE_CATEGORY_SWATCH_CLASS: Record<StorageCategory, string> = {
  worktree: "bg-sky-500/70",
  "worktree-settled": "bg-amber-500/80",
  scratch: "bg-violet-500/70",
  project: "bg-emerald-500/70",
  t3: "bg-indigo-500/70",
  cache: "bg-orange-500/70",
  "build-output": "bg-rose-500/70",
  directory: "bg-foreground/25",
  file: "bg-foreground/15",
  rest: "bg-foreground/15",
  unscanned: "bg-foreground/10",
  free: "border border-dashed border-foreground/40",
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
