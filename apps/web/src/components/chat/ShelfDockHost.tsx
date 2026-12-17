import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useShelfDockStore } from "../../shelfDockStore";
import { observeResize } from "../../lib/observeResize";
import { useChatCanvas } from "./ChatCanvasContext";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";

function attachShelfDockHost(element: HTMLDivElement) {
  useShelfDockStore.setState({ host: element, height: element.offsetHeight });
  const stopObserving = observeResize(element, () => {
    useShelfDockStore.setState({ height: element.offsetHeight });
  });
  return () => {
    stopObserving();
    if (useShelfDockStore.getState().host === element) {
      useShelfDockStore.setState({ host: null, height: 0 });
    }
  };
}

export function useWorkspaceWidth() {
  return useLocalStorage("l4code:running-width", 0, Schema.Finite);
}

export function ShelfDockHost({ children }: { children?: React.ReactNode }) {
  const tall = useMediaQuery("(min-height: 1000px)");
  const gt = useGT();
  const [, resize] = useWorkspaceWidth();
  const canvas = useChatCanvas();
  const gutter = canvas?.preferredDetailsCard ?? null;
  if (canvas === null || gutter === null) return null;
  return (
    <div
      data-workspace-rail=""
      ref={attachShelfDockHost}
      data-shelf-dock-host
      className="absolute z-20 grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto_auto]"
      style={{
        right: gutter.right,
        bottom: THREAD_DETAILS_CARD_GAP,
        width: gutter.width,
        top: gutter.y,
      }}
    >
      {tall ? children : null}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={gt`Resize Running`}
        aria-valuenow={Math.round(gutter.width)}
        aria-valuemax={Math.ceil(canvas.container.width)}
        className="absolute -left-2 inset-y-0 w-2 cursor-col-resize touch-none rounded-full hover:bg-ring/25 focus-visible:bg-ring/30"
        onDoubleClick={() => resize(0)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          resize(gutter.width + (event.key === "ArrowLeft" ? 16 : -16));
        }}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const parent = event.currentTarget.parentElement;
          if (parent)
            resize(
              Math.max(
                220,
                Math.min(
                  parent.getBoundingClientRect().right - event.clientX,
                  window.innerWidth * 0.32,
                ),
              ),
            );
        }}
      />
    </div>
  );
}
