import type { StorageFolderRule } from "@t3tools/contracts";
import type { RuleDraftAction } from "@t3tools/client-runtime/state/storageMap";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { part, plural, useGT } from "gt-react-native";

export function useStorageRuleActionLabel() {
  const gt = useGT();
  return (action: RuleDraftAction) =>
    action === "none"
      ? gt({ context: "storage folder rule" })`No rule`
      : action === "keep"
        ? gt({ context: "storage folder rule, never clean this folder" })`Keep`
        : action === "expire"
          ? gt({ context: "storage folder rule" })`Delete old items`
          : action === "cap"
            ? gt({ context: "storage folder rule" })`Size cap`
            : gt({ context: "storage folder rule" })`Trim build output`;
}

export function useStorageRuleSummary() {
  const gt = useGT();
  return (rule: StorageFolderRule) => {
    const days = rule.days ?? 0;
    const base =
      rule.action === "keep"
        ? gt({ context: "storage folder rule summary" })`Never clean`
        : rule.action === "expire"
          ? gt`Delete items older than ${plural({ count: days }, { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` })}`
          : rule.action === "cap"
            ? gt`Keep under ${{ size: formatBytes(rule.maxBytes ?? 0) }}`
            : gt`Trim build output idle ${plural({ count: days }, { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` })}`;
    return rule.onlyWhenLow ? gt`${{ rule: base }} · when space is low` : base;
  };
}
