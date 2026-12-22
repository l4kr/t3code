export const COMPOSER_LAUNCH_ANIMATION_ID = "t3-composer-launch-flight";
export const COMPOSER_LAUNCH_TRAIL_ANIMATION_ID = "t3-composer-launch-trail";
export const COMPOSER_LAUNCH_LAYER_ATTR = "data-composer-launch-layer";

const MAX_CONCURRENT_FLIGHTS = 8;
const LANDING_OBSERVER_TIMEOUT_MS = 4_000;
const RETARGET_MAX_PROGRESS = 0.65;
const RETARGET_MIN_DELTA_PX = 10;
const ROW_REVEAL_PROGRESS = 0.8;
const KEYFRAME_SAMPLES = 24;
const ESTIMATED_RUN_ROW_HEIGHT_PX = 48;
const ESTIMATED_CAPSULE_MIN_WIDTH_PX = 216;
const ESTIMATED_CAPSULE_MAX_WIDTH_PX = 312;
const ESTIMATED_CAPSULE_HEIGHT_PX = 48;

interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface ComposerLaunchSource {
  readonly ownerDocument: Document;
  readonly hostElement: HTMLElement | null;
  readonly rect: RectLike;
}

type ComposerLaunchTargetKind = "row" | "predicted-slot" | "header" | "dock-button";

interface ComposerLaunchTarget {
  readonly kind: ComposerLaunchTargetKind;
  readonly rect: RectLike;
  readonly element: HTMLElement;
  readonly badgeElement: HTMLElement | null;
  readonly scrollContainer: HTMLElement | null;
}

interface ComposerLaunchOptions {
  readonly source: ComposerLaunchSource | null;
  readonly threadKey: string;
  readonly title: string;
  readonly detail?: string | null | undefined;
  readonly tag?: string | null | undefined;
  readonly projectName?: string | null | undefined;
  readonly enabled: boolean;
  readonly delayMs?: number | undefined;
}

interface PendingLandingTracker {
  readonly cancel: () => void;
}

const activeTrackersByKey = new Map<string, PendingLandingTracker>();
const activeFlightCleanupsByDoc = new WeakMap<Document, Set<() => void>>();
const landedPulseParityByRow = new WeakMap<HTMLElement, boolean>();
const countPopParityByBadge = new WeakMap<HTMLElement, boolean>();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function toRectLike(rect: DOMRect | RectLike): RectLike {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function rectCenter(rect: RectLike): Point2D {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function isRectVisible(rect: RectLike): boolean {
  return rect.width > 0.5 && rect.height > 0.5;
}

function isElementVisible(element: HTMLElement | null): element is HTMLElement {
  if (!element || !element.isConnected) return false;
  if (element.getClientRects().length === 0) return false;
  const rect = element.getBoundingClientRect();
  return isRectVisible(rect);
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"');
}

function sanitizeSingleLine(value: string | null | undefined, maxLength: number): string {
  if (!value) return "";
  const compact = value.replace(/\s+/gu, " ").trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function easeLaunchProgress(t: number): number {
  const clamped = clamp(t, 0, 1);
  const inv = 1 - clamped;
  return 1 - inv * inv * inv * (1 + clamped * 0.15);
}

function evaluateQuadraticBezier(
  start: Point2D,
  control: Point2D,
  end: Point2D,
  t: number,
): Point2D {
  const u = 1 - t;
  return {
    x: u * u * start.x + 2 * u * t * control.x + t * t * end.x,
    y: u * u * start.y + 2 * u * t * control.y + t * t * end.y,
  };
}

export function computeLaunchControlPoint(
  start: Point2D,
  end: Point2D,
  viewportHeight: number,
): Point2D {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  const lift = clamp(distance * 0.12, 34, 96);
  const safeTop = Math.max(20, Math.min(start.y, end.y) - lift);
  const rawY = dy < -40 ? start.y + dy * 0.68 - lift * 0.55 : Math.min(start.y, end.y) - lift;
  const maxY = Math.max(24, viewportHeight - 24);
  return {
    x: start.x + dx * 0.34,
    y: clamp(Math.min(rawY, safeTop + lift * 0.65), 20, maxY),
  };
}

export function computeLaunchDurationMs(start: Point2D, end: Point2D): number {
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  return Math.round(clamp(340 + distance * 0.18, 370, 520));
}

function clampRectIntoContainer(rect: RectLike, container: RectLike | null): RectLike {
  if (!container || !isRectVisible(container)) return rect;
  const minTop = container.top + 4;
  const maxTop = Math.max(minTop, container.top + container.height - rect.height - 4);
  const minLeft = container.left + 4;
  const maxLeft = Math.max(minLeft, container.left + container.width - rect.width - 4);
  return {
    left: clamp(rect.left, minLeft, maxLeft),
    top: clamp(rect.top, minTop, maxTop),
    width: Math.min(rect.width, Math.max(24, container.width - 8)),
    height: rect.height,
  };
}

interface SampledLaunchKeyframes {
  readonly capsule: Keyframe[];
  readonly trail: Keyframe[];
}

export function sampleLaunchKeyframes(input: {
  readonly startCenter: Point2D;
  readonly endCenter: Point2D;
  readonly controlPoint: Point2D;
  readonly capsuleWidth: number;
  readonly capsuleHeight: number;
  readonly targetRect: RectLike;
  readonly targetKind: ComposerLaunchTargetKind;
  readonly initialProgress?: number | undefined;
}): SampledLaunchKeyframes {
  const {
    startCenter,
    endCenter,
    controlPoint,
    capsuleWidth,
    capsuleHeight,
    targetRect,
    targetKind,
    initialProgress = 0,
  } = input;
  const dx = endCenter.x - startCenter.x;
  const bankDirection = dx === 0 ? 0 : Math.sign(dx);
  const targetScaleX =
    targetKind === "dock-button"
      ? clamp(targetRect.width / capsuleWidth, 0.22, 0.42)
      : targetKind === "header"
        ? clamp(targetRect.width / capsuleWidth, 0.68, 0.96)
        : clamp(targetRect.width / capsuleWidth, 0.82, 1.06);
  const targetScaleY =
    targetKind === "dock-button"
      ? clamp(targetRect.height / capsuleHeight, 0.36, 0.56)
      : targetKind === "header"
        ? clamp(targetRect.height / capsuleHeight, 0.66, 0.86)
        : clamp(targetRect.height / capsuleHeight, 0.86, 1.08);
  const halfW = capsuleWidth / 2;
  const halfH = capsuleHeight / 2;
  const capsule: Keyframe[] = [];
  const trail: Keyframe[] = [];

  for (let step = 0; step <= KEYFRAME_SAMPLES; step += 1) {
    const rawT = step / KEYFRAME_SAMPLES;
    const globalT = initialProgress + (1 - initialProgress) * rawT;
    const curveT = easeLaunchProgress(rawT);
    const point = evaluateQuadraticBezier(startCenter, controlPoint, endCenter, curveT);
    const liftPop = Math.sin(Math.PI * Math.min(1, globalT * 2.2)) * 0.045;
    const scaleX = 1 + (targetScaleX - 1) * curveT + liftPop * (1 - curveT * 0.7);
    const scaleY = 1 + (targetScaleY - 1) * curveT + liftPop * (1 - curveT * 0.7);
    const tiltDeg = bankDirection * Math.sin(Math.PI * rawT) * 2.4 * (1 - curveT * 0.35);
    const fadeIn = initialProgress > 0 ? 1 : clamp(rawT / 0.09, 0, 1);
    const fadeOut = globalT >= 0.84 ? clamp(1 - (globalT - 0.84) / 0.16, 0, 1) : 1;
    const opacity = Math.min(fadeIn, fadeOut);
    const translateX = point.x - halfW;
    const translateY = point.y - halfH;

    capsule.push({
      offset: rawT,
      opacity: Number(opacity.toFixed(4)),
      transform: `translate3d(${translateX.toFixed(2)}px, ${translateY.toFixed(2)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)}) rotate(${tiltDeg.toFixed(2)}deg)`,
    });

    const trailCurveT = easeLaunchProgress(Math.max(0, rawT - 0.075));
    const trailPoint = evaluateQuadraticBezier(startCenter, controlPoint, endCenter, trailCurveT);
    const trailScaleX = scaleX * 0.96;
    const trailScaleY = scaleY * 0.92;
    const trailOpacity = Math.sin(Math.PI * rawT) * 0.26 * fadeOut;
    trail.push({
      offset: rawT,
      opacity: Number(Math.max(0, trailOpacity).toFixed(4)),
      transform: `translate3d(${(trailPoint.x - halfW).toFixed(2)}px, ${(trailPoint.y - halfH).toFixed(2)}px, 0) scale(${trailScaleX.toFixed(4)}, ${trailScaleY.toFixed(4)}) rotate(${(tiltDeg * 0.75).toFixed(2)}deg)`,
    });
  }

  return { capsule, trail };
}

function findRunningRow(doc: Document, threadKey: string): HTMLElement | null {
  const escaped = escapeAttributeValue(threadKey);
  const selectors = [
    `[data-workspace-rail] [data-workspace-run][data-thread-item="${escaped}"]`,
    `[data-workspace-rail] [data-thread-item="${escaped}"]`,
    `[data-testid="shelf-dock"] [data-running-section] [data-thread-item="${escaped}"]`,
    `[data-testid="shelf-dock"] [data-shelf-section="working"] [data-thread-item="${escaped}"]`,
    `[data-app-sidebar] [data-sidebar-section="working"][data-thread-item="${escaped}"]`,
  ];
  for (const selector of selectors) {
    const candidate = doc.querySelector<HTMLElement>(selector);
    if (isElementVisible(candidate)) return candidate;
  }
  return null;
}

function findRunningCountBadge(doc: Document, anchor: HTMLElement | null): HTMLElement | null {
  const scoped =
    anchor?.closest<HTMLElement>(
      '[data-running-section], [data-shelf-section="working"], [data-workspace-rail], [data-testid="shelf-dock"]',
    ) ?? null;
  const badge =
    scoped?.querySelector<HTMLElement>("[data-running-count]") ??
    doc.querySelector<HTMLElement>(
      '[data-running-section] [data-running-count], [data-shelf-dock-button] [data-running-count], [data-testid="sidebar-working-shelf-toggle"]',
    );
  return isElementVisible(badge) ? badge : null;
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  if (!element) return null;
  const candidate = element.closest<HTMLElement>(
    '[data-running-section], [data-slot="scroll-area-viewport"]',
  );
  return isElementVisible(candidate) ? candidate : null;
}

function predictRunningListSlotRect(
  list: HTMLElement,
  section: HTMLElement | null,
  projectName: string | null | undefined,
): RectLike {
  const listRect = list.getBoundingClientRect();
  const sectionRect = section && isElementVisible(section) ? section.getBoundingClientRect() : null;
  const width = Math.max(
    180,
    listRect.width > 1 ? listRect.width : (sectionRect?.width ?? 260) - 8,
  );
  const left = listRect.width > 1 ? listRect.left : (sectionRect?.left ?? listRect.left) + 4;
  let predictedTop = listRect.top;
  let predictedHeight = ESTIMATED_RUN_ROW_HEIGHT_PX;

  const trimmedProject = projectName?.trim();
  const headings = trimmedProject
    ? Array.from(list.querySelectorAll<HTMLElement>("[data-running-project-heading]"))
    : [];
  const matchingHeading = trimmedProject
    ? headings.find((heading) => heading.dataset.runningProjectHeading === trimmedProject)
    : undefined;

  if (matchingHeading) {
    let lastInGroup: HTMLElement = matchingHeading;
    let cursor = matchingHeading.nextElementSibling;
    while (cursor instanceof HTMLElement) {
      if (cursor.hasAttribute("data-running-project-heading")) break;
      if (cursor.hasAttribute("data-workspace-run")) lastInGroup = cursor;
      cursor = cursor.nextElementSibling;
    }
    const lastRect = lastInGroup.getBoundingClientRect();
    predictedTop = lastRect.bottom;
    if (lastInGroup.hasAttribute("data-workspace-run") && lastRect.height > 16) {
      predictedHeight = lastRect.height;
    }
  } else {
    const rows = Array.from(list.querySelectorAll<HTMLElement>("[data-workspace-run]"));
    const lastRow = rows.at(-1);
    if (lastRow && isElementVisible(lastRow)) {
      const lastRect = lastRow.getBoundingClientRect();
      predictedTop = lastRect.bottom;
      if (lastRect.height > 16) predictedHeight = lastRect.height;
    } else if (sectionRect) {
      const header = section?.querySelector<HTMLElement>(
        '[data-testid="sidebar-working-shelf-toggle"]',
      );
      predictedTop = header ? header.getBoundingClientRect().bottom + 2 : listRect.top;
    }
  }

  return clampRectIntoContainer(
    { left, top: predictedTop, width, height: predictedHeight },
    sectionRect,
  );
}

export function resolveLaunchTarget(
  doc: Document,
  threadKey: string,
  projectName?: string | null,
): ComposerLaunchTarget | null {
  const existingRow = findRunningRow(doc, threadKey);
  if (existingRow) {
    const scrollContainer = findScrollContainer(existingRow);
    const rowRect = clampRectIntoContainer(
      toRectLike(existingRow.getBoundingClientRect()),
      scrollContainer ? toRectLike(scrollContainer.getBoundingClientRect()) : null,
    );
    return {
      kind: "row",
      rect: rowRect,
      element: existingRow,
      badgeElement: findRunningCountBadge(doc, existingRow),
      scrollContainer,
    };
  }

  const runningList = doc.querySelector<HTMLElement>("[data-running-list]");
  const runningSection = doc.querySelector<HTMLElement>("[data-running-section]");
  if (runningList && runningSection && isElementVisible(runningSection)) {
    const predictedRect = predictRunningListSlotRect(runningList, runningSection, projectName);
    return {
      kind: "predicted-slot",
      rect: predictedRect,
      element: runningSection,
      badgeElement: findRunningCountBadge(doc, runningSection),
      scrollContainer: runningSection,
    };
  }

  const workingToggle = doc.querySelector<HTMLElement>(
    '[data-testid="sidebar-working-shelf-toggle"]',
  );
  if (isElementVisible(workingToggle)) {
    const expanded = workingToggle.getAttribute("aria-expanded") === "true";
    const shelfSection = workingToggle.closest<HTMLElement>('[data-shelf-section="working"]');
    const sidebarHost = workingToggle.closest<HTMLElement>("[data-app-sidebar]");
    const scrollContainer = findScrollContainer(workingToggle);

    if (expanded && (shelfSection || sidebarHost)) {
      const scope = shelfSection ?? sidebarHost!;
      const rows = Array.from(
        scope.querySelectorAll<HTMLElement>(
          shelfSection
            ? "[data-thread-item]"
            : '[data-sidebar-section="working"][data-thread-item]',
        ),
      ).filter(isElementVisible);
      const lastRow = rows.at(-1);
      const toggleRect = workingToggle.getBoundingClientRect();
      const rawRect: RectLike = lastRow
        ? {
            left: lastRow.getBoundingClientRect().left,
            top: lastRow.getBoundingClientRect().bottom,
            width: lastRow.getBoundingClientRect().width,
            height: Math.max(32, lastRow.getBoundingClientRect().height),
          }
        : {
            left: toggleRect.left,
            top: toggleRect.bottom + 2,
            width: toggleRect.width,
            height: ESTIMATED_RUN_ROW_HEIGHT_PX,
          };
      return {
        kind: "predicted-slot",
        rect: clampRectIntoContainer(
          rawRect,
          scrollContainer ? toRectLike(scrollContainer.getBoundingClientRect()) : null,
        ),
        element: workingToggle,
        badgeElement: findRunningCountBadge(doc, workingToggle),
        scrollContainer,
      };
    }

    return {
      kind: "header",
      rect: toRectLike(workingToggle.getBoundingClientRect()),
      element: workingToggle,
      badgeElement: findRunningCountBadge(doc, workingToggle),
      scrollContainer,
    };
  }

  const dockButton = doc.querySelector<HTMLElement>("[data-shelf-dock-button]");
  if (isElementVisible(dockButton)) {
    return {
      kind: "dock-button",
      rect: toRectLike(dockButton.getBoundingClientRect()),
      element: dockButton,
      badgeElement: dockButton,
      scrollContainer: null,
    };
  }

  return null;
}

export function captureComposerLaunchSource(
  anchorElement: HTMLElement | null,
): ComposerLaunchSource | null {
  if (!anchorElement || !anchorElement.isConnected) return null;
  const hostElement =
    anchorElement.querySelector<HTMLElement>('[data-slot="composer-host"]') ?? anchorElement;
  if (!isElementVisible(hostElement)) return null;
  return {
    ownerDocument: hostElement.ownerDocument,
    hostElement,
    rect: toRectLike(hostElement.getBoundingClientRect()),
  };
}

function getOrCreateOverlayLayer(doc: Document): HTMLElement {
  const existing = doc.body.querySelector<HTMLElement>(`:scope > [${COMPOSER_LAUNCH_LAYER_ATTR}]`);
  if (existing) return existing;
  const layer = doc.createElement("div");
  layer.setAttribute(COMPOSER_LAUNCH_LAYER_ATTR, "true");
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  layer.className = "composer-launch-layer";
  doc.body.append(layer);
  return layer;
}

function removeOverlayLayerIfEmpty(layer: HTMLElement) {
  if (layer.childElementCount === 0) {
    layer.remove();
  }
}

function buildCapsuleElement(
  doc: Document,
  input: {
    readonly title: string;
    readonly detail: string;
    readonly tag: string;
    readonly width: number;
    readonly height: number;
  },
): HTMLDivElement {
  const capsule = doc.createElement("div");
  capsule.className = "composer-launch-capsule";
  capsule.style.width = `${Math.round(input.width)}px`;
  capsule.style.height = `${Math.round(input.height)}px`;

  const orb = doc.createElement("span");
  orb.className = "composer-launch-capsule-orb";
  const dot = doc.createElement("span");
  dot.className = "composer-launch-capsule-dot";
  orb.append(dot);

  const body = doc.createElement("span");
  body.className = "composer-launch-capsule-body";

  const topRow = doc.createElement("span");
  topRow.className = "composer-launch-capsule-top";

  const titleEl = doc.createElement("span");
  titleEl.className = "composer-launch-capsule-title";
  titleEl.textContent = input.title;
  topRow.append(titleEl);

  if (input.tag) {
    const tagEl = doc.createElement("span");
    tagEl.className = "composer-launch-capsule-tag";
    tagEl.textContent = input.tag;
    topRow.append(tagEl);
  }
  body.append(topRow);

  if (input.detail) {
    const detailEl = doc.createElement("span");
    detailEl.className = "composer-launch-capsule-detail";
    detailEl.textContent = input.detail;
    body.append(detailEl);
  }

  capsule.append(orb, body);
  return capsule;
}

function buildTrailElement(doc: Document, width: number, height: number): HTMLDivElement {
  const trail = doc.createElement("div");
  trail.className = "composer-launch-trail";
  trail.style.width = `${Math.round(width)}px`;
  trail.style.height = `${Math.round(height)}px`;
  return trail;
}

function triggerComposerLaunchRipple(
  layer: HTMLElement,
  doc: Document,
  sourceRect: RectLike,
): () => void {
  const ripple = doc.createElement("div");
  ripple.className = "composer-launch-origin-sheen";
  const width = Math.min(sourceRect.width, 420);
  ripple.style.width = `${Math.round(width)}px`;
  ripple.style.left = `${Math.round(sourceRect.left + (sourceRect.width - width) / 2)}px`;
  ripple.style.top = `${Math.round(sourceRect.top)}px`;
  layer.append(ripple);

  if (typeof ripple.animate !== "function") {
    ripple.remove();
    return () => {};
  }
  const animation = ripple.animate(
    [
      { opacity: 0, transform: "translate3d(0, 2px, 0) scaleX(0.55)" },
      { opacity: 0.9, transform: "translate3d(0, -1px, 0) scaleX(0.95)", offset: 0.35 },
      { opacity: 0, transform: "translate3d(0, -6px, 0) scaleX(1.06)" },
    ],
    {
      duration: 280,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    },
  );
  const cleanup = () => {
    animation.cancel();
    ripple.remove();
    removeOverlayLayerIfEmpty(layer);
  };
  animation.addEventListener("finish", cleanup, { once: true });
  animation.addEventListener("cancel", cleanup, { once: true });
  return cleanup;
}

function triggerRowLandedHighlight(row: HTMLElement) {
  if (!row.isConnected) return;
  const win = row.ownerDocument.defaultView;
  const parity = !(landedPulseParityByRow.get(row) ?? false);
  landedPulseParityByRow.set(row, parity);
  row.dataset.composerLaunchLanded = parity ? "a" : "b";
  let fallbackTimer: number | null = null;
  const cleanup = () => {
    row.removeEventListener("animationend", onAnimationEnd);
    if (fallbackTimer !== null) {
      win?.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    delete row.dataset.composerLaunchLanded;
  };
  const onAnimationEnd = (event: AnimationEvent) => {
    if (
      event.animationName !== "composer-launch-landed-a" &&
      event.animationName !== "composer-launch-landed-b"
    ) {
      return;
    }
    cleanup();
  };
  row.addEventListener("animationend", onAnimationEnd);
  if (win) fallbackTimer = win.setTimeout(cleanup, 1200);
}

function triggerCountBadgePop(badge: HTMLElement | null) {
  if (!badge || !badge.isConnected) return;
  const win = badge.ownerDocument.defaultView;
  const parity = !(countPopParityByBadge.get(badge) ?? false);
  countPopParityByBadge.set(badge, parity);
  badge.dataset.composerLaunchCountPop = parity ? "a" : "b";
  let fallbackTimer: number | null = null;
  const cleanup = () => {
    badge.removeEventListener("animationend", onAnimationEnd);
    if (fallbackTimer !== null) {
      win?.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    delete badge.dataset.composerLaunchCountPop;
  };
  const onAnimationEnd = (event: AnimationEvent) => {
    if (
      event.animationName !== "composer-launch-count-pop-a" &&
      event.animationName !== "composer-launch-count-pop-b"
    ) {
      return;
    }
    cleanup();
  };
  badge.addEventListener("animationend", onAnimationEnd);
  if (win) fallbackTimer = win.setTimeout(cleanup, 400);
}

function scrollRowIntoViewIfUnobtrusive(row: HTMLElement, scrollContainer: HTMLElement | null) {
  if (!scrollContainer || !row.isConnected) return;
  if (scrollContainer.matches(":hover")) return;
  const rowRect = row.getBoundingClientRect();
  const containerRect = scrollContainer.getBoundingClientRect();
  if (rowRect.top < containerRect.top + 36 || rowRect.bottom > containerRect.bottom - 4) {
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function readAnimationProgress(animation: Animation | null): number {
  if (!animation) return 0;
  if (animation.playState === "finished") return 1;
  const timingProgress = animation.effect?.getComputedTiming().progress;
  return typeof timingProgress === "number" && Number.isFinite(timingProgress)
    ? clamp(timingProgress, 0, 1)
    : 0;
}

function prefersReducedMotion(doc: Document): boolean {
  return doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export function cancelComposerLaunch(threadKey: string) {
  const tracker = activeTrackersByKey.get(threadKey);
  if (!tracker) return;
  tracker.cancel();
  activeTrackersByKey.delete(threadKey);
}

export function launchComposerToRunningAnimation(options: ComposerLaunchOptions): boolean {
  const { source, threadKey, enabled } = options;
  if (!enabled || !source) return false;
  const doc = source.ownerDocument;
  const win = doc.defaultView;
  if (!win || !doc.body || prefersReducedMotion(doc)) return false;
  if (!isRectVisible(source.rect)) return false;

  const initialTarget = resolveLaunchTarget(doc, threadKey, options.projectName);
  if (!initialTarget) return false;

  cancelComposerLaunch(threadKey);

  let docCleanups = activeFlightCleanupsByDoc.get(doc);
  if (!docCleanups) {
    docCleanups = new Set();
    activeFlightCleanupsByDoc.set(doc, docCleanups);
  }
  while (docCleanups.size >= MAX_CONCURRENT_FLIGHTS) {
    const oldest = docCleanups.values().next().value;
    if (!oldest) break;
    oldest();
  }

  const startCenter: Point2D = {
    x: source.rect.left + source.rect.width / 2,
    y: source.rect.top + Math.min(source.rect.height * 0.42, 34),
  };
  const capsuleWidth = clamp(
    initialTarget.kind === "dock-button"
      ? 248
      : initialTarget.rect.width > 120
        ? initialTarget.rect.width
        : 268,
    ESTIMATED_CAPSULE_MIN_WIDTH_PX,
    ESTIMATED_CAPSULE_MAX_WIDTH_PX,
  );
  const capsuleHeight = clamp(
    initialTarget.kind === "row" || initialTarget.kind === "predicted-slot"
      ? initialTarget.rect.height
      : ESTIMATED_CAPSULE_HEIGHT_PX,
    40,
    56,
  );

  const sanitizedTitle = sanitizeSingleLine(options.title, 64);
  const sanitizedDetail =
    sanitizeSingleLine(options.detail, 88) !== sanitizedTitle
      ? sanitizeSingleLine(options.detail, 88)
      : "";
  const sanitizedTag = sanitizeSingleLine(options.tag, 28);

  const layer = getOrCreateOverlayLayer(doc);
  const capsule = buildCapsuleElement(doc, {
    title: sanitizedTitle,
    detail: sanitizedDetail,
    tag: sanitizedTag,
    width: capsuleWidth,
    height: capsuleHeight,
  });
  const trail = buildTrailElement(doc, capsuleWidth, capsuleHeight);
  layer.append(trail, capsule);

  const initialEndCenter = rectCenter(initialTarget.rect);
  const initialControl = computeLaunchControlPoint(startCenter, initialEndCenter, win.innerHeight);
  const totalDurationMs = computeLaunchDurationMs(startCenter, initialEndCenter);
  const delayMs = Math.max(0, options.delayMs ?? 0);

  let disposed = false;
  let flightFinished = false;
  let landedHighlighted = false;
  let currentStart = startCenter;
  let currentControl = initialControl;
  let currentEnd = initialEndCenter;
  let currentTarget = initialTarget;
  let veiledRow: HTMLElement | null = null;
  let capsuleAnimation: Animation | null = null;
  let trailAnimation: Animation | null = null;
  let rippleCleanup: (() => void) | null = null;
  let rippleTimer: number | null = null;
  let revealTimer: number | null = null;
  let observerTimeout: number | null = null;
  let observer: MutationObserver | null = null;

  const releaseVeiledRow = () => {
    if (!veiledRow) return;
    const row = veiledRow;
    veiledRow = null;
    delete row.dataset.composerLaunchIncoming;
    if (row.isConnected && typeof row.animate === "function") {
      row.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 140,
        easing: "ease-out",
      });
    }
  };

  const stopObserver = () => {
    observer?.disconnect();
    observer = null;
    if (observerTimeout !== null) {
      win.clearTimeout(observerTimeout);
      observerTimeout = null;
    }
  };

  const cleanupFlightNodes = () => {
    if (revealTimer !== null) {
      win.clearTimeout(revealTimer);
      revealTimer = null;
    }
    capsuleAnimation?.cancel();
    trailAnimation?.cancel();
    capsuleAnimation = null;
    trailAnimation = null;
    capsule.remove();
    trail.remove();
    releaseVeiledRow();
    removeOverlayLayerIfEmpty(layer);
    docCleanups?.delete(cleanupAll);
  };

  const cleanupAll = () => {
    if (disposed) return;
    disposed = true;
    stopObserver();
    if (rippleTimer !== null) {
      win.clearTimeout(rippleTimer);
      rippleTimer = null;
    }
    rippleCleanup?.();
    rippleCleanup = null;
    cleanupFlightNodes();
    if (activeTrackersByKey.get(threadKey) === tracker) {
      activeTrackersByKey.delete(threadKey);
    }
  };

  const tracker: PendingLandingTracker = {
    cancel: cleanupAll,
  };
  activeTrackersByKey.set(threadKey, tracker);
  docCleanups.add(cleanupAll);

  const completeTouchdown = (rowOverride?: HTMLElement | null) => {
    if (disposed) return;
    releaseVeiledRow();
    const landedRow = rowOverride ?? findRunningRow(doc, threadKey);
    const badge = findRunningCountBadge(doc, landedRow ?? currentTarget.element);
    if (landedRow) {
      scrollRowIntoViewIfUnobtrusive(landedRow, findScrollContainer(landedRow));
      if (!landedHighlighted) {
        landedHighlighted = true;
        triggerRowLandedHighlight(landedRow);
      }
      triggerCountBadgePop(badge);
      stopObserver();
      if (activeTrackersByKey.get(threadKey) === tracker) {
        activeTrackersByKey.delete(threadKey);
      }
      return;
    }
    triggerCountBadgePop(badge);
  };

  const startFlightAnimation = (
    fromPoint: Point2D,
    toTarget: ComposerLaunchTarget,
    durationMs: number,
    initialProgress: number,
    animDelayMs: number,
  ) => {
    const endPoint = rectCenter(toTarget.rect);
    const controlPoint =
      initialProgress === 0
        ? computeLaunchControlPoint(fromPoint, endPoint, win.innerHeight)
        : {
            x: fromPoint.x + (endPoint.x - fromPoint.x) * 0.45,
            y: Math.min(fromPoint.y, endPoint.y) - 18,
          };
    currentStart = fromPoint;
    currentControl = controlPoint;
    currentEnd = endPoint;
    currentTarget = toTarget;

    const sampled = sampleLaunchKeyframes({
      startCenter: fromPoint,
      endCenter: endPoint,
      controlPoint,
      capsuleWidth,
      capsuleHeight,
      targetRect: toTarget.rect,
      targetKind: toTarget.kind,
      initialProgress,
    });

    capsuleAnimation?.cancel();
    trailAnimation?.cancel();
    if (revealTimer !== null) {
      win.clearTimeout(revealTimer);
      revealTimer = null;
    }

    if (typeof capsule.animate !== "function") {
      flightFinished = true;
      cleanupFlightNodes();
      completeTouchdown();
      return;
    }

    const animOptions: KeyframeAnimationOptions = {
      duration: Math.max(90, Math.round(durationMs)),
      delay: animDelayMs,
      easing: "linear",
      fill: "both",
    };

    const nextCapsuleAnim = capsule.animate(sampled.capsule, animOptions);
    nextCapsuleAnim.id = COMPOSER_LAUNCH_ANIMATION_ID;
    const nextTrailAnim = trail.animate(sampled.trail, animOptions);
    nextTrailAnim.id = COMPOSER_LAUNCH_TRAIL_ANIMATION_ID;

    capsuleAnimation = nextCapsuleAnim;
    trailAnimation = nextTrailAnim;

    const revealFraction =
      initialProgress >= ROW_REVEAL_PROGRESS
        ? 0
        : (ROW_REVEAL_PROGRESS - initialProgress) / Math.max(0.01, 1 - initialProgress);
    const revealDelayMs = animDelayMs + Math.max(0, Math.round(durationMs * revealFraction));
    revealTimer = win.setTimeout(() => {
      revealTimer = null;
      releaseVeiledRow();
    }, revealDelayMs);

    nextCapsuleAnim.addEventListener(
      "finish",
      () => {
        if (disposed || capsuleAnimation !== nextCapsuleAnim) return;
        flightFinished = true;
        cleanupFlightNodes();
        completeTouchdown();
      },
      { once: true },
    );
  };

  if (delayMs === 0) {
    rippleCleanup = triggerComposerLaunchRipple(layer, doc, source.rect);
  } else {
    rippleTimer = win.setTimeout(() => {
      rippleTimer = null;
      if (!disposed) rippleCleanup = triggerComposerLaunchRipple(layer, doc, source.rect);
    }, delayMs);
  }

  startFlightAnimation(startCenter, initialTarget, totalDurationMs, 0, delayMs);

  const handleRowAppeared = (row: HTMLElement) => {
    if (disposed) return;
    const scrollContainer = findScrollContainer(row);
    scrollRowIntoViewIfUnobtrusive(row, scrollContainer);
    const liveRect = clampRectIntoContainer(
      toRectLike(row.getBoundingClientRect()),
      scrollContainer ? toRectLike(scrollContainer.getBoundingClientRect()) : null,
    );
    if (!isRectVisible(liveRect)) return;

    if (flightFinished) {
      completeTouchdown(row);
      return;
    }

    const animProgress = readAnimationProgress(capsuleAnimation);
    if (animProgress < ROW_REVEAL_PROGRESS && initialTarget.kind !== "row") {
      veiledRow = row;
      row.dataset.composerLaunchIncoming = "true";
    }

    const nextCenter = rectCenter(liveRect);
    const delta = Math.hypot(nextCenter.x - currentEnd.x, nextCenter.y - currentEnd.y);
    if (
      animProgress >= 0 &&
      animProgress < RETARGET_MAX_PROGRESS &&
      delta >= RETARGET_MIN_DELTA_PX
    ) {
      const curveT = easeLaunchProgress(animProgress);
      const livePoint = evaluateQuadraticBezier(currentStart, currentControl, currentEnd, curveT);
      const remainingMs = Math.max(120, totalDurationMs * (1 - animProgress));
      startFlightAnimation(
        livePoint,
        {
          kind: "row",
          rect: liveRect,
          element: row,
          badgeElement: findRunningCountBadge(doc, row),
          scrollContainer,
        },
        remainingMs,
        animProgress,
        0,
      );
    }
  };

  if (initialTarget.kind !== "row" && typeof MutationObserver !== "undefined") {
    const observeRoot =
      initialTarget.element?.closest<HTMLElement>(
        '[data-workspace-rail], [data-testid="shelf-dock"], [data-app-sidebar]',
      ) ?? doc.body;
    observer = new MutationObserver(() => {
      const row = findRunningRow(doc, threadKey);
      if (!row) return;
      if (flightFinished) {
        handleRowAppeared(row);
      } else if (veiledRow !== row) {
        handleRowAppeared(row);
      }
    });
    observer.observe(observeRoot, { childList: true, subtree: true });
    observerTimeout = win.setTimeout(() => {
      stopObserver();
      if (activeTrackersByKey.get(threadKey) === tracker) {
        activeTrackersByKey.delete(threadKey);
      }
    }, LANDING_OBSERVER_TIMEOUT_MS);
  }

  return true;
}
