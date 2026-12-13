import type { StorageFolderRule } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { storageRuleChange, storageRulesAfter } from "./storage-model";

function rule(overrides: Partial<StorageFolderRule> = {}): StorageFolderRule {
  return {
    id: "rule-a",
    path: "/home/me/.cache",
    action: "expire",
    days: 14,
    maxBytes: null,
    onlyWhenLow: false,
    ...overrides,
  };
}

describe("saving a folder rule", () => {
  const other = rule({ id: "rule-b", path: "/home/me/projects", action: "keep", days: null });

  it("offers save only for a changed rule and remove only when clearing an existing one", () => {
    expect(storageRuleChange(rule(), rule())).toBeNull();
    expect(storageRuleChange(rule(), rule({ days: 30 }))).toBe("save");
    expect(storageRuleChange(rule(), null)).toBe("remove");
    expect(storageRuleChange(null, null)).toBeNull();
  });

  it("changes only the folder's own rule and keeps every other rule", () => {
    const added = rule({ id: "rule-c", path: "/home/me/tmp" });
    expect(storageRulesAfter([other], added.path, added)).toEqual([other, added]);
    const changed = rule({ days: 3 });
    expect(storageRulesAfter([rule(), other], changed.path, changed)).toEqual([changed, other]);
    expect(storageRulesAfter([rule(), other], rule().path, null)).toEqual([other]);
    expect(storageRulesAfter([other], "/home/me/none", null)).toEqual([other]);
  });
});
