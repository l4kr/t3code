import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = ["pullRequests", "issues", "usage"] as const;

export const DEFAULT_HIDDEN_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
] as const satisfies ReadonlyArray<(typeof OPTIONAL_NAVIGATION_ENTRIES)[number]>;

export function isDefaultHiddenNavigationEntries(hidden: ReadonlyArray<string>) {
  return (
    hidden.length === DEFAULT_HIDDEN_NAVIGATION_ENTRIES.length &&
    DEFAULT_HIDDEN_NAVIGATION_ENTRIES.every((entry) => hidden.includes(entry))
  );
}

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  usage: msg("Usage"),
};
