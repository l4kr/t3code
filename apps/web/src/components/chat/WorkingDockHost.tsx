import { useWorkingDockStore } from "../../workingDockStore";
import { observeResize } from "../../lib/observeResize";
import { useChatCanvas } from "./ChatCanvasContext";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";

function attachDockHost(element: HTMLDivElement) {
  useWorkingDockStore.setState({ host: element, height: element.offsetHeight });
  const stopObserving = observeResize(element, () => {
    useWorkingDockStore.setState({ height: element.offsetHeight });
  });
  return () => {
    stopObserving();
    if (useWorkingDockStore.getState().host === element) {
      useWorkingDockStore.setState({ host: null, height: 0 });
    }
  };
}

export function WorkingDockHost() {
  const gutter = useChatCanvas()?.preferredDetailsCard ?? null;
  if (gutter === null) return null;
  return (
    <div
      ref={attachDockHost}
      data-working-dock-host
      className="absolute z-20 flex max-h-[50%] flex-col"
      style={{ right: gutter.right, bottom: THREAD_DETAILS_CARD_GAP, width: gutter.width }}
    />
  );
}
