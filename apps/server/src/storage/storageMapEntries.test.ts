import { STORAGE_MAP_CHILD_LIMIT, STORAGE_MAP_GRANDCHILD_LIMIT } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import type { StorageScanNode } from "./storageScan.ts";
import { findScanNode, sliceStorageMap, subtractFromScan } from "./storageMapEntries.ts";

const withPosix = (body: (posix: Path.Path) => void) =>
  Effect.gen(function* () {
    body(yield* Path.Path);
  }).pipe(Effect.provide(Path.layer));

const node = (
  name: string,
  bytes: number,
  children: ReadonlyArray<StorageScanNode> | null = null,
  kind: StorageScanNode["kind"] = children === null ? "file" : "directory",
): StorageScanNode => ({
  name,
  kind,
  bytes,
  items: children === null ? (kind === "rest" ? 3 : 1) : children.reduce((n, c) => n + c.items, 0),
  modifiedAt: 1_000,
  children,
  cacheDirTag: false,
  dotnetOutput: false,
  symlink: false,
  otherDevice: false,
  truncated: false,
});

const describeNone = () => ({ tag: null, ruleId: null, inheritedRuleId: null });

describe("storage map slicing", () => {
  it.effect("limits children and grandchildren, folding the remainder into one rest entry", () =>
    withPosix((posix) => {
      const grandchildren = Array.from({ length: 20 }, (_, index) =>
        node(`g${index}`, 100 - index),
      );
      const children = [
        node("wide", 10_000, grandchildren),
        ...Array.from({ length: 60 }, (_, index) => node(`c${index}`, 500 - index)),
        node("", 7, null, "rest"),
      ];
      const entries = sliceStorageMap({
        root: node("data", 50_000, children),
        rootPath: "/data",
        parentPath: "/",
        path: posix,
        volume: null,
        describe: describeNone,
      });
      const direct = entries.filter((entry) => entry.parentPath === "/data");
      expect(direct.filter((entry) => entry.kind !== "rest")).toHaveLength(STORAGE_MAP_CHILD_LIMIT);
      const rest = direct.filter((entry) => entry.kind === "rest");
      expect(rest).toHaveLength(1);
      const kept = new Set(direct.map((entry) => entry.name));
      const dropped = children.filter((child) => child.kind !== "rest" && !kept.has(child.name));
      expect(rest[0]!.bytes).toBe(dropped.reduce((sum, child) => sum + child.bytes, 0) + 7);
      expect(direct[0]!.name).toBe("wide");
      const nested = entries.filter((entry) => entry.parentPath === "/data/wide");
      expect(nested.filter((entry) => entry.kind !== "rest")).toHaveLength(
        STORAGE_MAP_GRANDCHILD_LIMIT,
      );
      expect(nested.filter((entry) => entry.kind === "rest")).toHaveLength(1);
      expect(new Set(entries.map((entry) => entry.path)).size).toBe(entries.length);
    }),
  );

  it.effect("adds unscanned and free space at a volume root and sizes the root to match", () =>
    withPosix((posix) => {
      const entries = sliceStorageMap({
        root: node("/", 600, [node("home", 600, [])]),
        rootPath: "/",
        parentPath: null,
        path: posix,
        volume: { usedBytes: 1_000, freeBytes: 4_000 },
        describe: describeNone,
      });
      const byKind = (kind: string) => entries.find((entry) => entry.kind === kind);
      expect(byKind("unscanned")!.bytes).toBe(400);
      expect(byKind("free")!.bytes).toBe(4_000);
      expect(entries[0]!.bytes).toBe(5_000);
    }),
  );

  it.effect("subtracts a removed item from every cached ancestor", () =>
    withPosix((posix) => {
      const root = node("data", 1_000, [node("a", 800, [node("big", 700), node("x", 100)])]);
      subtractFromScan(root, "/data", "/data/a/big", posix, 700, 1);
      expect(root.bytes).toBe(300);
      expect(findScanNode(root, "/data", "/data/a", posix)!.bytes).toBe(100);
      expect(findScanNode(root, "/data", "/data/a/big", posix)).toBeNull();
    }),
  );
});
