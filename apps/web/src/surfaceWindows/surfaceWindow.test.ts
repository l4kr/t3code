import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { RightPanelSurface, ThreadRightPanelState } from "~/rightPanelStore";

import {
  closedWindowSources,
  parseSurfaceWindowSearch,
  redirectWindowedSurface,
  surfaceWindowName,
  surfaceWindowSearch,
  type SurfaceWindowTarget,
} from "./surfaceWindow";

const threadRef: ScopedThreadRef = {
  environmentId: "env-1" as EnvironmentId,
  threadId: "thread-1" as ThreadId,
};
const browser: RightPanelSurface = { id: "browser:tab-1", kind: "preview", resourceId: "tab-1" };
const newBrowser: RightPanelSurface = { id: "browser:new", kind: "preview", resourceId: null };
const terminal: RightPanelSurface = {
  id: "terminal:t",
  kind: "terminal",
  resourceId: "t",
  terminalIds: ["t"],
  activeTerminalId: "t",
};
const device: RightPanelSurface = {
  id: "device:host:iphone",
  kind: "device",
  target: { hostId: "host", deviceId: "iphone", platform: "ios", name: "iPhone 17" },
};
const deviceSetup: RightPanelSurface = { id: "device", kind: "device" };

const panel = (
  isOpen: boolean,
  activeSurfaceId: string | null,
  surfaces: RightPanelSurface[],
): ThreadRightPanelState => ({ isOpen, activeSurfaceId, surfaces });

describe("surface window route", () => {
  it.each<SurfaceWindowTarget>([
    { threadRef, source: { kind: "browser", tabId: "tab-1" } },
    {
      threadRef,
      source: {
        kind: "device",
        hostId: "host",
        deviceId: "iphone",
        platform: "ios",
        name: "iPhone 17",
      },
      background: true,
    },
  ])("round-trips $source.kind windows through the route search", (target) => {
    expect(parseSurfaceWindowSearch(surfaceWindowSearch(target))).toEqual(target);
  });

  it.each([
    {},
    { environmentId: "env-1", threadId: "thread-1", kind: "browser" },
    { environmentId: "env-1", threadId: "thread-1", kind: "device", hostId: "h", deviceId: "d" },
    {
      environmentId: "env-1",
      threadId: "thread-1",
      kind: "device",
      hostId: "h",
      deviceId: "d",
      platform: "web",
      name: "x",
    },
    { environmentId: "env-1", kind: "browser", tabId: "tab-1" },
  ])("rejects an incomplete or unknown search %o", (search) => {
    expect(parseSurfaceWindowSearch(search)).toBeNull();
  });

  it("names one window per thread and surface, so reopening focuses it", () => {
    const tab1 = surfaceWindowName({ threadRef, source: { kind: "browser", tabId: "tab-1" } });
    expect(tab1).toBe(
      surfaceWindowName({
        threadRef,
        source: { kind: "browser", tabId: "tab-1" },
        background: true,
      }),
    );
    expect(tab1).not.toBe(
      surfaceWindowName({ threadRef, source: { kind: "browser", tabId: "tab-2" } }),
    );
    expect(tab1).toMatch(/^t3-surface-[A-Za-z0-9_-]+$/);
  });
});

const userAction = { automatic: false, closed: false };
const closeAction = { automatic: false, closed: true };
const automatic = { automatic: true, closed: false };

describe("redirectWindowedSurface", () => {
  it("opens a browser tab in its window and leaves a closed panel closed", () => {
    expect(
      redirectWindowedSurface(
        panel(false, null, []),
        panel(true, browser.id, [browser]),
        userAction,
      ),
    ).toEqual({
      source: { kind: "browser", tabId: "tab-1" },
      state: panel(false, null, [browser]),
    });
  });

  it("keeps the panel on what it showed when a browser tab is picked from its tabs", () => {
    expect(
      redirectWindowedSurface(
        panel(true, terminal.id, [terminal, browser]),
        panel(true, browser.id, [terminal, browser]),
        userAction,
      ),
    ).toEqual({
      source: { kind: "browser", tabId: "tab-1" },
      state: panel(true, terminal.id, [terminal, browser]),
    });
  });

  it.each([userAction, automatic])(
    "closes the panel when the address picker it showed became the tab (%o)",
    (cause) => {
      expect(
        redirectWindowedSurface(
          panel(true, newBrowser.id, [newBrowser]),
          panel(true, browser.id, [browser]),
          cause,
        ),
      ).toEqual({
        source: { kind: "browser", tabId: "tab-1" },
        state: panel(false, null, [browser]),
      });
    },
  );

  it("opens a chosen device in its window", () => {
    expect(
      redirectWindowedSurface(
        panel(true, deviceSetup.id, [deviceSetup]),
        panel(true, device.id, [device]),
        userAction,
      ),
    ).toEqual({
      source: {
        kind: "device",
        hostId: "host",
        deviceId: "iphone",
        platform: "ios",
        name: "iPhone 17",
      },
      state: panel(false, null, [device]),
    });
  });

  it("opens the window again when an agent reveals a tab the panel already lists", () => {
    const surfaces = [browser];
    expect(
      redirectWindowedSurface(
        { isOpen: true, activeSurfaceId: null, surfaces },
        { isOpen: true, activeSurfaceId: browser.id, surfaces },
        automatic,
      )?.source,
    ).toEqual({ kind: "browser", tabId: "tab-1" });
  });

  it("opens no window when closing a panel tab falls back to a browser tab or device", () => {
    expect(
      redirectWindowedSurface(
        panel(true, terminal.id, [browser, terminal]),
        panel(true, browser.id, [browser]),
        closeAction,
      ),
    ).toEqual({ source: null, state: panel(false, null, [browser]) });
    expect(
      redirectWindowedSurface(
        panel(true, "terminal:u", [device, terminal, { ...terminal, id: "terminal:u" }]),
        panel(true, device.id, [device, terminal]),
        closeAction,
      ),
    ).toEqual({ source: null, state: panel(true, terminal.id, [device, terminal]) });
  });

  it.each([userAction, automatic])(
    "opens a device picked from the device list when the panel already lists it (%o)",
    (cause) => {
      expect(
        redirectWindowedSurface(
          panel(true, deviceSetup.id, [device, deviceSetup]),
          panel(true, device.id, [device]),
          cause,
        )?.source,
      ).toMatchObject({ kind: "device", deviceId: "iphone" });
    },
  );

  it("opens no window when a tab that just appeared fills an empty open panel", () => {
    expect(
      redirectWindowedSurface(panel(true, null, []), panel(true, browser.id, [browser]), automatic),
    ).toEqual({ source: null, state: panel(true, null, [browser]) });
  });

  it("keeps a closed panel off a windowed surface, so showing the panel opens no window", () => {
    expect(
      redirectWindowedSurface(
        panel(false, null, []),
        panel(false, browser.id, [browser]),
        automatic,
      ),
    ).toEqual({ source: null, state: panel(false, null, [browser]) });
  });

  it.each([
    ["the address picker", panel(true, newBrowser.id, [newBrowser])],
    ["device setup", panel(true, deviceSetup.id, [deviceSetup])],
    ["a terminal", panel(true, terminal.id, [terminal, browser])],
  ])("leaves %s in the panel", (_name, next) => {
    expect(redirectWindowedSurface(panel(false, null, []), next, userAction)).toBeNull();
  });

  it("does nothing while the windowed surface stays inactive or stays in a panel it fell back to", () => {
    expect(
      redirectWindowedSurface(
        panel(true, terminal.id, [terminal]),
        panel(true, terminal.id, [terminal, browser]),
        automatic,
      ),
    ).toBeNull();
    expect(
      redirectWindowedSurface(
        panel(true, browser.id, [browser]),
        panel(true, browser.id, [browser, terminal]),
        userAction,
      ),
    ).toBeNull();
  });
});

describe("closedWindowSources", () => {
  it("names the windowed surfaces a panel dropped", () => {
    expect(
      closedWindowSources(
        panel(true, terminal.id, [terminal, browser, device]),
        panel(true, terminal.id, [browser]),
      ),
    ).toEqual([
      {
        kind: "device",
        hostId: "host",
        deviceId: "iphone",
        platform: "ios",
        name: "iPhone 17",
      },
    ]);
    expect(closedWindowSources(panel(false, null, [browser]), undefined)).toEqual([
      { kind: "browser", tabId: "tab-1" },
    ]);
    expect(closedWindowSources(undefined, panel(false, null, [browser]))).toEqual([]);
  });
});
