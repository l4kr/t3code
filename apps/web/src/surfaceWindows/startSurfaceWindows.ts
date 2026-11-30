import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";

import { useComposerDraftStore } from "~/composerDraftStore";
import { previewMiniPlayerSourceKey, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { useRightPanelStore } from "~/rightPanelStore";
import type { AppRouter } from "~/router";
import { readThreadShell } from "~/state/entities";

import {
  SURFACE_WINDOW_PATH,
  closedWindowSources,
  redirectWindowedSurface,
  surfaceWindowSearch,
  type SurfaceWindowTarget,
} from "./surfaceWindow";
import { startAnnotationRelay } from "./annotationRelay";
import { createSurfaceWindowController } from "./surfaceWindowController";
import { isDeviceOpenPending } from "./pendingDeviceOpens";
import { relaySurfaceOpen, startSurfaceOpenRelay } from "./surfaceOpenRelay";
import { startSurfaceWindowRegistry, surfaceWindowRole } from "./surfaceWindowRegistry";
import { surfaceWindowOwnerKey } from "./surfaceWindowThread";
import { watchSurfaceSource } from "./surfaceWindowSource";

function openWindow(router: AppRouter, target: SurfaceWindowTarget, name: string): Window | null {
  const location = router.buildLocation({
    to: SURFACE_WINDOW_PATH,
    search: { surface: surfaceWindowSearch(target) },
  });
  const href = new URL(router.history.createHref(location.href), window.location.href).href;
  const size = target.source.kind === "browser" ? "width=1200,height=860" : "width=480,height=960";
  return window.open(href, name, `popup,${size}`);
}

export function followOpenedSurfaces(options: {
  readonly open: (target: SurfaceWindowTarget) => boolean;
  readonly close: (target: SurfaceWindowTarget) => void;
}): () => void {
  const panels = useRightPanelStore;
  let previousPanels = panels.getState();
  const stopPanels = panels.subscribe((state) => {
    const previous = previousPanels;
    previousPanels = state;
    const threadKeys = new Set([
      ...Object.keys(previous.byThreadKey),
      ...Object.keys(state.byThreadKey),
    ]);
    for (const threadKey of threadKeys) {
      const before = previous.byThreadKey[threadKey];
      const next = state.byThreadKey[threadKey];
      if (next === before) continue;
      const threadRef = parseScopedThreadKey(threadKey);
      if (!threadRef) continue;
      for (const source of closedWindowSources(before, next)) options.close({ threadRef, source });
      const automatic =
        previous.userActionRevisionByThreadKey[threadKey] ===
        state.userActionRevisionByThreadKey[threadKey];
      const redirect = next
        ? redirectWindowedSurface(before, next, {
            automatic,
            closed:
              previous.closeRevisionByThreadKey[threadKey] !==
              state.closeRevisionByThreadKey[threadKey],
          })
        : null;
      if (!redirect) continue;
      const { source } = redirect;
      const background =
        automatic && source?.kind === "device" ? { background: true as const } : {};
      if (source && !options.open({ threadRef, source, ...background })) continue;
      panels.setState((current) =>
        current.byThreadKey[threadKey] === next
          ? { byThreadKey: { ...current.byThreadKey, [threadKey]: redirect.state } }
          : current,
      );
    }
  });

  const miniPlayers = usePreviewMiniPlayerStore;
  let previousMiniPlayers = miniPlayers.getState().byThreadKey;
  const stopMiniPlayers = miniPlayers.subscribe((state) => {
    const previous = previousMiniPlayers;
    previousMiniPlayers = state.byThreadKey;
    for (const [threadKey, next] of Object.entries(state.byThreadKey)) {
      const before = previous[threadKey];
      if (
        before &&
        previewMiniPlayerSourceKey(before.source) === previewMiniPlayerSourceKey(next.source)
      )
        continue;
      const threadRef = parseScopedThreadKey(threadKey);
      if (!threadRef) continue;
      if (options.open({ threadRef, source: next.source, background: true })) {
        miniPlayers.getState().close(threadRef);
      }
    }
  });

  return () => {
    stopPanels();
    stopMiniPlayers();
  };
}

function startInSurfaceWindow(): () => void {
  const discarded = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  useRightPanelStore.persist.setOptions({ storage: discarded });
  useComposerDraftStore.persist.setOptions({ storage: discarded });
  return followOpenedSurfaces({ open: relaySurfaceOpen, close: () => {} });
}

export function startSurfaceWindows(
  router: AppRouter,
  openThread: {
    readonly read: () => {
      readonly threadRef: ScopedThreadRef | null;
      readonly place: string | null;
    };
    readonly subscribe: (listener: () => void) => () => void;
  },
): () => void {
  const stopRegistry = startSurfaceWindowRegistry();
  const stopRelay = startAnnotationRelay(surfaceWindowRole(), router);
  if (surfaceWindowRole().kind === "surface") {
    const stop = startInSurfaceWindow();
    return () => {
      stop();
      stopRelay();
      stopRegistry();
    };
  }

  const panels = useRightPanelStore;
  panels.setState({
    byThreadKey: Object.fromEntries(
      Object.entries(panels.getState().byThreadKey).map(([threadKey, state]) => [
        threadKey,
        redirectWindowedSurface(undefined, state, { automatic: true, closed: false })?.state ??
          state,
      ]),
    ),
  });

  const bridge = window.desktopBridge;
  const controller = createSurfaceWindowController({
    openWindow: (target, name) => openWindow(router, target, name),
    sync: bridge?.syncSurfaceWindows
      ? (state) => void bridge.syncSurfaceWindows?.(state).catch(() => undefined)
      : null,
    ownerKey: (threadRef) =>
      surfaceWindowOwnerKey(threadRef, (ref) => {
        const lineage = readThreadShell(ref)?.lineage;
        return lineage && !isListedThreadLineage(lineage) ? lineage.parentThreadId : null;
      }),
    isOpening: isDeviceOpenPending,
    isListed: (threadRef) => {
      const lineage = readThreadShell(threadRef)?.lineage;
      return !lineage || isListedThreadLineage(lineage);
    },
    watchSource: watchSurfaceSource,
  });
  const followThread = () => {
    const { threadRef, place } = openThread.read();
    controller.setActive(threadRef, place);
  };
  followThread();
  const stopThread = openThread.subscribe(followThread);
  const stopSurfaces = followOpenedSurfaces(controller);
  const stopOpenRelay = startSurfaceOpenRelay();

  return () => {
    stopThread();
    stopSurfaces();
    stopOpenRelay();
    controller.dispose();
    stopRelay();
    stopRegistry();
  };
}
