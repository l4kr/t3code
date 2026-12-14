import type { ThreadListView } from "@t3tools/client-runtime/state/thread-list";
import { Text, View } from "nitro-ui-renderer";

import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import type { ThreadListSectionTab } from "./threadListSections.ts";

const TAB_HEIGHT = 40;
const DOCK_PADDING = 4;

export const THREAD_LIST_SECTION_DOCK_HEIGHT = TAB_HEIGHT + DOCK_PADDING * 2;

export function ThreadListSectionDock(props: {
  readonly tabs: ReadonlyArray<ThreadListSectionTab>;
  readonly bottom: number;
  readonly maxWidth: number;
  readonly onViewChange: (view: ThreadListView) => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        position: "absolute",
        bottom: props.bottom,
        alignSelf: "center",
        maxWidth: props.maxWidth,
      }}
    >
      <GlassSurface
        cornerRadius={THREAD_LIST_SECTION_DOCK_HEIGHT / 2}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 2,
          padding: DOCK_PADDING,
          maxWidth: props.maxWidth,
        }}
      >
        {props.tabs.map((tab) => (
          <Pressable
            key={tab.view}
            onPress={() => {
              impactHaptic();
              props.onViewChange(tab.open ? "inbox" : tab.view);
            }}
            layout={{
              height: TAB_HEIGHT,
              minWidth: 52,
              flexShrink: tab.open ? 1 : 0,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              paddingLeft: 14,
              paddingRight: 14,
            }}
            style={
              tab.open
                ? { background: theme.primary, cornerRadius: TAB_HEIGHT / 2 }
                : { cornerRadius: TAB_HEIGHT / 2 }
            }
          >
            <Icon
              name={tab.icon}
              size={15}
              color={tab.open ? theme.primaryForeground : theme.icon}
            />
            <Text
              fontSize={15}
              fontWeight="semibold"
              color={tab.open ? theme.primaryForeground : theme.foreground}
              numberOfLines={1}
              iosRenderer="core-text"
              layout={{ flexShrink: 1 }}
            >
              {tab.open ? `${tab.label} ${tab.count}` : String(tab.count)}
            </Text>
          </Pressable>
        ))}
      </GlassSurface>
    </View>
  );
}
