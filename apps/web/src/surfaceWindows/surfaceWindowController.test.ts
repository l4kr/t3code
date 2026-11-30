import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { surfaceWindowName, type SurfaceWindowTarget } from "./surfaceWindow";
import { createSurfaceWindowController, type SurfaceWindowState } from "./surfaceWindowController";

const ref = (threadId: string): ScopedThreadRef => ({
  environmentId: "env-1" as EnvironmentId,
  threadId: threadId as ThreadId,
});
const phone = (threadId: string, deviceId = "iphone", background = false): SurfaceWindowTarget => ({
  threadRef: ref(threadId),
  source: { kind: "device", hostId: "host", deviceId, platform: "ios", name: deviceId },
  ...(background ? { background: true as const } : {}),
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(options: { readonly desktop: boolean; readonly blocked?: boolean }) {
  const opened: { name: string; background: boolean; closed: boolean }[] = [];
  const states: SurfaceWindowState[] = [];
  const ended = new Map<string, () => void>();
  const controller = createSurfaceWindowController({
    openWindow: (target, name) => {
      if (options.blocked) return null;
      const entry = { name, background: target.background === true, closed: false };
      opened.push(entry);
      return {
        get closed() {
          return entry.closed;
        },
        close: () => {
          entry.closed = true;
        },
        focus: () => undefined,
      };
    },
    sync: options.desktop ? (state) => states.push(state) : null,
    ownerKey: (threadRef) => scopedThreadKey(ref(threadRef.threadId.replace("child-of-", ""))),
    isListed: (threadRef) => !threadRef.threadId.startsWith("child-of-"),
    watchSource: (target, onEnded) => {
      const name = surfaceWindowName(target);
      ended.set(name, onEnded);
      return () => ended.delete(name);
    },
  });
  const settle = () => vi.runAllTimers();
  const go = (threadId: string | null, place: string | null = null) =>
    controller.setActive(threadId === null ? null : ref(threadId), place);
  const visit = (threadId: string | null) => {
    go(threadId);
    settle();
  };
  const shown = () =>
    states
      .at(-1)
      ?.windows.filter((window) => window.visible)
      .map((window) => window.name) ?? [];
  const name = (target: SurfaceWindowTarget) => surfaceWindowName(target);
  return { controller, opened, states, ended, settle, go, visit, shown, name };
}

describe("surface windows on desktop", () => {
  it("shows a thread's windows only while that thread is open", () => {
    const { controller, opened, visit, shown, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    controller.open(phone("a", "ipad"));
    expect(shown()).toEqual([name(phone("a")), name(phone("a", "ipad"))]);

    visit("b");
    expect(shown()).toEqual([]);
    visit(null);
    expect(shown()).toEqual([]);

    visit("a");
    expect(shown()).toEqual([name(phone("a")), name(phone("a", "ipad"))]);
    expect(opened).toHaveLength(2);
  });

  it("holds a window opened for another thread until that thread is open", () => {
    const { controller, opened, visit, shown, name } = setup({ desktop: true });
    visit("a");
    expect(controller.open(phone("b", "iphone", true))).toBe(true);
    expect(opened).toEqual([]);

    visit("b");
    expect(opened.map((window) => window.name)).toEqual([name(phone("b"))]);
    expect(opened[0]?.background).toBe(true);
    expect(shown()).toEqual([name(phone("b"))]);
  });

  it("shows a side chat's or subagent's window with the thread it lives in", () => {
    const { controller, opened, visit, shown, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("child-of-a"));
    expect(opened).toHaveLength(1);
    visit("b");
    expect(shown()).toEqual([]);
    visit("a");
    controller.open(phone("a"));
    visit("child-of-a");
    expect(shown()).toEqual([name(phone("child-of-a")), name(phone("a"))]);
  });

  it("waits for its thread when opened where no thread is", () => {
    const { controller, opened, visit, shown, name } = setup({ desktop: true });
    visit(null);
    controller.open(phone("a"));
    expect(opened).toEqual([]);
    visit("a");
    expect(shown()).toEqual([name(phone("a"))]);
    visit(null);
    expect(shown()).toEqual([]);
  });

  it("opens at once for a workflow agent shown where no thread is, until its page is left", () => {
    const { controller, settle, go, shown, name } = setup({ desktop: true });
    go(null, "/workflows?run=1");
    settle();
    controller.open(phone("child-of-a"));
    expect(shown()).toEqual([name(phone("child-of-a"))]);
    go(null);
    expect(shown()).toEqual([]);
    go(null, "/workflows?run=1");
    settle();
    expect(shown()).toEqual([]);
    controller.open(phone("child-of-a"));
    expect(shown()).toEqual([name(phone("child-of-a"))]);
  });

  it("stays closed when a device the user closed finishes opening", () => {
    const { controller, opened, visit } = setup({ desktop: true });
    visit("a");
    const closes = [
      () => {
        opened.at(-1)!.closed = true;
      },
      () => controller.close(phone("a")),
    ];
    for (const close of closes) {
      controller.open(phone("a"));
      const before = opened.length;
      close();
      expect(controller.open(phone("a", "iphone", true))).toBe(true);
      expect(opened).toHaveLength(before);
    }
    controller.open(phone("a", "iphone", true));
    expect(opened).toHaveLength(3);
  });

  it("opens an agent's device again after the user closed a working window", () => {
    const { controller, opened, visit } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    controller.open(phone("a", "iphone", true));
    opened[0]!.closed = true;
    controller.open(phone("a", "iphone", true));
    expect(opened).toHaveLength(2);
  });

  it("opens an agent's device when the user's own open of it never finished", () => {
    const { controller, opened, visit } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    opened[0]!.closed = true;
    vi.advanceTimersByTime(180_000);
    controller.open(phone("a", "iphone", true));
    expect(opened).toHaveLength(2);
  });

  it("brings an open window forward again, and leaves focus alone for an agent's", () => {
    const { controller, opened, states, visit, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    expect(states.at(-1)?.focus).toBe(name(phone("a")));
    const before = states.length;
    controller.open(phone("a", "iphone", true));
    expect(states).toHaveLength(before);
    controller.open(phone("a"));
    expect(states).toHaveLength(before + 1);
    expect(states.at(-1)?.focus).toBe(name(phone("a")));
    expect(opened).toHaveLength(1);
  });

  it("focuses a window the user asked for once its thread opens, and only once", () => {
    const { controller, states, visit, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("b"));
    visit("b");
    expect(states.at(-1)?.focus).toBe(name(phone("b")));
    visit("a");
    visit("b");
    expect(states.at(-1)?.focus).toBeNull();
  });

  it("settles on the last thread when threads are clicked through quickly", () => {
    const { controller, opened, settle, go, visit, shown, name } = setup({ desktop: true });
    visit("a");
    for (const thread of ["a", "b", "c", "d"]) controller.open(phone(thread));
    for (const thread of ["b", "c", "a", "c", "b", "d"]) go(thread);
    expect(shown()).toEqual([]);
    settle();
    expect(shown()).toEqual([name(phone("d"))]);
    expect(opened.map((window) => window.name)).toEqual([name(phone("a")), name(phone("d"))]);
  });

  it("hides a thread's windows the moment it is left, however fast the clicking goes on", () => {
    const { controller, settle, go, visit, shown, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    for (const thread of ["b", "c", "b", "c"]) {
      go(thread);
      expect(shown()).toEqual([]);
      vi.advanceTimersByTime(60);
    }
    go("a");
    settle();
    expect(shown()).toEqual([name(phone("a"))]);
  });

  it("opens one window however often the same device is clicked", () => {
    const { controller, opened, visit } = setup({ desktop: true });
    visit("a");
    for (let click = 0; click < 20; click += 1) controller.open(phone("a"));
    expect(opened).toHaveLength(1);
  });

  it("opens at once for a thread that was clicked but has not settled", () => {
    const { controller, opened, shown, go, visit, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    go("b");
    controller.open(phone("b"));
    expect(opened).toHaveLength(2);
    expect(shown()).toEqual([name(phone("b"))]);
  });

  it("forgets a window the user closed, and opens it again when asked", () => {
    const { controller, opened, shown, visit } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    opened[0]!.closed = true;
    visit("b");
    visit("a");
    expect(opened).toHaveLength(1);
    expect(shown()).toEqual([]);
    controller.open(phone("a"));
    expect(opened).toHaveLength(2);
  });

  it("closes a window when its device or tab ends, open, hidden or not opened yet", () => {
    const { controller, opened, ended, shown, visit, name } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    controller.open(phone("b"));
    ended.get(name(phone("a")))?.();
    ended.get(name(phone("b")))?.();
    expect(opened[0]?.closed).toBe(true);
    visit("b");
    expect(opened).toHaveLength(1);
    expect(shown()).toEqual([]);
    expect(ended.size).toBe(0);
  });

  it("closes a window when its panel tab is closed", () => {
    const { controller, opened, visit } = setup({ desktop: true });
    visit("a");
    controller.open(phone("a"));
    controller.close(phone("a"));
    expect(opened[0]?.closed).toBe(true);
    controller.open(phone("a"));
    expect(opened).toHaveLength(2);
  });

  it("closes windows left over from before a reload", () => {
    const { states } = setup({ desktop: true });
    expect(states).toEqual([{ windows: [], focus: null }]);
  });
});

describe("surface windows in a browser", () => {
  it("leaves windows alone when the thread changes", () => {
    const { controller, opened, visit } = setup({ desktop: false });
    visit("a");
    expect(controller.open(phone("a"))).toBe(true);
    visit("b");
    expect(opened[0]?.closed).toBe(false);
  });

  it("falls back for a background thread's window and for one the browser blocks", () => {
    const background = setup({ desktop: false });
    background.visit("a");
    expect(background.controller.open(phone("b", "iphone", true))).toBe(false);
    expect(background.opened).toEqual([]);

    const blocked = setup({ desktop: false, blocked: true });
    blocked.visit("a");
    expect(blocked.controller.open(phone("a"))).toBe(false);
    expect(blocked.controller.open(phone("a", "iphone", true))).toBe(false);
  });
});
