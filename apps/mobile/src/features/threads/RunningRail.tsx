import { useAtomCommand } from "../../state/use-atom-command";
import { saveMobilePreferences } from "../../state/preferences";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { environmentProjects } from "../../state/projects";
import { useAtomValue } from "@effect/atom-react";
import { useMessages, msg } from "gt-react-native";
import { HeaderHeightContext } from "@react-navigation/elements";
import { use } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { environmentThreadShells } from "../../state/threads";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useThreadListNow } from "./use-thread-list-now";
import { reviewScopeAtom, runningDetails, workspaceQueues } from "./workspaceQueue";

export function RunningRail(props: { width: number }) {
  const m = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const select = useSelectWorkspaceDetail();
  const labels = useSavedEnvironmentLabels();
  const headerInset = use(HeaderHeightContext);
  const collapsed = props.width === 48;
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const scope = useAtomValue(reviewScopeAtom);
  const threads = useAtomValue(environmentThreadShells.liveNavigationThreadShellsAtom);
  const now = useThreadListNow(threads);
  const { running } = workspaceQueues({ ...scope, threads, now });
  const title = m(msg({ context: "thread list section" })`Running`) + " " + running.length;
  return (
    <View
      style={{
        width: props.width,
        paddingTop: Platform.OS === "ios" && headerInset ? headerInset : 56,
      }}
      className="border-l border-border bg-screen"
    >
      <View className="min-h-12 flex-row items-center pl-3 pr-1">
        {collapsed ? null : (
          <Text numberOfLines={1} className="flex-1 font-t3-bold text-sm text-foreground">
            {title}
          </Text>
        )}
        {(collapsed
          ? [
              {
                icon: "sidebar.right" as const,
                label: title,
                run: () => savePreferences({ runningCollapsed: false }),
              },
            ]
          : [
              {
                icon: "arrow.down.right.and.arrow.up.left" as const,
                label: m(msg`Decrease ${{ label: title }}`),
                run: () => savePreferences({ runningWidth: Math.max(216, props.width - 36) }),
              },
              {
                icon: "arrow.up.left.and.arrow.down.right" as const,
                label: m(msg`Increase ${{ label: title }}`),
                run: () => savePreferences({ runningWidth: Math.min(432, props.width + 36) }),
              },
              {
                icon: "sidebar.right" as const,
                label: title,
                run: () => savePreferences({ runningCollapsed: true }),
              },
            ]
        ).map((button) => (
          <Pressable
            key={button.icon}
            accessibilityRole="button"
            accessibilityLabel={button.label}
            onPress={() => void button.run()}
            className="h-11 w-9 items-center justify-center"
          >
            <SymbolView
              name={button.icon}
              size={16}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        ))}
      </View>
      {!collapsed ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 32 }}
        >
          {running.map((thread) => {
            const ref = { environmentId: thread.environmentId, threadId: thread.id };
            const project = projects.find(
              (item) => item.environmentId === thread.environmentId && item.id === thread.projectId,
            );
            const details = runningDetails(thread, labels.get(thread.environmentId), now, m);
            return (
              <Pressable
                key={JSON.stringify([thread.environmentId, thread.id])}
                accessibilityRole="button"
                onLongPress={() => Dialog.alert(thread.title, details.brief)}
                onPress={() => select({ name: "Thread", params: ref })}
                className="min-h-12 flex-row items-center gap-2 px-3 py-1 active:bg-card-alt"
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
                <View className="flex-1 gap-0.5">
                  <Text numberOfLines={1} className="font-t3-bold text-sm text-foreground">
                    {thread.title}
                  </Text>
                  <Text numberOfLines={1} className="font-sans text-xs text-foreground-muted">
                    {details.subtitle}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}
