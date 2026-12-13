import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const DEFAULT_STORAGE_LOW_SPACE_PERCENT = 10;
export const StorageLowSpacePercent = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 50 }),
);

export const StorageFolderRuleAction = Schema.Literals(["keep", "expire", "cap", "trim"]);
export type StorageFolderRuleAction = typeof StorageFolderRuleAction.Type;

export const StorageFolderRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  action: StorageFolderRuleAction,
  days: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3650 }))),
  maxBytes: Schema.NullOr(NonNegativeInt),
  onlyWhenLow: Schema.Boolean,
});
export type StorageFolderRule = typeof StorageFolderRule.Type;

export const StorageVolumeRole = Schema.Literals(["home", "t3", "worktrees", "project"]);
export type StorageVolumeRole = typeof StorageVolumeRole.Type;

export const StorageVolume = Schema.Struct({
  mountPath: TrimmedNonEmptyString,
  totalBytes: NonNegativeInt,
  freeBytes: NonNegativeInt,
  roles: Schema.Array(StorageVolumeRole),
});
export type StorageVolume = typeof StorageVolume.Type;

export const StorageScanPhase = Schema.Literals(["idle", "scanning"]);
export type StorageScanPhase = typeof StorageScanPhase.Type;

export const StorageOverview = Schema.Struct({
  volumes: Schema.Array(StorageVolume),
  lowSpacePercent: StorageLowSpacePercent,
  scanPhase: StorageScanPhase,
  scannedAt: Schema.NullOr(NonNegativeInt),
});
export type StorageOverview = typeof StorageOverview.Type;

export const StorageEntryKind = Schema.Literals(["directory", "file", "rest", "unscanned", "free"]);
export type StorageEntryKind = typeof StorageEntryKind.Type;

export const StorageEntryTagKind = Schema.Literals([
  "worktree",
  "scratch",
  "project",
  "t3",
  "cache",
  "build-output",
]);
export type StorageEntryTagKind = typeof StorageEntryTagKind.Type;

export const StorageEntryTag = Schema.Struct({
  kind: StorageEntryTagKind,
  threadId: Schema.NullOr(ThreadId),
  title: Schema.NullOr(Schema.String),
  settled: Schema.NullOr(Schema.Boolean),
});
export type StorageEntryTag = typeof StorageEntryTag.Type;

export const StorageEntry = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  parentPath: Schema.NullOr(Schema.String),
  kind: StorageEntryKind,
  bytes: NonNegativeInt,
  items: NonNegativeInt,
  modifiedAt: Schema.NullOr(NonNegativeInt),
  hasChildren: Schema.Boolean,
  tag: Schema.NullOr(StorageEntryTag),
  ruleId: Schema.NullOr(TrimmedNonEmptyString),
  inheritedRuleId: Schema.NullOr(TrimmedNonEmptyString),
});
export type StorageEntry = typeof StorageEntry.Type;

export const StorageMapInput = Schema.Struct({
  path: Schema.NullOr(TrimmedNonEmptyString),
});
export type StorageMapInput = typeof StorageMapInput.Type;

export const StorageMap = Schema.Struct({
  volume: Schema.NullOr(StorageVolume),
  rootPath: Schema.String,
  entries: Schema.Array(StorageEntry),
  scanPhase: StorageScanPhase,
  scannedAt: Schema.NullOr(NonNegativeInt),
});
export type StorageMap = typeof StorageMap.Type;

export const StorageRescanInput = Schema.Struct({
  path: Schema.NullOr(TrimmedNonEmptyString),
});
export type StorageRescanInput = typeof StorageRescanInput.Type;

export const StorageRulePreviewInput = Schema.Struct({
  rule: StorageFolderRule,
});
export type StorageRulePreviewInput = typeof StorageRulePreviewInput.Type;

export const StorageRulePreviewItem = Schema.Struct({
  path: Schema.String,
  bytes: NonNegativeInt,
  modifiedAt: Schema.NullOr(NonNegativeInt),
});
export type StorageRulePreviewItem = typeof StorageRulePreviewItem.Type;

export const StorageRulePreview = Schema.Struct({
  bytes: NonNegativeInt,
  items: NonNegativeInt,
  samples: Schema.Array(StorageRulePreviewItem),
  skipped: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      reason: Schema.String,
    }),
  ),
  blockedReason: Schema.NullOr(Schema.String),
  wouldRunNow: Schema.Boolean,
});
export type StorageRulePreview = typeof StorageRulePreview.Type;

export const STORAGE_RULE_PREVIEW_SAMPLE_LIMIT = 12;
export const STORAGE_MAP_CHILD_LIMIT = 48;
export const STORAGE_MAP_GRANDCHILD_LIMIT = 12;

export class StorageMapError extends Schema.TaggedError<StorageMapError>()("StorageMapError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}
