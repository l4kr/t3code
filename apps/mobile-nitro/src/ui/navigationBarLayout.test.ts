import { describe, expect, it, vi } from "vite-plus/test";

import {
  type HeaderAction,
  type HeaderMenu,
  type MenuItem,
  resolveNavigationBarLayout,
} from "./navigationBarLayout.ts";

function makeMenuItem(id: string, overrides?: Partial<MenuItem>): MenuItem {
  return {
    id,
    title: id,
    icon: "circle",
    onPress: vi.fn(),
    ...overrides,
  };
}

describe("resolveNavigationBarLayout", () => {
  it("collapses crowded thread tools into one overflow menu on compact phones", () => {
    const gitReview = makeMenuItem("git-review");
    const terminalNew = makeMenuItem("terminal-new");
    const shareGuest = makeMenuItem("thread-share-guest", { section: "thread" });
    const resources = makeMenuItem("resources", {
      title: "18% CPU · 1.4 GB",
      icon: "cpu",
      section: "resources",
    });
    const actions: HeaderAction[] = [
      { id: "browser", title: "View browser", systemImage: "globe" },
      { id: "files", title: "Files", systemImage: "folder" },
    ];
    const menus: HeaderMenu[] = [
      {
        id: "git",
        title: "Git",
        icon: "point.topleft.down.curvedto.point.bottomright.up",
        subtitle: "main · Clean",
        items: [gitReview],
      },
      {
        id: "terminal",
        title: "Terminal",
        icon: "terminal",
        items: [terminalNew],
      },
    ];

    const result = resolveNavigationBarLayout({
      platform: "ios",
      barWidth: 393,
      splitExpanded: false,
      actions,
      menus,
      menu: { title: "More actions", items: [shareGuest, resources] },
      menusFirst: false,
      androidMenuButtons: true,
      hasInspectorClose: false,
      inspectorCloseTitle: "Close",
    });

    expect(result.collapsed).toBe(true);
    expect(result.actions).toEqual([]);
    expect(result.trailingButtonCount).toBe(1);
    expect(result.menuTitle).toBeUndefined();
    expect(result.menuItems.map((item) => item.id)).toEqual([
      "browser",
      "files",
      "__submenu__:git",
      "__submenu__:git:git-review",
      "__submenu__:terminal",
      "__submenu__:terminal:terminal-new",
      "__section__:0",
      "thread-share-guest",
      "__section__:1",
      "resources",
    ]);
    expect(result.menuItems.find((item) => item.id === "__submenu__:git")?.subtitle).toBe(
      "main · Clean",
    );

    result.menuHandlers.get("__submenu__:git:git-review")?.();
    expect(gitReview.onPress).toHaveBeenCalledOnce();
    result.menuHandlers.get("__submenu__:terminal:terminal-new")?.();
    expect(terminalNew.onPress).toHaveBeenCalledOnce();
    result.menuHandlers.get("resources")?.();
    expect(resources.onPress).toHaveBeenCalledOnce();
  });

  it("keeps pinned alert actions directly in the bar while collapsing the rest", () => {
    const gitItem = makeMenuItem("git-review");
    const result = resolveNavigationBarLayout({
      platform: "ios",
      barWidth: 393,
      splitExpanded: false,
      actions: [
        {
          id: "host-pressure",
          title: "Low on memory",
          systemImage: "exclamationmark.triangle",
          keepInBar: true,
        },
        { id: "files", title: "Files", systemImage: "folder" },
      ],
      menus: [
        {
          id: "git",
          title: "Git",
          icon: "point.topleft.down.curvedto.point.bottomright.up",
          items: [gitItem],
        },
        {
          id: "terminal",
          title: "Terminal",
          icon: "terminal",
          items: [makeMenuItem("terminal-new")],
        },
      ],
      menusFirst: false,
      androidMenuButtons: true,
      hasInspectorClose: false,
      inspectorCloseTitle: "Close",
    });

    expect(result.collapsed).toBe(true);
    expect(result.actions).toEqual([
      {
        id: "host-pressure",
        title: "Low on memory",
        systemImage: "exclamationmark.triangle",
      },
    ]);
    expect(result.trailingButtonCount).toBe(2);
  });

  it("keeps compact bars with two or fewer tools uncollapsed", () => {
    const gitItem = makeMenuItem("git-branch");
    const result = resolveNavigationBarLayout({
      platform: "ios",
      barWidth: 393,
      splitExpanded: false,
      actions: [{ id: "files", title: "Open files", systemImage: "folder" }],
      menus: [
        {
          id: "git",
          title: "Git",
          icon: "point.topleft.down.curvedto.point.bottomright.up",
          items: [gitItem],
        },
      ],
      menusFirst: true,
      androidMenuButtons: true,
      hasInspectorClose: false,
      inspectorCloseTitle: "Close",
    });

    expect(result.collapsed).toBe(false);
    expect(result.actions.map((action) => action.id)).toEqual(["__menu__:git", "files"]);
    expect(result.trailingButtonCount).toBe(2);
  });

  it("keeps tools expanded on wide bars with sectioned overflow items", () => {
    const gitItem = makeMenuItem("git-review");
    const terminalItem = makeMenuItem("terminal-new");
    const shareItem = makeMenuItem("thread-share-guest", { section: "thread" });
    const resourceItem = makeMenuItem("resources", { section: "resources" });

    const result = resolveNavigationBarLayout({
      platform: "ios",
      barWidth: 780,
      splitExpanded: true,
      actions: [{ id: "files", title: "Files", systemImage: "folder" }],
      menus: [
        {
          id: "git",
          title: "Git",
          icon: "point.topleft.down.curvedto.point.bottomright.up",
          items: [gitItem],
        },
        {
          id: "terminal",
          title: "Terminal",
          icon: "terminal",
          items: [terminalItem],
        },
      ],
      menu: { title: "More actions", items: [shareItem, resourceItem] },
      menusFirst: false,
      androidMenuButtons: true,
      hasInspectorClose: false,
      inspectorCloseTitle: "Close",
    });

    expect(result.collapsed).toBe(false);
    expect(result.actions.map((action) => action.id)).toEqual([
      "files",
      "__menu__:git",
      "__menu__:terminal",
    ]);
    expect(result.trailingButtonCount).toBe(4);
    expect(result.menuItems.map((item) => item.id)).toEqual([
      "thread-share-guest",
      "__section__:0",
      "resources",
      "__menu__:git:git-review",
      "__menu__:terminal:terminal-new",
    ]);
  });
});
