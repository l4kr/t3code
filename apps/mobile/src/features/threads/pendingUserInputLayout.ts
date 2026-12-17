const PENDING_USER_INPUT_MAX_HEIGHT = 560;
const PENDING_USER_INPUT_MIN_HEIGHT = 160;
const PENDING_USER_INPUT_VERTICAL_GAP = 12;

export const ESTIMATED_KEYBOARD_HEIGHT = 336;

/** Card transitions and feed insets must share timing to avoid drift. */
export const USER_INPUT_TOGGLE_DURATION_MS = 220;

export function derivePendingUserInputMaxHeight(input: {
  readonly windowHeight: number;
  readonly keyboardHeight: number;
  readonly navigationHeaderHeight: number;
  readonly composerOverlapHeight: number;
}): number {
  "worklet";
  const availableHeight =
    input.windowHeight -
    Math.max(0, input.keyboardHeight) -
    Math.max(0, input.navigationHeaderHeight) -
    Math.max(0, input.composerOverlapHeight) -
    PENDING_USER_INPUT_VERTICAL_GAP;

  return Math.min(
    PENDING_USER_INPUT_MAX_HEIGHT,
    Math.max(PENDING_USER_INPUT_MIN_HEIGHT, availableHeight),
  );
}

export function presentPendingQuestion(
  threadKey: string,
  requestId: string | null,
  toggle: {
    readonly threadKey: string;
    readonly requestId: string;
    readonly collapsed: boolean;
  } | null,
  android: boolean,
) {
  const toggled = toggle?.threadKey === threadKey && toggle.requestId === requestId;
  const motion = !toggled ? "fresh" : toggle.collapsed ? "collapsed" : "expanded";
  const expanded = requestId !== null && motion !== "collapsed";
  return { motion, expanded, inFlow: android && expanded } as const;
}
