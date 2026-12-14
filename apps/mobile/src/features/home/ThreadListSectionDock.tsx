import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { cn } from "../../lib/cn";
import type { ThreadListView } from "../threads/threadListV2";
import { threadListSections, type ThreadListViewCounts } from "./home-list-filter-menu";

export interface ThreadListSectionDockProps {
  readonly view: ThreadListView;
  readonly counts: ThreadListViewCounts;
  readonly onViewChange: (view: ThreadListView) => void;
}

export function ThreadListSectionDock(props: ThreadListSectionDockProps) {
  const m = useMessages();
  const sections = threadListSections(props.counts, props.view, m);
  if (sections.length === 0) return null;
  return (
    <GlassSurface className="mt-2 max-w-full self-center p-1" style={{ borderRadius: 999 }}>
      <ScrollView
        horizontal
        bounces={false}
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="gap-0.5"
      >
        {sections.map((section) => {
          const selected = section.view === props.view;
          return (
            <Pressable
              key={section.view}
              accessibilityRole="button"
              accessibilityLabel={`${section.title}, ${section.count}`}
              accessibilityState={{ selected }}
              hitSlop={{ top: 6, bottom: 6 }}
              className={cn(
                "h-10 min-w-12 flex-row items-center justify-center gap-1.5 rounded-full px-3.5 active:opacity-70",
                selected && "bg-primary",
              )}
              onPress={() => {
                void Haptics.selectionAsync().catch(() => undefined);
                props.onViewChange(selected ? "inbox" : section.view);
              }}
            >
              <SymbolView
                name={section.icon}
                size={17}
                tintColorClassName={selected ? "accent-primary-foreground" : "accent-icon"}
              />
              <AppText
                textRole="footnote"
                numberOfLines={1}
                className={cn(
                  "font-t3-semibold tabular-nums",
                  selected ? "text-primary-foreground" : "text-foreground",
                )}
              >
                {selected ? `${section.title} ${section.count}` : String(section.count)}
              </AppText>
            </Pressable>
          );
        })}
      </ScrollView>
    </GlassSurface>
  );
}
