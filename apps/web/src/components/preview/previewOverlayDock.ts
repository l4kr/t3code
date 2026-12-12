import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";

import { usePreviewMiniPlayerStore } from "../../previewMiniPlayerStore";
import { useRightPanelStore } from "../../rightPanelStore";

export function startPreviewOverlayDock(): () => void {
  const dock = () => {
    const { byThreadKey, close } = usePreviewMiniPlayerStore.getState();
    for (const [threadKey, entry] of Object.entries(byThreadKey)) {
      const ref = parseScopedThreadKey(threadKey);
      if (!ref) continue;
      const { source } = entry;
      if (source.kind === "browser") {
        useRightPanelStore.getState().parkBrowser(ref, source.tabId);
      } else {
        const { kind: _kind, ...target } = source;
        useRightPanelStore.getState().openDevice(ref, target, true);
      }
      close(ref);
    }
  };
  dock();
  return usePreviewMiniPlayerStore.subscribe(dock);
}
