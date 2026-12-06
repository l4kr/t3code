import { type ReactNode, useDeferredValue, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { observeResize } from "~/lib/observeResize";

type ComposerCommandMenuPosition = {
  atCaret: boolean;
  bottom: number | undefined;
  top: number | undefined;
  left: number;
  maxHeight: number;
  width: number;
};

function composerCommandMenuPositionsEqual(
  a: ComposerCommandMenuPosition,
  b: ComposerCommandMenuPosition,
): boolean {
  return (
    a.atCaret === b.atCaret &&
    a.bottom === b.bottom &&
    a.top === b.top &&
    a.left === b.left &&
    a.maxHeight === b.maxHeight &&
    a.width === b.width
  );
}

const MENU_ROOM_PX = 288;
const CARET_GAP_PX = 6;
const WINDOW_GAP_PX = 24;
const CARET_ROOM_GAIN_PX = 96;

function readCaretRect(form: HTMLElement | null): { top: number; bottom: number } | null {
  const selection = window.getSelection();
  if (!form || !selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!form.contains(range.endContainer)) return null;
  const caret = range.cloneRange();
  caret.collapse(false);
  const rect = caret.getClientRects()[0];
  const visible = form.querySelector('[data-testid="composer-editor"]')?.getBoundingClientRect();
  if (!rect || !visible || rect.top < visible.top || rect.bottom > visible.bottom) return null;
  return { top: rect.top, bottom: rect.bottom };
}

export function resolveCaretMenuPlacement(input: {
  roomAboveComposer: number;
  composerBottom: number;
  windowHeight: number;
  caret: { top: number; bottom: number } | null;
}): { bottom?: number; top?: number; maxHeight: number } | null {
  const { caret, roomAboveComposer } = input;
  if (!caret || roomAboveComposer >= MENU_ROOM_PX) return null;
  const above = caret.top - CARET_GAP_PX - WINDOW_GAP_PX;
  const below = input.composerBottom - caret.bottom - CARET_GAP_PX;
  if (Math.max(above, below) < roomAboveComposer + CARET_ROOM_GAIN_PX) return null;
  return above >= MENU_ROOM_PX || above >= below
    ? { bottom: input.windowHeight - caret.top + CARET_GAP_PX, maxHeight: above }
    : { top: caret.bottom + CARET_GAP_PX, maxHeight: below };
}

/** Mounts the layer one deferred render after `open` turns true, so the keystroke that opened it paints first. */
export function DeferredComposerCommandMenuLayer({
  open,
  ...props
}: Parameters<typeof ComposerCommandMenuLayer>[0] & { open: boolean }) {
  const mounted = useDeferredValue(open, false);
  return open && mounted ? <ComposerCommandMenuLayer {...props} /> : null;
}

export function ComposerCommandMenuLayer(props: {
  anchor: HTMLElement | null;
  children: (detached: boolean) => ReactNode;
  /** Keeps the 96px floor past the window top: the stash then loses its header, not its entries. */
  canOverflowTop?: boolean;
}) {
  const { anchor, canOverflowTop = false } = props;
  const [position, setPosition] = useState<ComposerCommandMenuPosition | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions the menu from the composer's DOM rect, tracking window resize, scroll and ancestor resizes
  useLayoutEffect(() => {
    if (!anchor) return;

    const updatePosition = () => {
      const form = anchor.closest<HTMLElement>('[data-chat-composer-form="true"]');
      const mainSurface = form?.querySelector<HTMLElement>(
        '[data-chat-composer-main-surface="true"]',
      );
      const rect = (mainSurface ?? form ?? anchor).getBoundingClientRect();
      const rootFontSizePx =
        Number.parseFloat(window.getComputedStyle(document.documentElement).fontSize) || 16;
      const drawerInsetRem = Number.parseFloat(
        window.getComputedStyle(form ?? anchor).getPropertyValue("--chat-composer-drawer-inset"),
      );
      const drawerInset = drawerInsetRem * rootFontSizePx;
      const width = rect.width - drawerInset * 2;
      if (width <= 0) {
        setPosition(null);
        return;
      }
      const composerOverlap = rootFontSizePx + 1;
      const spaceAbove = rect.top + composerOverlap;
      const bottom = window.innerHeight - spaceAbove;
      const tallComposerRoom = Math.min(MENU_ROOM_PX, rect.height - 200);
      const floorHeight = Math.max(96, spaceAbove - WINDOW_GAP_PX, tallComposerRoom);
      const maxHeight = canOverflowTop ? floorHeight : Math.min(floorHeight, window.innerHeight);
      const placement = canOverflowTop
        ? null
        : resolveCaretMenuPlacement({
            roomAboveComposer: spaceAbove - WINDOW_GAP_PX,
            composerBottom: rect.bottom,
            windowHeight: window.innerHeight,
            caret: readCaretRect(form),
          });
      const next = {
        atCaret: placement !== null,
        top: placement?.top,
        // With too little room above, the menu slides down over the composer instead of past the window top.
        bottom: placement
          ? placement.bottom
          : canOverflowTop && tallComposerRoom <= 96
            ? bottom
            : Math.min(bottom, window.innerHeight - maxHeight),
        left: rect.left + drawerInset,
        maxHeight: placement?.maxHeight ?? maxHeight,
        width,
      };
      setPosition((current) =>
        current && composerCommandMenuPositionsEqual(current, next) ? current : next,
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    document.addEventListener("selectionchange", updatePosition);

    const observed: Element[] = [anchor];
    for (let element = anchor.parentElement; element; element = element.parentElement) {
      observed.push(element);
    }
    const stopObserving = observeResize(observed, updatePosition);

    return () => {
      stopObserving();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      document.removeEventListener("selectionchange", updatePosition);
    };
  }, [anchor, canOverflowTop]);

  if (!anchor || !position) return null;

  return createPortal(
    <div
      className="pointer-events-auto fixed z-50 flex flex-col"
      data-composer-drawer-layer="true"
      style={{
        bottom: position.bottom,
        top: position.top,
        left: position.left,
        maxHeight: position.maxHeight,
        width: position.width,
      }}
    >
      {props.children(position.atCaret)}
    </div>,
    document.body,
  );
}
