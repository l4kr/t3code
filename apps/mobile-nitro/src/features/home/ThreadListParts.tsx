import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ProjectFolderDot,
} from "@t3tools/client-runtime/state/thread-list";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg, plural, part } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";

import { type MessageResolver, useMessages } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { projectEnvironment, projectGroupsAtom } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ProjectFavicon } from "../../ui/ProjectFavicon.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme, type Theme } from "../../ui/theme.ts";
import { copyText } from "../../ui/uikit.ts";

// apps/mobile's sidebar pane: an 8 pt list gutter plus 0.75 rem (10.5 pt) of row padding.
const SIDEBAR_EDGE_INSET = 18.5;

const FOLDER_DOT_COLOR: Record<ProjectFolderDot, (theme: Theme) => string> = {
  attention: (theme) => theme.warningForeground,
  failed: (theme) => theme.danger,
  unread: (theme) => theme.online,
  working: (theme) => theme.working,
};

function projectFolderMenu(
  scope: HomeProjectScope,
  canStartThread: boolean,
  m: MessageResolver,
): ReadonlyArray<MenuEntry> {
  return [
    ...(canStartThread
      ? [{ id: "new-thread", title: m(msg("New thread")), systemImage: "square.and.pencil" }]
      : []),
    { id: "copy-path", title: m(msg("Copy path")), systemImage: "doc.on.doc" },
    scope.pinned
      ? { id: "unpin", title: m(msg("Unpin project")), systemImage: "pin.slash" }
      : { id: "pin", title: m(msg("Pin project")), systemImage: "pin" },
    { id: "settings", title: m(msg("Project settings")), systemImage: "gearshape" },
  ];
}

function projectSettingsGroupKey(scope: HomeProjectScope) {
  const { environmentId, id } = scope.representative;
  const group = appAtomRegistry
    .get(projectGroupsAtom)
    .find((entry) =>
      entry.members.some(
        (member) => member.project.environmentId === environmentId && member.project.id === id,
      ),
    );
  return group?.key ?? scope.key;
}

function setProjectFolderPinned(scope: HomeProjectScope, pinned: boolean) {
  for (const project of scope.projects) {
    void runAtomCommand(appAtomRegistry, projectEnvironment.update, {
      environmentId: project.environmentId,
      input: { projectId: project.id, pinned },
    });
  }
}

export function ProjectFolderHeader(props: {
  readonly scope: HomeProjectScope;
  readonly collapsed: boolean;
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  readonly onToggle: () => void;
  readonly onNewThread?: (() => void) | undefined;
  readonly sidebarPane?: boolean;
}) {
  const theme = useTheme();
  const project = props.scope.representative;
  const sidebarPane = props.sidebarPane === true;
  const titleColor = sidebarPane ? theme.drawerForeground : theme.foreground;
  const mutedColor = sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  const m = useMessages();
  const select = (id: string) => {
    if (id === "new-thread") props.onNewThread?.();
    if (id === "copy-path") copyText(project.workspaceRoot);
    if (id === "pin" || id === "unpin") setProjectFolderPinned(props.scope, id === "pin");
    if (id === "settings") {
      openAppLink({
        kind: "settings",
        screen: { name: "Project", groupKey: projectSettingsGroupKey(props.scope) },
      });
    }
  };
  return (
    <ContextMenu
      items={() => projectFolderMenu(props.scope, props.onNewThread !== undefined, m)}
      onSelect={select}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        marginTop: 8,
        paddingLeft: sidebarPane ? SIDEBAR_EDGE_INSET : 20,
        paddingRight: sidebarPane ? 10 : 12,
      }}
    >
      <Pressable
        onPress={props.onToggle}
        layout={{
          flex: 1,
          minHeight: 40,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingRight: 8,
        }}
      >
        <ProjectFavicon
          environmentId={project.environmentId}
          projectTitle={project.title}
          workspaceRoot={project.workspaceRoot}
          faviconPath={project.faviconPath}
          projectIcon={project.projectIcon}
          size={20}
          fallbackProjects={groupIconFallbacks(props.scope.projects, project)}
        />
        <Text
          fontSize={16}
          fontWeight="medium"
          color={titleColor}
          numberOfLines={1}
          iosRenderer="label"
          layout={{ flex: 1 }}
        >
          {props.scope.title}
        </Text>
        {props.dot !== null ? (
          <View
            layout={{ width: 6, height: 6 }}
            style={{ background: FOLDER_DOT_COLOR[props.dot](theme), cornerRadius: 3 }}
          />
        ) : null}
        {props.collapsed && props.hiddenCount > 0 ? (
          <Text fontSize={12} color={mutedColor}>
            {String(props.hiddenCount)}
          </Text>
        ) : null}
      </Pressable>
      {props.onNewThread === undefined ? null : (
        <Pressable
          onPress={props.onNewThread}
          layout={{ width: 32, height: 40, alignItems: "center", justifyContent: "center" }}
        >
          <Icon name="plus" size={14} color={mutedColor} />
        </Pressable>
      )}
      <Pressable
        onPress={props.onToggle}
        layout={{ width: 28, height: 40, alignItems: "center", justifyContent: "center" }}
      >
        <Icon
          name={props.collapsed ? "chevron.right" : "chevron.down"}
          size={12}
          color={mutedColor}
        />
      </Pressable>
    </ContextMenu>
  );
}

export function ProjectFolderMoreRow(props: {
  readonly hiddenCount: number;
  readonly onPress: () => void;
  readonly sidebarPane?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const sidebarPane = props.sidebarPane === true;
  const color = sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  const count = props.hiddenCount;
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 36,
        paddingLeft: sidebarPane ? SIDEBAR_EDGE_INSET + 28 : 48,
        paddingRight: sidebarPane ? SIDEBAR_EDGE_INSET : 20,
      }}
    >
      <Icon name={count === 0 ? "chevron.up" : "chevron.down"} size={13} color={color} />
      <Text fontSize={14} color={color} layout={{ flex: 1 }}>
        {count > 0
          ? m(
              msg`${plural({ count }, { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` })}`,
            )
          : m(msg("Show less"))}
      </Text>
    </Pressable>
  );
}

/** apps/mobile's ThreadListV2ShowMoreRow under the Settled shelf: the next page of settled rows. */
export function ShowMoreRow(props: {
  readonly hiddenCount: number;
  readonly onPress: () => void;
  readonly sidebarPane?: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const color = props.sidebarPane === true ? theme.drawerForegroundMuted : theme.muted;
  const count = Math.min(props.hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 36,
        paddingLeft: props.sidebarPane === true ? SIDEBAR_EDGE_INSET : 20,
        paddingRight: props.sidebarPane === true ? SIDEBAR_EDGE_INSET : 20,
      }}
    >
      <Icon name="chevron.down" size={14} color={color} />
      <Text fontSize={14} color={color} layout={{ flex: 1 }}>
        {m(
          msg`${plural({ count }, { one: part`Show ${{ count }} more`, other: part`Show ${{ count }} more` })}`,
        )}
      </Text>
    </Pressable>
  );
}

/** apps/mobile's EmptyState card, under the filters when the list has nothing to show. */
export function ListEmptyCard(props: { readonly title: string; readonly detail: string | null }) {
  const theme = useTheme();
  return (
    <View layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 8 }}>
      <View
        layout={{ padding: 20 }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 22 }}
      >
        <Text fontSize={18} fontWeight="bold" color={theme.foreground}>
          {props.title}
        </Text>
        {props.detail === null ? null : (
          <Text
            fontSize={14}
            lineHeight={22}
            color={theme.muted}
            numberOfLines={0}
            layout={{ marginTop: 8 }}
          >
            {props.detail}
          </Text>
        )}
      </View>
    </View>
  );
}

/** apps/mobile's plain EmptyState, centered, for a workspace with no threads to list. */
export function HomeEmptyState(props: {
  readonly title: string;
  readonly detail: string;
  /** Shows a spinner below, while environments or the first snapshot load. */
  readonly loading?: boolean;
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly sidebarPane?: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeArea("top", "bottom", "left", "right");
  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left + 32,
        paddingRight: insets.right + 32,
      }}
      style={{ background: props.sidebarPane === true ? theme.drawer : theme.screen }}
    >
      <View layout={{ alignSelf: "stretch", maxWidth: 430, alignItems: "center", padding: 32 }}>
        <Text
          fontSize={21}
          lineHeight={28}
          fontWeight="bold"
          color={theme.foreground}
          textAlign="center"
          numberOfLines={0}
        >
          {props.title}
        </Text>
        <Text
          fontSize={16}
          lineHeight={23}
          color={theme.muted}
          textAlign="center"
          numberOfLines={0}
          layout={{ marginTop: 8 }}
        >
          {props.detail}
        </Text>
        {props.loading === true ? (
          <ActivityIndicator layout={{ marginTop: 16, width: 24, height: 24 }} />
        ) : null}
        {props.action === undefined ? null : (
          <Pressable
            onPress={props.action.onPress}
            layout={{
              marginTop: 20,
              height: 44,
              paddingLeft: 20,
              paddingRight: 20,
              justifyContent: "center",
            }}
            style={{ background: theme.primary, cornerRadius: 22 }}
          >
            <Text fontSize={16} fontWeight="semibold" color={theme.primaryForeground}>
              {props.action.label}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}
