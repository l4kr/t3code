import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { useRightPanelStore } from "~/rightPanelStore";

import {
  parseSurfaceWindowSearch,
  surfaceWindowSearch,
  type SurfaceWindowTarget,
} from "./surfaceWindow";

const MESSAGE = "t3code:open-surface";

export function relaySurfaceOpen(target: SurfaceWindowTarget): boolean {
  const opener: Window | null = window.opener;
  if (!opener || opener.closed) return false;
  opener.postMessage(
    { type: MESSAGE, surface: surfaceWindowSearch(target) },
    window.location.origin,
  );
  return true;
}

export function openRelayedSurface({ threadRef, source, background }: SurfaceWindowTarget): void {
  if (background) {
    usePreviewMiniPlayerStore.getState().open(threadRef, source);
    return;
  }
  const panels = useRightPanelStore.getState();
  if (source.kind === "browser") {
    panels.openBrowser(threadRef, source.tabId);
    return;
  }
  const { kind: _kind, ...device } = source;
  panels.openDevice(threadRef, device);
}

export function startSurfaceOpenRelay(): () => void {
  const onMessage = (event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin) return;
    const { data } = event;
    if (typeof data !== "object" || data === null) return;
    if (Reflect.get(data, "type") !== MESSAGE) return;
    const target = parseSurfaceWindowSearch(Reflect.get(data, "surface"));
    if (target) openRelayedSurface(target);
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
