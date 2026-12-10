import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { useRightPanelStore } from "~/rightPanelStore";

import { followOpenedSurfaces } from "./startSurfaceWindows";
import { openRelayedSurface } from "./surfaceOpenRelay";

const threadRef: ScopedThreadRef = {
  environmentId: "env-1" as EnvironmentId,
  threadId: "thread-1" as ThreadId,
};
const phone = { hostId: "host", deviceId: "iphone", platform: "ios", name: "iPhone" } as const;
const open = vi.fn(() => true);
const close = vi.fn();
let stop = () => {};

beforeEach(() => {
  open.mockClear();
  close.mockClear();
  useRightPanelStore.setState({ byThreadKey: {} });
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
  stop = followOpenedSurfaces({ open, close });
});
afterEach(() => stop());

const panel = () => useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];

describe("followOpenedSurfaces", () => {
  it("asks for the device's window on every click, and never leaves it in the panel", () => {
    for (let click = 0; click < 10; click += 1) {
      useRightPanelStore.getState().openDevice(threadRef, phone);
    }
    expect(open).toHaveBeenCalledTimes(10);
    expect(panel()).toMatchObject({ isOpen: false, activeSurfaceId: null });
  });

  it("closes the window with its panel tab or its thread", () => {
    const panels = useRightPanelStore.getState();
    panels.openDevice(threadRef, phone);
    panels.closeSurface(threadRef, "device:host:iphone");
    expect(close).toHaveBeenCalledWith({ threadRef, source: { kind: "device", ...phone } });

    close.mockClear();
    panels.openBrowser(threadRef, "tab-1");
    panels.removeThread(threadRef);
    expect(close).toHaveBeenCalledWith({ threadRef, source: { kind: "browser", tabId: "tab-1" } });
  });

  it("opens no window for a tab that only became listed, nor when the panel is then shown", () => {
    const panels = useRightPanelStore.getState();
    panels.reconcileBrowserSurfaces(threadRef, ["tab-1"]);
    panels.toggleVisibility(threadRef);
    expect(open).not.toHaveBeenCalled();
    expect(panel()).toMatchObject({ isOpen: true, activeSurfaceId: null });
    panels.openBrowser(threadRef, "tab-1");
    expect(open).toHaveBeenCalledOnce();
  });

  it("opens no window when a closed panel tab falls back to a browser tab", () => {
    const panels = useRightPanelStore.getState();
    panels.reconcileBrowserSurfaces(threadRef, ["tab-1"]);
    panels.open(threadRef, "diff");
    panels.closeSurface(threadRef, "diff");
    expect(open).not.toHaveBeenCalled();
    expect(panel()).toMatchObject({ isOpen: false, activeSurfaceId: null });
  });

  it("moves an agent's floating device into a background window", () => {
    usePreviewMiniPlayerStore.getState().open(threadRef, { kind: "device", ...phone });
    expect(open).toHaveBeenCalledWith({
      threadRef,
      source: { kind: "device", ...phone },
      background: true,
    });
    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});
  });

  it("opens no window for a device an agent put in the panel until the user picks it", () => {
    useRightPanelStore.getState().openDevice(threadRef, phone, true);
    expect(open).not.toHaveBeenCalled();
    useRightPanelStore.getState().openDevice(threadRef, phone);
    expect(open).toHaveBeenCalledWith({ threadRef, source: { kind: "device", ...phone } });
  });

  it("opens what another window asks for", () => {
    openRelayedSurface({ threadRef, source: { kind: "browser", tabId: "tab-2" } });
    openRelayedSurface({ threadRef, source: { kind: "device", ...phone }, background: true });
    expect(open.mock.calls).toEqual([
      [{ threadRef, source: { kind: "browser", tabId: "tab-2" } }],
      [{ threadRef, source: { kind: "device", ...phone }, background: true }],
    ]);
  });
});
