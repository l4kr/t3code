import {
  setPinnedSkillBackground,
  skillLabel,
  togglePinnedSkill,
} from "@t3tools/client-runtime/pinnedSkills";
import type { EnvironmentId, ServerProviderSkill, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, Text } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import { updatePinnedSkills } from "./pinnedSkillsState.ts";
import { SkillIcon } from "./SkillIcon.tsx";

const CHIP_HEIGHT = 36;

export function PinnedSkillsBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly shown: ReadonlyArray<{
    readonly skill: ServerProviderSkill;
    readonly background: boolean;
  }>;
  readonly rescannedAt: string | undefined;
  readonly onRun: (skill: ServerProviderSkill, background: boolean) => void;
  readonly onPick: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <ScrollView
      showsHorizontalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      layout={{ flex: undefined, flexDirection: "row", height: CHIP_HEIGHT + 8 }}
    >
      <ScrollViewContent
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 2,
          paddingRight: 2,
        }}
      >
        {props.shown.map(({ skill, background }) => (
          <ContextMenu
            key={skill.name}
            items={[
              {
                id: "background",
                title: m(msg("Start in background")),
                systemImage: "square.stack.3d.up",
                on: background,
              },
              { id: "pick", title: m(msg("Pick skills")), systemImage: "plus" },
              { id: "unpin", title: m(msg("Unpin")), systemImage: "pin.slash" },
            ]}
            onSelect={(id) => {
              if (id === "background") {
                updatePinnedSkills((current) =>
                  setPinnedSkillBackground(current, skill.name, !background),
                );
              } else if (id === "pick") {
                props.onPick();
              } else if (id === "unpin") {
                updatePinnedSkills((current) => togglePinnedSkill(current, skill.name, false));
              }
            }}
          >
            <Pressable
              onPress={() => {
                impactHaptic();
                props.onRun(skill, background);
              }}
              layout={{ height: CHIP_HEIGHT + 8, justifyContent: "center" }}
            >
              <GlassSurface
                cornerRadius={CHIP_HEIGHT / 2}
                interactive
                layout={{
                  height: CHIP_HEIGHT,
                  maxWidth: 220,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 7,
                  paddingLeft: 11,
                  paddingRight: 14,
                }}
              >
                <SkillIcon
                  environmentId={props.environmentId}
                  threadId={props.threadId}
                  skill={skill}
                  rescannedAt={props.rescannedAt}
                  background={background}
                  size={18}
                />
                <Text
                  fontSize={14}
                  fontWeight="medium"
                  color={theme.foreground}
                  numberOfLines={1}
                  iosRenderer="label"
                  layout={{ flexShrink: 1 }}
                >
                  {skillLabel(skill)}
                </Text>
              </GlassSurface>
            </Pressable>
          </ContextMenu>
        ))}
      </ScrollViewContent>
    </ScrollView>
  );
}
