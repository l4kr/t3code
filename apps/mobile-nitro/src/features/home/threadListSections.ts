import type {
  ThreadListSectionCounts,
  ThreadListView,
} from "@t3tools/client-runtime/state/thread-list";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { ChipButton } from "../../ui/MenuChips.tsx";

const SECTIONS = [
  {
    view: "working",
    icon: "circle.dashed",
    label: msg({ context: "thread list section" })`Working`,
    empty: msg("Nothing working"),
  },
  {
    view: "pullRequest",
    icon: "pull-request",
    label: msg({ context: "thread list section" })`Awaiting PR`,
    empty: msg("No threads awaiting a pull request"),
  },
  {
    view: "snoozed",
    icon: "clock",
    label: msg({ context: "thread list section" })`Snoozed`,
    empty: msg("No snoozed threads"),
  },
  {
    view: "settled",
    icon: "checkmark",
    label: msg({ context: "thread list section" })`Settled`,
    empty: msg("No settled threads"),
  },
] as const;

export const SECTION_CHIP_PREFIX = "section:";

/** A chip for each section that holds a thread or is open; pressing the open one goes back to the inbox. */
export function threadListSectionChips(
  counts: ThreadListSectionCounts,
  current: ThreadListView,
  onChange: (view: ThreadListView) => void,
  resolve: MessageResolver,
): ChipButton[] {
  return SECTIONS.flatMap((section) => {
    const open = section.view === current;
    if (!open && counts[section.view] === 0) return [];
    return [
      {
        id: `${SECTION_CHIP_PREFIX}${section.view}`,
        label: open ? resolve(section.label) : String(counts[section.view]),
        icon: section.icon,
        active: open,
        onPress: () => onChange(open ? "inbox" : section.view),
      },
    ];
  });
}

export function threadListSectionEmptyTitle(
  view: Exclude<ThreadListView, "inbox">,
  resolve: MessageResolver,
): string {
  return resolve(SECTIONS.find((section) => section.view === view)!.empty);
}
