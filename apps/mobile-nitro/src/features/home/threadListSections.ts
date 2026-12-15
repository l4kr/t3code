import type {
  ThreadListSectionCounts,
  ThreadListView,
} from "@t3tools/client-runtime/state/thread-list";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";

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

export type ThreadListSection = Exclude<ThreadListView, "inbox">;

export type ThreadListSectionTab = {
  readonly view: ThreadListSection;
  readonly icon: string;
  readonly label: string;
  readonly count: number;
  readonly open: boolean;
};

export function threadListSectionTabs(
  counts: ThreadListSectionCounts,
  current: ThreadListSection | null,
  resolve: MessageResolver,
): ThreadListSectionTab[] {
  return SECTIONS.flatMap((section) => {
    const open = section.view === current;
    if (!open && counts[section.view] === 0) return [];
    return [
      {
        view: section.view,
        icon: section.icon,
        label: resolve(section.label),
        count: counts[section.view],
        open,
      },
    ];
  });
}

export function threadListSectionEmptyTitle(
  view: ThreadListSection,
  resolve: MessageResolver,
): string {
  return resolve(SECTIONS.find((section) => section.view === view)!.empty);
}
