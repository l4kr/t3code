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

export function ShelfDockHost() {
  const gutter = useChatCanvas()?.preferredDetailsCard ?? null;
  if (gutter === null) return null;
  return (
    <div
      ref={attachShelfDockHost}
      data-shelf-dock-host
      className="absolute z-20 flex max-h-[50%] flex-col"
      style={{ right: gutter.right, bottom: THREAD_DETAILS_CARD_GAP, width: gutter.width }}
    />
  );
}
