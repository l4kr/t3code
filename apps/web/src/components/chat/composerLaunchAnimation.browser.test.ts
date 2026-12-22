import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import {
  cancelComposerLaunch,
  captureComposerLaunchSource,
  COMPOSER_LAUNCH_ANIMATION_ID,
  COMPOSER_LAUNCH_LAYER_ATTR,
  COMPOSER_LAUNCH_TRAIL_ANIMATION_ID,
  computeLaunchControlPoint,
  computeLaunchDurationMs,
  launchComposerToRunningAnimation,
  resolveLaunchTarget,
  sampleLaunchKeyframes,
} from "./composerLaunchAnimation";

function finishLaunchAnimations() {
  for (const animation of document.getAnimations()) {
    if (
      animation.id === COMPOSER_LAUNCH_ANIMATION_ID ||
      animation.id === COMPOSER_LAUNCH_TRAIL_ANIMATION_ID
    ) {
      animation.finish();
    }
  }
}

function trackLaunchCleanup(threadKeys: readonly string[]): Disposable {
  return {
    [Symbol.dispose]() {
      for (const threadKey of threadKeys) cancelComposerLaunch(threadKey);
      document.querySelector(`[${COMPOSER_LAUNCH_LAYER_ATTR}]`)?.remove();
    },
  };
}

describe("composer launch animation", () => {
  it("samples an upward Bézier flight curve with smooth fade-in and fade-out", () => {
    const start = { x: 420, y: 740 };
    const end = { x: 1120, y: 210 };
    const control = computeLaunchControlPoint(start, end, 900);
    const duration = computeLaunchDurationMs(start, end);
    const sampled = sampleLaunchKeyframes({
      startCenter: start,
      endCenter: end,
      controlPoint: control,
      capsuleWidth: 260,
      capsuleHeight: 48,
      targetRect: { left: 990, top: 186, width: 260, height: 48 },
      targetKind: "predicted-slot",
    });

    expect(duration).toBeGreaterThanOrEqual(370);
    expect(duration).toBeLessThanOrEqual(520);
    expect(control.x).toBeGreaterThan(start.x);
    expect(control.x).toBeLessThan(end.x);
    expect(control.y).toBeLessThan(start.y);
    expect(sampled.capsule.length).toBeGreaterThan(10);
    expect(sampled.capsule[0]?.opacity).toBe(0);
    expect(sampled.capsule[Math.floor(sampled.capsule.length / 2)]?.opacity).toBe(1);
    expect(sampled.capsule.at(-1)?.opacity).toBe(0);
    expect(sampled.trail.length).toBe(sampled.capsule.length);
  });

  it("flies from composer to Running list, unveils and highlights the landed row, and cleans up", async () => {
    using _cleanup = trackLaunchCleanup(["env:thread-1"]);
    await using screen = await render(null);
    const stage = document.createElement("div");
    stage.style.cssText = "position: relative; width: 1200px; height: 800px;";

    const composerAnchor = document.createElement("div");
    composerAnchor.style.cssText =
      "position: fixed; left: 260px; top: 640px; width: 520px; height: 96px;";
    const composerHost = document.createElement("div");
    composerHost.dataset.slot = "composer-host";
    composerHost.style.cssText = "width: 100%; height: 100%;";
    composerAnchor.append(composerHost);

    const rail = document.createElement("div");
    rail.dataset.workspaceRail = "";
    rail.style.cssText = "position: fixed; right: 16px; top: 60px; width: 280px; height: 420px;";

    const section = document.createElement("section");
    section.dataset.runningSection = "";
    section.style.cssText = "width: 100%; height: 100%; overflow-y: auto;";

    const toggle = document.createElement("button");
    toggle.dataset.testid = "sidebar-working-shelf-toggle";
    toggle.setAttribute("aria-expanded", "true");
    toggle.style.cssText = "display: flex; width: 100%; height: 36px;";
    const countBadge = document.createElement("span");
    countBadge.dataset.runningCount = "";
    countBadge.textContent = "1";
    toggle.append(countBadge);

    const list = document.createElement("ul");
    list.dataset.runningList = "";
    list.style.cssText = "margin: 0; padding: 0; list-style: none;";

    const existingRow = document.createElement("li");
    existingRow.dataset.workspaceRun = "";
    existingRow.dataset.threadItem = "env:existing";
    existingRow.style.cssText = "height: 48px;";
    list.append(existingRow);

    section.append(toggle, list);
    rail.append(section);
    stage.append(composerAnchor, rail);
    screen.container.append(stage);

    const source = captureComposerLaunchSource(composerAnchor);
    expect(source).not.toBeNull();

    const launched = launchComposerToRunningAnimation({
      source,
      threadKey: "env:thread-1",
      title: "Fix login redirect loop",
      detail: "Investigate auth callback",
      tag: "t3code",
      projectName: "t3code",
      enabled: true,
    });
    expect(launched).toBe(true);

    const layer = document.querySelector<HTMLElement>(`[${COMPOSER_LAUNCH_LAYER_ATTR}]`);
    expect(layer).not.toBeNull();
    expect(layer?.querySelector(".composer-launch-capsule-title")?.textContent).toBe(
      "Fix login redirect loop",
    );
    expect(layer?.querySelector(".composer-launch-capsule-tag")?.textContent).toBe("t3code");

    const landedRow = document.createElement("li");
    landedRow.dataset.workspaceRun = "";
    landedRow.dataset.threadItem = "env:thread-1";
    landedRow.style.cssText = "height: 48px;";
    list.append(landedRow);

    await vi.waitFor(() => {
      expect(landedRow.dataset.composerLaunchIncoming).toBe("true");
    });

    finishLaunchAnimations();

    await vi.waitFor(() => {
      expect(landedRow.dataset.composerLaunchIncoming).toBeUndefined();
      expect(landedRow.dataset.composerLaunchLanded).toBeDefined();
      expect(countBadge.dataset.composerLaunchCountPop).toBeDefined();
      expect(document.querySelector(".composer-launch-capsule")).toBeNull();
    });
  });

  it("predicts the slot under a matching project heading and falls back to collapsed header or dock button", async () => {
    using _cleanup = trackLaunchCleanup(["env:thread-2", "env:thread-grouped"]);
    await using screen = await render(null);
    const rail = document.createElement("div");
    rail.dataset.workspaceRail = "";
    rail.style.cssText = "position: fixed; right: 16px; top: 60px; width: 280px; height: 420px;";

    const section = document.createElement("section");
    section.dataset.runningSection = "";
    section.style.cssText = "width: 100%; height: 100%;";

    const list = document.createElement("ul");
    list.dataset.runningList = "";
    list.style.cssText = "margin: 0; padding: 0; list-style: none;";

    const headingAlpha = document.createElement("li");
    headingAlpha.dataset.runningProjectHeading = "Alpha";
    headingAlpha.style.cssText = "height: 28px;";
    const alphaRow = document.createElement("li");
    alphaRow.dataset.workspaceRun = "";
    alphaRow.dataset.threadItem = "env:a1";
    alphaRow.style.cssText = "height: 48px;";

    const headingBeta = document.createElement("li");
    headingBeta.dataset.runningProjectHeading = "Beta";
    headingBeta.style.cssText = "height: 28px;";
    const betaRow = document.createElement("li");
    betaRow.dataset.workspaceRun = "";
    betaRow.dataset.threadItem = "env:b1";
    betaRow.style.cssText = "height: 48px;";

    list.append(headingAlpha, alphaRow, headingBeta, betaRow);
    section.append(list);
    rail.append(section);
    screen.container.append(rail);

    const alphaTarget = resolveLaunchTarget(document, "env:thread-grouped", "Alpha");
    expect(alphaTarget?.kind).toBe("predicted-slot");
    expect(Math.round(alphaTarget!.rect.top)).toBe(
      Math.round(alphaRow.getBoundingClientRect().bottom),
    );

    rail.remove();
    const dockButton = document.createElement("button");
    dockButton.dataset.shelfDockButton = "";
    dockButton.style.cssText =
      "position: fixed; right: 12px; top: 10px; width: 44px; height: 28px;";
    screen.container.append(dockButton);

    const dockTarget = resolveLaunchTarget(document, "env:thread-2", "Alpha");
    expect(dockTarget?.kind).toBe("dock-button");
    expect(dockTarget?.element).toBe(dockButton);
  });
});
