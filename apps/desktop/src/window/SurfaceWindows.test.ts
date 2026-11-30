import { assert, describe, it } from "@effect/vitest";

import { cascadeBounds, makeSurfaceWindows, surfaceWindowRequest } from "./SurfaceWindows.ts";

describe("surfaceWindowRequest", () => {
  const app = "t3code://app/";

  it("accepts the app's own surface route, focused or not", () => {
    assert.deepStrictEqual(surfaceWindowRequest(`${app}#/surface?surface=%7B%7D`, app), {
      unfocused: false,
    });
    assert.deepStrictEqual(
      surfaceWindowRequest(`${app}#/surface?surface=%7B%22unfocused%22%3A%221%22%7D`, app),
      { unfocused: true },
    );
    assert.deepStrictEqual(
      surfaceWindowRequest(
        "http://localhost:5733/#/surface?surface=%7B%7D",
        "http://localhost:5733/",
      ),
      { unfocused: false },
    );
  });

  it.each([
    "https://example.com/#/surface",
    "t3code://app/#/env/thread",
    "t3code://app/#/surfaces",
    "t3code://evil/#/surface",
    "about:blank",
    "not a url",
  ])("refuses %s", (url) => {
    assert.isNull(surfaceWindowRequest(url, app));
  });
});

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

function fakeWindow() {
  const calls: string[] = [];
  let bounds = { x: 0, y: 0, width: 480, height: 600 };
  const state = { destroyed: false, minimized: false, fullScreen: false };
  return {
    calls,
    state,
    close: () => {
      calls.push("close");
      state.destroyed = true;
    },
    getBounds: () => bounds,
    hide: () => void calls.push("hide"),
    isDestroyed: () => state.destroyed,
    isFullScreen: () => state.fullScreen,
    isMinimized: () => state.minimized,
    minimize: () => void calls.push("minimize"),
    setFullScreen: (fullScreen: boolean) => {
      calls.push(fullScreen ? "fullscreen" : "leave fullscreen");
      state.fullScreen = fullScreen;
    },
    setBounds: (next: Partial<typeof bounds>) => {
      bounds = { ...bounds, ...next };
    },
    showInactive: () => void calls.push("show"),
  };
}

describe("makeSurfaceWindows", () => {
  const setup = (...names: string[]) => {
    const windows = makeSurfaceWindows<ReturnType<typeof fakeWindow>>();
    const opened = names.map((name) => {
      const window = fakeWindow();
      windows.add(name, window, workArea);
      return window;
    });
    return { windows, opened };
  };

  it("hides and shows each window once, however often the same state arrives", () => {
    const { windows, opened } = setup("a", "b");
    const onA = [
      { name: "a", visible: true },
      { name: "b", visible: false },
    ];
    const onB = [
      { name: "a", visible: false },
      { name: "b", visible: true },
    ];
    for (const state of [onA, onA, onB, onB, onA]) windows.apply({ windows: state, focus: null });
    assert.deepStrictEqual(opened[0]?.calls, ["hide", "show"]);
    assert.deepStrictEqual(opened[1]?.calls, ["hide", "show", "hide"]);
  });

  it("closes windows the app no longer knows, such as after a reload", () => {
    const { windows, opened } = setup("a", "b");
    windows.apply({ windows: [{ name: "a", visible: true }], focus: null });
    assert.deepStrictEqual(opened[0]?.calls, []);
    assert.deepStrictEqual(opened[1]?.calls, ["close"]);
  });

  it("returns a minimized window minimized", () => {
    const { windows, opened } = setup("a");
    opened[0]!.state.minimized = true;
    for (const visible of [false, true]) {
      windows.apply({ windows: [{ name: "a", visible }], focus: null });
    }
    assert.deepStrictEqual(opened[0]?.calls, ["hide", "minimize"]);
  });

  it("takes a full-screen window out of full screen before hiding it", () => {
    const { windows, opened } = setup("a");
    const state = (visible: boolean) => ({ windows: [{ name: "a", visible }], focus: null });
    opened[0]!.state.fullScreen = true;
    windows.apply(state(false));
    assert.deepStrictEqual(opened[0]?.calls, ["leave fullscreen"]);
    windows.leftFullScreen(opened[0]!);
    assert.deepStrictEqual(opened[0]?.calls, ["leave fullscreen", "hide"]);

    opened[0]!.calls.length = 0;
    windows.apply(state(true));
    opened[0]!.state.fullScreen = true;
    windows.apply(state(false));
    windows.apply(state(true));
    windows.leftFullScreen(opened[0]!);
    assert.deepStrictEqual(opened[0]?.calls, ["show", "leave fullscreen", "show"]);
  });

  it("names the window to focus unless it is gone", () => {
    const { windows, opened } = setup("a");
    const state = { windows: [{ name: "a", visible: true }], focus: "a" };
    assert.strictEqual(windows.apply(state), opened[0]);
    opened[0]!.state.destroyed = true;
    assert.isNull(windows.apply(state));
    assert.isNull(windows.apply({ windows: [], focus: "missing" }));
  });

  it("opens each window clear of the others and reopens one where it was left", () => {
    const { windows, opened } = setup("a", "b", "c");
    const corners = opened.map((window) => `${window.getBounds().x},${window.getBounds().y}`);
    assert.strictEqual(new Set(corners).size, 3);

    opened[0]!.setBounds({ x: 10, y: 20, width: 500, height: 700 });
    windows.remember("a", opened[0]!);
    windows.remove("a", opened[0]!);
    const reopened = fakeWindow();
    windows.add("a", reopened, workArea);
    assert.deepStrictEqual(reopened.getBounds(), { x: 10, y: 20, width: 500, height: 700 });
  });

  it("reopens clear of a window that took its place", () => {
    const { windows, opened } = setup("a");
    const left = opened[0]!.getBounds();
    windows.remember("a", opened[0]!);
    windows.remove("a", opened[0]!);
    const other = fakeWindow();
    windows.add("b", other, workArea);
    assert.deepStrictEqual(other.getBounds(), left);
    const reopened = fakeWindow();
    windows.add("a", reopened, workArea);
    assert.notDeepEqual(reopened.getBounds(), left);
  });

  it("never stacks windows exactly, however many are open", () => {
    const names = Array.from({ length: 40 }, (_, index) => `w${index}`);
    const { opened } = setup(...names);
    const corners = opened.map((window) => `${window.getBounds().x},${window.getBounds().y}`);
    assert.strictEqual(new Set(corners).size, names.length);
    for (const window of opened) {
      const { x, y, width, height } = window.getBounds();
      assert.isTrue(x >= 0 && y >= 0 && x + width <= 1920 && y + height <= 1040);
    }
  });

  it("reopens on a connected display when the one it was left on is gone", () => {
    const { windows, opened } = setup("a");
    opened[0]!.setBounds({ x: 4000, y: 20 });
    windows.remember("a", opened[0]!);
    windows.remove("a", opened[0]!);
    const reopened = fakeWindow();
    windows.add("a", reopened, workArea);
    assert.deepStrictEqual(reopened.getBounds(), { x: 720, y: 220, width: 480, height: 600 });
  });

  it("keeps a reopened window when the one it replaced closes late", () => {
    const { windows, opened } = setup("a");
    const reopened = fakeWindow();
    windows.add("a", reopened, workArea);
    windows.remove("a", opened[0]!);
    windows.apply({ windows: [], focus: null });
    assert.deepStrictEqual(reopened.calls, ["close"]);
  });
});

describe("cascadeBounds", () => {
  it.each([
    { x: 0, y: 0, width: 1280, height: 720 },
    { x: 0, y: 0, width: 1024, height: 768 },
  ])("finds a free position on a small $width×$height display before stacking", (small) => {
    const taken: Array<{ x: number; y: number }> = [];
    for (let index = 0; index < 20; index += 1) {
      taken.push(cascadeBounds({ x: 0, y: 0, width: 1200, height: 860 }, taken, small));
    }
    assert.strictEqual(new Set(taken.map(({ x, y }) => `${x},${y}`)).size, 20);
  });

  it("keeps a window inside the display it opens on", () => {
    assert.deepStrictEqual(
      cascadeBounds({ x: 0, y: 0, width: 480, height: 2000 }, [], {
        x: 1920,
        y: 30,
        width: 1280,
        height: 700,
      }),
      { x: 2320, y: 65, width: 480, height: 630 },
    );
  });
});
