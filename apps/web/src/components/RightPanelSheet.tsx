import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { type CSSProperties, type ReactNode } from "react";

import { useLocalStorage } from "../hooks/useLocalStorage";
import { useResizeDrag } from "../hooks/useResizeDrag";
import { cn } from "../lib/utils";
import { RightPanelResizeHandle } from "./preview/RightPanelResizeHandle";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";

const OVERLAY_MIN_WIDTH = 360;
const OVERLAY_WIDTH_PROPERTY = "--right-panel-overlay-width";
const StoredWidth = Schema.NullOr(Schema.Finite);

function contentWidth(element: HTMLElement) {
  const style = getComputedStyle(element);
  return (
    element.clientWidth -
    Number.parseFloat(style.paddingLeft) -
    Number.parseFloat(style.paddingRight)
  );
}

function useOverlayWidth(storageKey: string) {
  const [width, setWidth] = useLocalStorage(storageKey, null, StoredWidth);
  const drag = useResizeDrag<HTMLElement>((event) => {
    const popup = event.currentTarget.closest<HTMLElement>('[data-slot="sheet-popup"]');
    const viewport = popup?.parentElement;
    if (!popup || !viewport) return null;
    const max = Math.floor(contentWidth(viewport));
    return {
      width: popup.getBoundingClientRect().width,
      edge: "left",
      bounds: { min: Math.min(OVERLAY_MIN_WIDTH, max), max },
      resize(nextWidth) {
        popup.style.width = `${nextWidth}px`;
        return nextWidth;
      },
      finish(finalWidth, moved) {
        if (moved) setWidth(Math.round(finalWidth));
      },
      cleanup() {
        popup.style.removeProperty("width");
      },
    };
  });
  const { cancel: _cancel, refresh: _refresh, ...handlers } = drag;
  return { width, reset: () => setWidth(null), handlers };
}

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
  widthStorageKey: string;
}) {
  const gt = useGT();
  const { width, reset, handlers } = useOverlayWidth(props.widthStorageKey);
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        transitionDurationMs={props.animationDurationMs}
        side="right"
        variant="floating"
        showCloseButton={false}
        keepMounted
        className={cn(
          width === null
            ? "w-[min(100%,max(36rem,min(60vw,calc((100dvh-var(--workspace-topbar-height))*1.3))))]"
            : "w-[min(100%,var(--right-panel-overlay-width))]",
          "max-[761px]:w-[min(92vw,28rem)]",
          // A desktop webview paints above the whole sheet, so it stops short of the resize handle.
          "min-[761px]:[&_[data-browser-surface-slot]]:left-2 min-[761px]:[&_[data-browser-surface-slot]]:w-auto",
        )}
        style={
          width === null ? undefined : ({ [OVERLAY_WIDTH_PROPERTY]: `${width}px` } as CSSProperties)
        }
      >
        <SheetHeader className="sr-only">
          <SheetTitle>
            <T>Workspace panel</T>
          </SheetTitle>
        </SheetHeader>
        <RightPanelResizeHandle
          label={gt`Resize panel`}
          className="w-2 max-[761px]:hidden"
          handlers={handlers}
          onDoubleClick={reset}
        />
        {props.children}
      </SheetPopup>
    </Sheet>
  );
}
