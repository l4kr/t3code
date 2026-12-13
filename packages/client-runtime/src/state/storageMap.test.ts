import { describe, expect, it } from "@effect/vitest";
import type { StorageFolderRule, StorageVolume } from "@t3tools/contracts";

import { primaryVolume, removeStorageRule, storageTone, upsertStorageRule } from "./storageMap.ts";

const GiB = 1024 ** 3;

const volume = (
  mountPath: string,
  totalGiB: number,
  freeGiB: number,
  roles: StorageVolume["roles"] = [],
): StorageVolume => ({
  mountPath,
  totalBytes: totalGiB * GiB,
  freeBytes: freeGiB * GiB,
  roles,
});

const rule = (id: string, path: string): StorageFolderRule => ({
  id,
  path,
  action: "expire",
  days: 14,
  maxBytes: null,
  onlyWhenLow: false,
});

describe("storageTone", () => {
  it("stays quiet while free space is above twice the low-space threshold", () => {
    expect(storageTone(volume("/", 500, 120), 10)).toBeNull();
  });

  it("warns when free space nears the threshold", () => {
    expect(storageTone(volume("/", 500, 80), 10)).toBe("warning");
  });

  it("errors once free space is under the threshold", () => {
    expect(storageTone(volume("/", 500, 3), 10)).toBe("error");
  });

  it("treats an empty volume as quiet", () => {
    expect(storageTone(volume("/", 0, 0), 10)).toBeNull();
  });
});

describe("primaryVolume", () => {
  it("prefers the volume that holds the home directory", () => {
    const home = volume("/home", 100, 50, ["home"]);
    expect(primaryVolume([volume("/data", 4000, 10, ["project"]), home])).toBe(home);
  });

  it("falls back to the fullest volume when none holds home", () => {
    const tight = volume("/b", 100, 1, ["project"]);
    expect(primaryVolume([volume("/a", 100, 90, ["t3"]), tight])).toBe(tight);
  });

  it("has nothing to show without volumes", () => {
    expect(primaryVolume([])).toBeNull();
  });
});

describe("folder rule edits", () => {
  it("replaces the rule with the same id and keeps the others in place", () => {
    const rules = [rule("a", "/x"), rule("b", "/y")];
    const next = upsertStorageRule(rules, { ...rule("a", "/x"), days: 3 });
    expect(next.map((entry) => [entry.id, entry.days])).toEqual([
      ["a", 3],
      ["b", 14],
    ]);
  });

  it("replaces a rule on the same folder instead of stacking a second one", () => {
    const next = upsertStorageRule([rule("a", "/x")], rule("c", "/x"));
    expect(next.map((entry) => entry.id)).toEqual(["c"]);
  });

  it("appends a rule for a new folder", () => {
    const next = upsertStorageRule([rule("a", "/x")], rule("b", "/y"));
    expect(next.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("removes a rule by id", () => {
    expect(removeStorageRule([rule("a", "/x"), rule("b", "/y")], "a")).toEqual([rule("b", "/y")]);
  });
});
