import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../../previewMiniPlayerStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { startPreviewOverlayDock } from "./previewOverlayDock";

const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
const panel = () => selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, ref);

describe("preview overlay dock", () => {
  let stop: () => void;
  beforeEach(() => {
    usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
    stop = startPreviewOverlayDock();
  });
  afterEach(() => stop());

  it("puts a browser that would float into a panel tab without opening the overlay", () => {
    usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab-1"));

    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});
    expect(panel()).toMatchObject({ isOpen: false, activeSurfaceId: "browser:tab-1" });
    expect(panel().surfaces.map((surface) => surface.id)).toEqual(["browser:tab-1"]);
  });

  it("adds the tab behind the surface the user is looking at in an open overlay", () => {
    useRightPanelStore.getState().open(ref, "diff");
    usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab-1"));

    expect(panel()).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
    expect(panel().surfaces.map((surface) => surface.id)).toEqual(["diff", "browser:tab-1"]);
  });

  it("puts a device that would float into a panel tab without opening the overlay", () => {
    usePreviewMiniPlayerStore.getState().open(ref, {
      kind: "device",
      hostId: "local",
      deviceId: "pixel",
      platform: "android",
      name: "Pixel 8",
    });

    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});
    expect(panel().isOpen).toBe(false);
    expect(panel().surfaces.map((surface) => surface.id)).toEqual(["device:local:pixel"]);
  });
});
