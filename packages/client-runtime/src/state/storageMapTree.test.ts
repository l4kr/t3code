import type { StorageEntry, StorageFolderRule } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  pathCrumbs,
  ruleFromDraft,
  ruleDraft,
  storageCategory,
  storageChildren,
  storageFolder,
  storageFolderRules,
  stepStorageRuleValue,
  opensInStorageMap,
} from "./storageMap.ts";

const entry = (overrides: Partial<StorageEntry>): StorageEntry => ({
  path: "/x",
  name: "x",
  parentPath: null,
  kind: "directory",
  bytes: 1,
  items: 1,
  modifiedAt: null,
  hasChildren: false,
  tag: null,
  ruleId: null,
  inheritedRuleId: null,
  ...overrides,
});

describe("pathCrumbs", () => {
  it("walks from the volume root down to the folder", () => {
    expect(pathCrumbs("/home/dev/.cache", "/")).toEqual([
      { path: "/", name: "/" },
      { path: "/home", name: "home" },
      { path: "/home/dev", name: "dev" },
      { path: "/home/dev/.cache", name: ".cache" },
    ]);
  });

  it("starts at a mount point below the filesystem root", () => {
    expect(pathCrumbs("/mnt/data/media", "/mnt/data")).toEqual([
      { path: "/mnt/data", name: "/mnt/data" },
      { path: "/mnt/data/media", name: "media" },
    ]);
  });

  it("handles Windows drive paths", () => {
    expect(pathCrumbs("C:\\Users\\me\\AppData", "C:\\")).toEqual([
      { path: "C:\\", name: "C:\\" },
      { path: "C:\\Users", name: "Users" },
      { path: "C:\\Users\\me", name: "me" },
      { path: "C:\\Users\\me\\AppData", name: "AppData" },
    ]);
  });

  it("shows just the folder when it is the mount itself", () => {
    expect(pathCrumbs("/", "/")).toEqual([{ path: "/", name: "/" }]);
  });
});

describe("storageCategory", () => {
  it("separates settled worktrees from active ones", () => {
    const tag = { kind: "worktree" as const, threadId: null, title: "t", settled: true };
    expect(storageCategory(entry({ tag }))).toBe("worktree-settled");
    expect(storageCategory(entry({ tag: { ...tag, settled: false } }))).toBe("worktree");
  });

  it("uses the entry kind for synthetic tiles", () => {
    expect(storageCategory(entry({ kind: "free" }))).toBe("free");
    expect(storageCategory(entry({ kind: "unscanned" }))).toBe("unscanned");
    expect(storageCategory(entry({ kind: "rest" }))).toBe("rest");
    expect(storageCategory(entry({ kind: "file" }))).toBe("file");
  });

  it("falls back to a plain folder", () => {
    expect(storageCategory(entry({}))).toBe("directory");
  });
});

describe("storageChildren", () => {
  it("groups entries under their parent, largest first", () => {
    const children = storageChildren([
      entry({ path: "/", parentPath: null, bytes: 10 }),
      entry({ path: "/a", parentPath: "/", bytes: 2 }),
      entry({ path: "/b", parentPath: "/", bytes: 7 }),
      entry({ path: "/a/c", parentPath: "/a", bytes: 1 }),
    ]);
    expect(children.get("/")?.map((child) => child.path)).toEqual(["/b", "/a"]);
    expect(children.get("/a")?.map((child) => child.path)).toEqual(["/a/c"]);
  });
});

describe("rule drafts", () => {
  const GiB = 1024 ** 3;
  const saved: StorageFolderRule = {
    id: "r1",
    path: "/cache",
    action: "cap",
    days: null,
    maxBytes: 20 * GiB,
    onlyWhenLow: true,
  };

  it("round-trips a saved rule", () => {
    expect(ruleFromDraft(ruleDraft(saved), "r1", "/cache")).toEqual(saved);
  });

  it("starts a new folder without a rule", () => {
    expect(ruleDraft(null).action).toBe("none");
    expect(ruleFromDraft(ruleDraft(null), "id", "/x")).toBeNull();
  });

  it("gives expire and trim rules their day count and drops the size", () => {
    const draft = { ...ruleDraft(null), action: "expire" as const, days: 14, gigabytes: 5 };
    expect(ruleFromDraft(draft, "id", "/x")).toEqual({
      id: "id",
      path: "/x",
      action: "expire",
      days: 14,
      maxBytes: null,
      onlyWhenLow: false,
    });
  });

  it("keeps rules carry no parameters", () => {
    const draft = { ...ruleDraft(null), action: "keep" as const, onlyWhenLow: true };
    expect(ruleFromDraft(draft, "id", "/x")).toEqual({
      id: "id",
      path: "/x",
      action: "keep",
      days: null,
      maxBytes: null,
      onlyWhenLow: false,
    });
  });
});

describe("storageFolder", () => {
  const volume = { mountPath: "/", totalBytes: 1000, freeBytes: 400, roles: ["home" as const] };
  const map = (rootPath: string, entries: ReadonlyArray<StorageEntry>) => ({
    volume,
    rootPath,
    entries,
    scanPhase: "idle" as const,
    scannedAt: 1,
  });

  it("lists a folder's contents largest first, without the free-space tile", () => {
    const folder = storageFolder(
      map("/", [
        entry({ path: "/", name: "/", bytes: 1000, hasChildren: true }),
        entry({ path: "/small", name: "small", parentPath: "/", bytes: 100 }),
        entry({ path: "/(free)", name: "", parentPath: "/", kind: "free", bytes: 400 }),
        entry({ path: "/big", name: "big", parentPath: "/", bytes: 500 }),
      ]),
    );
    expect(folder?.children.map((child) => child.path)).toEqual(["/big", "/small"]);
  });

  it("counts only used space at the disk root", () => {
    const folder = storageFolder(
      map("/", [
        entry({ path: "/", name: "/", bytes: 1000, hasChildren: true }),
        entry({ path: "/big", name: "big", parentPath: "/", bytes: 600 }),
        entry({ path: "/(free)", name: "", parentPath: "/", kind: "free", bytes: 400 }),
      ]),
    );
    expect(folder?.usedBytes).toBe(600);
    expect(folder?.atVolumeRoot).toBe(true);
  });

  it("is a plain folder below the disk root", () => {
    const folder = storageFolder(
      map("/home", [entry({ path: "/home", name: "home", bytes: 300, hasChildren: true })]),
    );
    expect(folder?.usedBytes).toBe(300);
    expect(folder?.atVolumeRoot).toBe(false);
  });

  it("waits for the scan to reach the folder", () => {
    expect(storageFolder(map("/home", []))).toBeNull();
    expect(storageFolder(null)).toBeNull();
  });
});

describe("storageFolderRules", () => {
  const rule = (id: string, path: string): StorageFolderRule => ({
    id,
    path,
    action: "expire",
    days: 7,
    maxBytes: null,
    onlyWhenLow: false,
  });
  const rules = [rule("own", "/a/b"), rule("parent", "/a")];

  it("finds a folder's own rule", () => {
    expect(storageFolderRules(entry({ path: "/a/b", ruleId: "own" }), rules)).toEqual({
      own: rules[0],
      inherited: null,
    });
  });

  it("finds a rule saved after the map was scanned", () => {
    expect(storageFolderRules(entry({ path: "/a/b" }), rules)).toEqual({
      own: rules[0],
      inherited: null,
    });
  });

  it("falls back to the rule it inherits", () => {
    expect(storageFolderRules(entry({ path: "/a/c", inheritedRuleId: "parent" }), rules)).toEqual({
      own: null,
      inherited: rules[1],
    });
  });
});

describe("stepStorageRuleValue", () => {
  const steps = [1, 7, 14, 30];

  it("moves to the next preset either way", () => {
    expect(stepStorageRuleValue(7, steps, 1)).toBe(14);
    expect(stepStorageRuleValue(7, steps, -1)).toBe(1);
  });

  it("snaps a value between presets to the nearest one in that direction", () => {
    expect(stepStorageRuleValue(10, steps, 1)).toBe(14);
    expect(stepStorageRuleValue(10, steps, -1)).toBe(7);
  });

  it("stops at either end", () => {
    expect(stepStorageRuleValue(30, steps, 1)).toBe(30);
    expect(stepStorageRuleValue(1, steps, -1)).toBe(1);
    expect(stepStorageRuleValue(90, steps, -1)).toBe(30);
  });

  it("keeps a value beyond the presets when stepping further out", () => {
    expect(stepStorageRuleValue(90, steps, 1)).toBe(90);
    expect(stepStorageRuleValue(0, steps, -1)).toBe(0);
  });
});

describe("opensInStorageMap", () => {
  it("opens any folder, even an emptied one", () => {
    expect(opensInStorageMap(entry({ kind: "directory", items: 0, hasChildren: false }))).toBe(
      true,
    );
    expect(opensInStorageMap(entry({ kind: "file" }))).toBe(false);
  });
});
