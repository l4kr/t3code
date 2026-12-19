import type { NavigationAction, NavigationMenuItem } from "app-t3uikit";

export const COMPACT_BAR_MAX_WIDTH = 560;
export const COMPACT_MAX_TRAILING_TOOLS = 2;

export type HeaderAction = NavigationAction & {
  readonly keepInBar?: boolean;
};

export type MenuItem = {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly subtitle?: string;
  readonly section?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
};

export type HeaderMenu = {
  readonly id: string;
  readonly title: string;
  readonly icon: string;
  readonly subtitle?: string;
  readonly items: ReadonlyArray<MenuItem>;
};

export interface NavigationBarLayoutInput {
  readonly platform: string;
  readonly barWidth: number;
  readonly splitExpanded: boolean;
  readonly actions: ReadonlyArray<HeaderAction>;
  readonly menus: ReadonlyArray<HeaderMenu>;
  readonly menu?: { readonly title: string; readonly items: ReadonlyArray<MenuItem> };
  readonly menusFirst: boolean;
  readonly androidMenuButtons: boolean;
  readonly hasInspectorClose: boolean;
  readonly inspectorCloseTitle: string;
}

export interface NavigationBarLayoutResult {
  readonly collapsed: boolean;
  readonly actions: ReadonlyArray<NavigationAction>;
  readonly menuItems: ReadonlyArray<NavigationMenuItem>;
  readonly menuTitle: string | undefined;
  readonly trailingButtonCount: number;
  readonly menuHandlers: ReadonlyMap<string, () => void>;
}

function toNativeAction(action: HeaderAction): NavigationAction {
  return {
    id: action.id,
    title: action.title,
    systemImage: action.systemImage,
  };
}

function toNativeMenuItem(item: MenuItem, id = item.id): NavigationMenuItem {
  return {
    id,
    title: item.title,
    systemImage: item.icon,
    ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
    destructive: item.destructive === true,
    disabled: item.disabled === true,
    on: item.selected === true,
  };
}

function sectionDivider(index: number): NavigationMenuItem {
  return {
    id: `__section__:${index}`,
    title: "",
    systemImage: "",
    destructive: false,
    disabled: true,
    on: false,
  };
}

function appendSectionedMenuItems(
  target: NavigationMenuItem[],
  items: ReadonlyArray<MenuItem>,
  startSectionIndex: number,
): number {
  let sectionIndex = startSectionIndex;
  let lastSection: string | undefined;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const section = item.section ?? "";
    if (index > 0 && section !== lastSection) {
      target.push(sectionDivider(sectionIndex));
      sectionIndex += 1;
    }
    target.push(toNativeMenuItem(item));
    lastSection = section;
  }
  return sectionIndex;
}

function appendSubmenus(
  target: NavigationMenuItem[],
  menus: ReadonlyArray<HeaderMenu>,
  handlers: Map<string, () => void>,
): void {
  for (const entry of menus) {
    const submenuKey = `__submenu__:${entry.id}`;
    target.push({
      id: submenuKey,
      title: entry.title,
      systemImage: entry.icon,
      ...(entry.subtitle === undefined ? {} : { subtitle: entry.subtitle }),
      destructive: false,
      disabled: false,
      on: false,
    });
    for (const item of entry.items) {
      const encodedId = `${submenuKey}:${item.id}`;
      target.push(toNativeMenuItem(item, encodedId));
      handlers.set(encodedId, item.onPress);
    }
  }
}

export function resolveNavigationBarLayout(
  input: NavigationBarLayoutInput,
): NavigationBarLayoutResult {
  const visibleMenus = input.menus.filter((entry) => entry.items.length > 0);
  const baseMenuItems = input.menu?.items ?? [];
  const handlers = new Map<string, () => void>();
  for (const item of baseMenuItems) {
    handlers.set(item.id, item.onPress);
  }
  for (const entry of visibleMenus) {
    for (const item of entry.items) {
      handlers.set(item.id, item.onPress);
    }
  }

  const inspectorCloseAction: ReadonlyArray<NavigationAction> = input.hasInspectorClose
    ? [{ id: "inspector-close", title: input.inspectorCloseTitle, systemImage: "xmark" }]
    : [];

  const isCompact =
    input.barWidth > 0 ? input.barWidth < COMPACT_BAR_MAX_WIDTH : !input.splitExpanded;
  const expandedToolCount =
    input.actions.length +
    visibleMenus.length +
    (baseMenuItems.length > 0 ? 1 : 0) +
    (input.hasInspectorClose ? 1 : 0);
  const pinnedActions = input.actions.filter((action) => action.keepInBar === true);
  const collapsibleActions = input.actions.filter((action) => action.keepInBar !== true);
  const shouldCollapse =
    isCompact &&
    expandedToolCount > COMPACT_MAX_TRAILING_TOOLS &&
    (collapsibleActions.length > 0 || visibleMenus.length > 0);

  if (shouldCollapse) {
    const effectiveActions: NavigationAction[] = [
      ...pinnedActions.map(toNativeAction),
      ...inspectorCloseAction,
    ];
    const effectiveMenuItems: NavigationMenuItem[] = [];
    const collapsedActionItems: NavigationMenuItem[] = collapsibleActions.map((action) => ({
      id: action.id,
      title: action.title,
      systemImage: action.systemImage,
      destructive: false,
      disabled: false,
      on: false,
    }));

    if (input.menusFirst) {
      appendSubmenus(effectiveMenuItems, visibleMenus, handlers);
      effectiveMenuItems.push(...collapsedActionItems);
    } else {
      effectiveMenuItems.push(...collapsedActionItems);
      appendSubmenus(effectiveMenuItems, visibleMenus, handlers);
    }

    let sectionIndex = 0;
    if (effectiveMenuItems.length > 0 && baseMenuItems.length > 0) {
      effectiveMenuItems.push(sectionDivider(sectionIndex));
      sectionIndex += 1;
    }
    appendSectionedMenuItems(effectiveMenuItems, baseMenuItems, sectionIndex);

    return {
      collapsed: true,
      actions: effectiveActions,
      menuItems: effectiveMenuItems,
      menuTitle: undefined,
      trailingButtonCount: effectiveActions.length + 1,
      menuHandlers: handlers,
    };
  }

  const encodeInlineMenus =
    (input.platform === "ios" || input.androidMenuButtons) && visibleMenus.length > 0;
  const inlineMenuActions: NavigationAction[] = encodeInlineMenus
    ? visibleMenus.map((entry) => ({
        id: `__menu__:${entry.id}`,
        title: entry.title,
        systemImage: entry.icon,
      }))
    : [];
  const effectiveActions: NavigationAction[] = [
    ...(input.menusFirst ? inlineMenuActions : []),
    ...input.actions.map(toNativeAction),
    ...(input.menusFirst ? [] : inlineMenuActions),
    ...inspectorCloseAction,
  ];
  const effectiveMenuItems: NavigationMenuItem[] = [];
  let sectionIndex = appendSectionedMenuItems(effectiveMenuItems, baseMenuItems, 0);

  if (encodeInlineMenus) {
    for (const entry of visibleMenus) {
      for (const item of entry.items) {
        effectiveMenuItems.push(toNativeMenuItem(item, `__menu__:${entry.id}:${item.id}`));
      }
    }
  } else if (visibleMenus.length > 0) {
    if (effectiveMenuItems.length > 0) {
      effectiveMenuItems.push(sectionDivider(sectionIndex));
      sectionIndex += 1;
    }
    if (visibleMenus.length === 1 && baseMenuItems.length === 0) {
      for (const item of visibleMenus[0]!.items) {
        effectiveMenuItems.push(toNativeMenuItem(item));
      }
    } else {
      appendSubmenus(effectiveMenuItems, visibleMenus, handlers);
    }
  }

  const hasOverflowMenu = effectiveMenuItems.some(
    (item) => !item.id.startsWith("__menu__:") && !item.id.startsWith("__section__:"),
  );
  const effectiveMenuTitle =
    input.menu?.title ?? (encodeInlineMenus ? undefined : visibleMenus[0]?.title);

  return {
    collapsed: false,
    actions: effectiveActions,
    menuItems: effectiveMenuItems,
    menuTitle: effectiveMenuTitle,
    trailingButtonCount: effectiveActions.length + (hasOverflowMenu ? 1 : 0),
    menuHandlers: handlers,
  };
}
