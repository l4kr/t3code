const COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX = 620;
const COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX = 780;
const RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT = 3;

export function getRestingComposerImagePreviewCounts(imageCount: number): {
  visibleCount: number;
  overflowCount: number;
} {
  const visibleCount = Math.min(imageCount, RESTING_COMPOSER_IMAGE_THUMBNAIL_LIMIT);
  return {
    visibleCount,
    overflowCount: Math.max(0, imageCount - visibleCount),
  };
}

export function shouldUseCompactComposerFooter(
  width: number | null,
  options?: { hasWideActions?: boolean },
): boolean {
  const breakpoint = options?.hasWideActions
    ? COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX
    : COMPOSER_FOOTER_COMPACT_BREAKPOINT_PX;
  return width !== null && width < breakpoint;
}

export function shouldAnimateComposerRestingTransition(input: {
  hasCompletedInitialLayout: boolean;
  stateChanged: boolean;
  hasInterruptedAnimation: boolean;
}): boolean {
  return input.hasCompletedInitialLayout && (input.stateChanged || input.hasInterruptedAnimation);
}

export function shouldUseCompactComposerPrimaryActions(
  width: number | null,
  options?: { hasWideActions?: boolean },
): boolean {
  if (!options?.hasWideActions) {
    return false;
  }
  return width !== null && width < COMPOSER_FOOTER_WIDE_ACTIONS_COMPACT_BREAKPOINT_PX;
}

export interface RestingComposerControlsMeasurement {
  gap: number;
  naturalFixedWidth: number;
  minimumFixedWidth: number;
  blockWidths: readonly number[];
  overflowWidth: number;
  iconOnlyBlockWidths?: readonly number[];
}

function restingComposerControlsWidth(
  input: RestingComposerControlsMeasurement,
  hiddenCount: number,
  fixedWidth = input.naturalFixedWidth,
  iconOnlyCount = 0,
): number {
  const { blockWidths, gap } = input;
  const visibleCount = blockWidths.length - hiddenCount;
  return (
    fixedWidth +
    blockWidths
      .slice(0, visibleCount)
      .reduce(
        (sum, width, index) =>
          sum +
          (index >= blockWidths.length - iconOnlyCount
            ? (input.iconOnlyBlockWidths?.[index] ?? width)
            : width),
        0,
      ) +
    (hiddenCount > 0 ? input.overflowWidth : 0) +
    gap * (visibleCount + (hiddenCount > 0 ? 1 : 0))
  );
}

/** Reserve natural composer width to prevent strip labels from repeatedly expanding into space vacated by
 * hidden controls. */
export function resolveRestingComposerControlsNaturalWidth(
  input: RestingComposerControlsMeasurement,
): number {
  return restingComposerControlsWidth(input, 0);
}

const RESTING_CONTROLS_SLACK_PX = 1;

export function resolveRestingComposerControlsLayout(
  input: RestingComposerControlsMeasurement & {
    hostWidth: number;
    previous?: { hiddenCount: number; iconOnlyCount?: number; visible: boolean };
  },
): { hiddenCount: number; iconOnlyCount?: number; visible: boolean } {
  const { blockWidths, hostWidth, previous } = input;
  const iconSteps = input.iconOnlyBlockWidths ? blockWidths.length : 0;
  const previousStep = previous
    ? previous.hiddenCount > 0
      ? iconSteps + Math.min(previous.hiddenCount, blockWidths.length)
      : Math.min(previous.iconOnlyCount ?? 0, iconSteps)
    : 0;
  let step = 0;
  const widthAtStep = (candidate: number, fixedWidth = input.naturalFixedWidth) =>
    restingComposerControlsWidth(
      input,
      Math.max(0, candidate - iconSteps),
      fixedWidth,
      Math.min(candidate, iconSteps),
    );
  // Use 1px slack for natural-width jitter on promotion; demote immediately to avoid clipping or layout
  // flapping.
  while (
    step < iconSteps + blockWidths.length &&
    widthAtStep(step) > hostWidth - (step < previousStep ? RESTING_CONTROLS_SLACK_PX : 0)
  ) {
    step += 1;
  }
  const hiddenCount = Math.max(0, step - iconSteps);
  const iconOnlyCount = Math.min(step, iconSteps);
  const minimumWidth = widthAtStep(step, input.minimumFixedWidth);
  const visible =
    previous && !previous.visible
      ? minimumWidth <= hostWidth - RESTING_CONTROLS_SLACK_PX
      : minimumWidth <= hostWidth;
  return { hiddenCount, ...(input.iconOnlyBlockWidths ? { iconOnlyCount } : {}), visible };
}

const COMPOSER_EDITOR_MAX_HEIGHT_PROPERTY = "--composer-editor-max-height";
const DRAFT_HERO_SPACE_ABOVE_PROPERTY = "--draft-hero-space-above";
const DRAFT_HERO_SPACE_BELOW_PROPERTY = "--draft-hero-space-below";
const DRAFT_HERO_TOP_GAP_PX = 16;
const RESERVED_EDITOR_MAX_HEIGHT_PX = 208;
const SCROLL_TO_END_HEIGHT_PX = 44;

function setPixelProperty(element: HTMLElement, property: string, pixels: number) {
  const value = `${String(Math.max(0, Math.floor(pixels)))}px`;
  if (element.style.getPropertyValue(property) !== value) {
    element.style.setProperty(property, value);
  }
}

export function fitComposerEditorToPane(
  overlay: HTMLElement,
  stack: HTMLElement | null,
  isDraftHero: boolean,
): { reservableEditorHeight: number } {
  const pane = overlay.parentElement;
  const editor = overlay.querySelector<HTMLElement>('[data-testid="composer-editor"]');
  if (!pane || !stack || !editor || editor.offsetHeight === 0) return { reservableEditorHeight: 0 };
  const headline = stack.querySelector<HTMLElement>("[data-draft-hero-headline]");
  const notices = stack.querySelector<HTMLElement>("[data-draft-hero-notices]");
  const spaceAbove = isDraftHero && headline ? headline.offsetHeight + DRAFT_HERO_TOP_GAP_PX : 0;
  const spaceBelow =
    isDraftHero && notices
      ? notices.getBoundingClientRect().bottom - stack.getBoundingClientRect().bottom
      : 0;
  setPixelProperty(overlay, DRAFT_HERO_SPACE_ABOVE_PROPERTY, spaceAbove);
  setPixelProperty(overlay, DRAFT_HERO_SPACE_BELOW_PROPERTY, spaceBelow);
  const chrome = (isDraftHero ? stack : overlay).offsetHeight - editor.offsetHeight;
  setPixelProperty(
    overlay,
    COMPOSER_EDITOR_MAX_HEIGHT_PROPERTY,
    pane.clientHeight - chrome - spaceAbove - Math.max(0, spaceBelow),
  );
  return {
    reservableEditorHeight: Math.max(0, editor.offsetHeight - RESERVED_EDITOR_MAX_HEIGHT_PX),
  };
}

export function scrollToEndFits(paneHeight: number, clearance: number): boolean {
  return paneHeight - clearance >= SCROLL_TO_END_HEIGHT_PX;
}

export function resolveScrollToEndClearance(input: {
  overlayHeight: number;
  mainSurfaceTop: number;
  button: { left: number; right: number };
  attachments: ReadonlyArray<{ top: number; left: number; right: number }>;
}): number {
  let contentTop = input.mainSurfaceTop;
  let top = contentTop;
  for (const attachment of input.attachments) {
    contentTop = Math.min(contentTop, attachment.top);
    if (attachment.left < input.button.right && attachment.right > input.button.left) {
      top = Math.min(top, attachment.top);
    }
  }
  return Math.ceil(input.overlayHeight - (top - contentTop));
}
