import { savePreferences } from "../../state/preferences.ts";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { environmentProjects } from "../../state/threads.ts";
import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { ScrollView, ScrollViewContent, View, Text } from "nitro-ui-renderer";
import {
  reviewScopeAtom,
  runningDetails,
  workspaceQueues,
} from "../../../../mobile/src/features/threads/workspaceQueue.ts";
import { useMessages } from "../../i18n/messages.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { useThreadListNow } from "../../state/threadList.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { showAlert } from "../../ui/uikit.ts";
import { settingsTargetsAtom } from "../settings/EnvironmentPicker.tsx";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

const NOOP_SELECT = () => {};

export function RunningRail(props: {
  width: number;
  open: (thread: EnvironmentThreadShell) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("right", "top", "bottom");
  const targets = useAtomValue(settingsTargetsAtom);
  const collapsed = props.width === 48;
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const scope = useAtomValue(reviewScopeAtom);
  const threads = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);
  const now = useThreadListNow(threads);
  const { running } = workspaceQueues({ ...scope, threads, now });
  const title = m(msg({ context: "thread list section" })`Running`) + " " + running.length;
  return (
    <View
      layout={{
        position: "absolute",
        top: insets.top + 48,
        right: insets.right,
        bottom: insets.bottom,
        width: props.width,
        paddingLeft: collapsed ? 6 : 12,
        paddingRight: collapsed ? 6 : 4,
      }}
      style={{ background: theme.screen }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", height: 48 }}>
        {collapsed ? null : (
          <Text
            numberOfLines={1}
            fontSize={15}
            fontWeight="bold"
            color={theme.foreground}
            layout={{ flex: 1 }}
          >
            {title}
          </Text>
        )}
        {(collapsed
          ? [
              {
                icon: "sidebar.right",
                label: title,
                run: () => savePreferences({ runningCollapsed: false }),
              },
            ]
          : [
              {
                icon: "arrow.down.right.and.arrow.up.left",
                label: m(msg`Decrease ${{ label: title }}`),
                run: () => savePreferences({ runningWidth: Math.max(216, props.width - 36) }),
              },
              {
                icon: "arrow.up.left.and.arrow.down.right",
                label: m(msg`Increase ${{ label: title }}`),
                run: () => savePreferences({ runningWidth: Math.min(432, props.width + 36) }),
              },
              {
                icon: "sidebar.right",
                label: title,
                run: () => savePreferences({ runningCollapsed: true }),
              },
            ]
        ).map((button) => (
          <View
            key={button.icon}
            layout={{ width: 36, height: 44, alignItems: "center", justifyContent: "center" }}
          >
            <Icon name={button.icon} size={16} color={theme.iconMuted} />
            <MenuOverlay
              items={[]}
              onSelect={NOOP_SELECT}
              accessibilityTitle={button.label}
              onPress={() => void button.run()}
            />
          </View>
        ))}
      </View>
      {!collapsed ? (
        <ScrollView contentInsetAdjustmentBehavior="never" layout={{ flex: 1 }}>
          <ScrollViewContent>
            {running.map((thread) => {
              const project = projects.find(
                (item) =>
                  item.environmentId === thread.environmentId && item.id === thread.projectId,
              );
              const details = runningDetails(
                thread,
                targets.find((t) => t.environmentId === thread.environmentId)?.label,
                now,
                m,
              );
              return (
                <Pressable
                  key={JSON.stringify([thread.environmentId, thread.id])}
                  onPress={() => props.open(thread)}
                  onLongPress={() => void showAlert(thread.title, details.brief)}
                  layout={{ height: 48, flexDirection: "row", alignItems: "center", gap: 10 }}
                >
                  {project ? (
                    <ProjectFavicon
                      environmentId={thread.environmentId}
                      projectTitle={project.title}
                      workspaceRoot={project.workspaceRoot}
                      faviconPath={project.faviconPath}
                      projectIcon={project.projectIcon}
                      size={20}
                    />
                  ) : null}
                  <View layout={{ flex: 1, gap: 3 }}>
                    <Text
                      numberOfLines={1}
                      fontSize={14}
                      fontWeight="medium"
                      color={theme.foreground}
                    >
                      {thread.title}
                    </Text>
                    <Text numberOfLines={1} fontSize={12} color={theme.muted}>
                      {details.subtitle}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollViewContent>
        </ScrollView>
      ) : null}
    </View>
  );
}
