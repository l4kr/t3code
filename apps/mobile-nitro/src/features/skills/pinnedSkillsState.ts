import type { PinnedSkill } from "@t3tools/client-runtime/pinnedSkills";

import { readPreferences, savePreferences } from "../../state/preferences.ts";

export function updatePinnedSkills(
  update: (current: ReadonlyArray<PinnedSkill>) => ReadonlyArray<PinnedSkill>,
): void {
  const current = readPreferences().pinnedSkills;
  const next = update(current);
  if (next !== current) void savePreferences({ pinnedSkills: next });
}
