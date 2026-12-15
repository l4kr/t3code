import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { AnimationCurve, Text, View, type ViewRef } from "nitro-ui-renderer";

import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import type { ThreadListSectionTab } from "./threadListSections.ts";

export const THREAD_LIST_SECTION_POPOVER_HEADER_HEIGHT = 52;
const CLOSE_SECONDS = 0.2;
const SCRIM = "#00000040";

export function ThreadListSectionPopover(props: {
  readonly section: ThreadListSectionTab | null;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly children: ReactNode;
  readonly onDismiss: () => void;
}) {
  const theme = useTheme();
  const [shown, setShown] = useState(props.section);
  if (props.section !== null && props.section !== shown) setShown(props.section);
  const panelRef = useRef<ViewRef | null>(null);
  const backdropRef = useRef<ViewRef | null>(null);
  const open = props.section !== null;
  const openView = props.section?.view ?? null;
  const wasOpen = useRef(false);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    if (panel === null || backdrop === null) return;
    if (open && !wasOpen.current) {
      wasOpen.current = true;
      panel.opacity = 0;
      panel.setScale(0.82, 0.82, 1);
      panel.setTranslation(0, 48, 0);
      backdrop.opacity = 0;
      panel
        .animateSpring(0.55, 0.8, () => {
          panel.opacity = 1;
          panel.setScale(1, 1, 1);
          panel.setTranslation(0, 0, 0);
        })
        .startAnimation();
      backdrop
        .animate(0.25, AnimationCurve.EaseOut, () => {
          backdrop.opacity = 1;
        })
        .startAnimation();
      return;
    }
    if (open) return;
    if (!wasOpen.current) return;
    wasOpen.current = false;
    panel
      .animate(CLOSE_SECONDS, AnimationCurve.EaseIn, () => {
        panel.opacity = 0;
        panel.setScale(0.9, 0.9, 1);
        panel.setTranslation(0, 28, 0);
      })
      .startAnimation();
    backdrop
      .animate(CLOSE_SECONDS, AnimationCurve.EaseIn, () => {
        backdrop.opacity = 0;
      })
      .startAnimation();
    const timer = setTimeout(() => setShown(null), CLOSE_SECONDS * 1000);
    return () => clearTimeout(timer);
  }, [open]);

  const previousView = useRef(openView);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const previous = previousView.current;
    previousView.current = openView;
    if (panel === null || openView === null || previous === null || previous === openView) return;
    panel.setScale(0.96, 0.96, 1);
    panel
      .animateSpring(0.4, 0.72, () => {
        panel.setScale(1, 1, 1);
      })
      .startAnimation();
  }, [openView]);

  if (shown === null) return null;
  return (
    <View
      layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      isUserInteractionEnabled={open}
    >
      <View
        ref={backdropRef}
        layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
        style={{ background: SCRIM }}
      >
        <Pressable onPress={props.onDismiss} layout={{ flex: 1 }} />
      </View>
      <View
        ref={panelRef}
        layout={{
          position: "absolute",
          bottom: props.bottom,
          alignSelf: "center",
          width: props.width,
          height: props.height,
        }}
      >
        <GlassSurface cornerRadius={28} layout={{ flex: 1, overflow: "hidden" }}>
          <View
            layout={{
              height: THREAD_LIST_SECTION_POPOVER_HEADER_HEIGHT,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingLeft: 20,
              paddingRight: 20,
            }}
          >
            <Icon name={shown.icon} size={16} color={theme.foreground} />
            <Text fontSize={17} fontWeight="semibold" color={theme.foreground} numberOfLines={1}>
              {shown.label}
            </Text>
            <Text fontSize={17} color={theme.tertiary}>
              {String(shown.count)}
            </Text>
          </View>
          {props.children}
        </GlassSurface>
      </View>
    </View>
  );
}
