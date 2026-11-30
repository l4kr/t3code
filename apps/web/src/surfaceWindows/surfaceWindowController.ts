import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { surfaceWindowName, type SurfaceWindowTarget } from "./surfaceWindow";

const THREAD_SETTLE_MS = 120;
const DISMISSAL_MS = 120_000;

interface SurfaceWindowHandle {
  readonly closed: boolean;
  readonly close: () => void;
  readonly focus: () => void;
}

export interface SurfaceWindowState {
  readonly windows: ReadonlyArray<{ readonly name: string; readonly visible: boolean }>;
  readonly focus: string | null;
}

interface SurfaceWindowControllerOptions {
  readonly openWindow: (target: SurfaceWindowTarget, name: string) => SurfaceWindowHandle | null;
  readonly sync: ((state: SurfaceWindowState) => void) | null;
  readonly ownerKey: (threadRef: ScopedThreadRef) => string;
  readonly isListed: (threadRef: ScopedThreadRef) => boolean;
  readonly watchSource: (
    target: SurfaceWindowTarget,
    on: { readonly live: () => void; readonly ended: () => void },
  ) => () => void;
}

interface Entry {
  readonly target: SurfaceWindowTarget;
  unwatch: () => void;
  place: string | null;
  live: boolean;
  visible: boolean;
  handle: SurfaceWindowHandle | null;
  focus: boolean;
}

export function createSurfaceWindowController({
  openWindow,
  sync,
  ownerKey,
  isListed,
  watchSource,
}: SurfaceWindowControllerOptions) {
  const entries = new Map<string, Entry>();
  const dismissedAt = new Map<string, number>();
  let activeThread: ScopedThreadRef | null = null;
  let activePlace: string | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSynced: string | null = null;

  const onActiveThread = (threadRef: ScopedThreadRef) =>
    activeThread !== null && ownerKey(threadRef) === ownerKey(activeThread);
  const isShown = (entry: Entry) =>
    onActiveThread(entry.target.threadRef) ||
    (activeThread === null && entry.place !== null && entry.place === activePlace);
  const placeFor = (target: SurfaceWindowTarget) =>
    !target.background && activeThread === null && !isListed(target.threadRef) ? activePlace : null;

  const drop = (name: string) => {
    const entry = entries.get(name);
    if (!entry) return;
    entries.delete(name);
    entry.unwatch();
    if (entry.handle && !entry.handle.closed) entry.handle.close();
  };

  const dropClosed = () => {
    for (const [name, entry] of entries) {
      if (!entry.handle?.closed) continue;
      if (!entry.live) dismissedAt.set(name, Date.now());
      drop(name);
    }
  };
  const takeDismissal = (name: string) => {
    const at = dismissedAt.get(name);
    dismissedAt.delete(name);
    return at !== undefined && Date.now() - at < DISMISSAL_MS;
  };

  const publish = () => {
    if (!sync) return;
    const windows = [...entries].flatMap(([name, entry]) =>
      entry.handle ? [{ name, visible: entry.visible }] : [],
    );
    let focus: string | null = null;
    for (const [name, entry] of entries) {
      if (!entry.focus || !entry.handle || !entry.visible) continue;
      entry.focus = false;
      focus = name;
    }
    const serialized = JSON.stringify(windows);
    if (focus === null && serialized === lastSynced) return;
    lastSynced = serialized;
    sync({ windows, focus });
  };

  const apply = () => {
    clearTimeout(settleTimer);
    settleTimer = undefined;
    dropClosed();
    for (const [name, entry] of entries) {
      entry.visible = isShown(entry);
      if (entry.handle || !entry.visible) continue;
      entry.handle = openWindow(
        { ...entry.target, ...(entry.focus ? {} : { background: true as const }) },
        name,
      );
      if (!entry.handle) drop(name);
    }
    publish();
  };

  const remove = (name: string) => {
    if (!entries.has(name)) return;
    drop(name);
    publish();
  };

  const add = (target: SurfaceWindowTarget, handle: SurfaceWindowHandle | null) => {
    const name = surfaceWindowName(target);
    const { background: _background, ...lasting } = target;
    const entry: Entry = {
      target: lasting,
      place: placeFor(target),
      live: false,
      visible: false,
      unwatch: () => {},
      handle,
      focus: !target.background,
    };
    entries.set(name, entry);
    entry.unwatch = watchSource(target, {
      live: () => {
        dropClosed();
        entry.live = true;
      },
      ended: () => remove(name),
    });
  };

  publish();

  return {
    open(target: SurfaceWindowTarget): boolean {
      dropClosed();
      const name = surfaceWindowName(target);
      const dismissed = takeDismissal(name);
      if (target.background && dismissed) return true;
      const existing = entries.get(name);
      if (!sync) {
        if (existing) {
          if (!target.background) existing.handle?.focus();
          return true;
        }
        if (target.background && !onActiveThread(target.threadRef)) return false;
        const handle = openWindow(target, name);
        if (!handle) return false;
        add(target, handle);
        return true;
      }
      if (!existing) add(target, null);
      else if (!target.background) {
        existing.focus = true;
        existing.place = placeFor(target);
      }
      const entry = entries.get(name);
      if (entry && isShown(entry)) apply();
      return entries.has(name);
    },
    close: (target: SurfaceWindowTarget) => remove(surfaceWindowName(target)),
    setActive(threadRef: ScopedThreadRef | null, place: string) {
      if (
        (threadRef && scopedThreadKey(threadRef)) ===
          (activeThread && scopedThreadKey(activeThread)) &&
        place === activePlace
      )
        return;
      activeThread = threadRef;
      activePlace = place;
      for (const entry of entries.values()) {
        if (entry.place !== place) entry.place = null;
        if (!isShown(entry)) entry.visible = false;
      }
      publish();
      clearTimeout(settleTimer);
      settleTimer = setTimeout(apply, THREAD_SETTLE_MS);
    },
    dispose() {
      clearTimeout(settleTimer);
      for (const entry of entries.values()) entry.unwatch();
      entries.clear();
    },
  };
}
