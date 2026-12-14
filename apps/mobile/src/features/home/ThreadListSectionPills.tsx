import { useMessages } from "gt-react-native";
import { ScrollView } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { ThreadListView } from "../threads/threadListV2";
import { threadListSections, type ThreadListViewCounts } from "./home-list-filter-menu";

export interface ThreadListSectionPillsProps {
  readonly view: ThreadListView;
  readonly counts: ThreadListViewCounts;
  readonly onViewChange: (view: ThreadListView) => void;
  readonly glass?: boolean;
}

export function ThreadListSectionPills(props: ThreadListSectionPillsProps) {
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  return threadListSections(props.counts, props.view, m).map((section) => {
    const selected = section.view === props.view;
    return (
      <Chip
        key={section.view}
        icon={section.icon}
        label={selected ? section.title : String(section.count)}
        accessibilityLabel={`${section.title}, ${section.count}`}
        selected={selected}
        glass={props.glass}
        colorScheme={themeAppearance}
        onPress={() => props.onViewChange(selected ? "inbox" : section.view)}
      />
    );
  });
}

export function ThreadListSectionBar(
  props: ThreadListSectionPillsProps & { readonly inset: number },
) {
  if (threadListSections(props.counts, props.view).length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{
        paddingHorizontal: props.inset,
        paddingTop: 2,
        paddingBottom: 8,
        gap: 6,
      }}
    >
      <ThreadListSectionPills {...props} />
    </ScrollView>
  );
}
