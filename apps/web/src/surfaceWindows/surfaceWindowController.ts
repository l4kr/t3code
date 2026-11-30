import type { ScopedThreadRef } from "@t3tools/contracts";

import { surfaceWindowName, type SurfaceWindowTarget } from "./surfaceWindow";

const THREAD_SETTLE_MS = 120;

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
  readonly threadKeys: (threadRef: ScopedThreadRef) => ReadonlyArray<string>;
  readonly watchSource: (target: SurfaceWindowTarget, onEnded: () => void) => () => void;
}

interface Entry {
  readonly target: SurfaceWindowTarget;
  readonly withoutThread: boolean;
  readonly unwatch: () => void;
  handle: SurfaceWindowHandle | null;
  focus: boolean;
}

export function createSurfaceWindowController({
  openWindow,
  sync,
  threadKeys,
  watchSource,
}: SurfaceWindowControllerOptions) {
  const entries = new Map<string, Entry>();
  let activeThreadKey: string | null = null;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSynced: string | null = null;

  const onActiveThread = (threadRef: ScopedThreadRef) =>
    activeThreadKey !== null && threadKeys(threadRef).includes(activeThreadKey);
  const isShown = (entry: Entry) =>
    onActiveThread(entry.target.threadRef) || (entry.withoutThread && activeThreadKey === null);

  const drop = (name: string) => {
    const entry = entries.get(name);
    if (!entry) return;
    entries.delete(name);
    entry.unwatch();
    if (entry.handle && !entry.handle.closed) entry.handle.close();
  };

  const dropClosed = () => {
    for (const [name, entry] of entries) if (entry.handle?.closed) drop(name);
  };

  const publish = () => {
    if (!sync) return;
    const windows = [...entries].flatMap(([name, entry]) =>
      entry.handle ? [{ name, visible: isShown(entry) }] : [],
    );
    let focus: string | null = null;
    for (const [name, entry] of entries) {
      if (!entry.focus || !entry.handle || !isShown(entry)) continue;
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
      if (entry.handle || !isShown(entry)) continue;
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

  const add = (target: SurfaceWindowTarget, handle: SurfaceWindowHandle | null): string => {
    const name = surfaceWindowName(target);
    const { background: _background, ...lasting } = target;
    entries.set(name, {
      target: lasting,
      withoutThread: !target.background && activeThreadKey === null,
      unwatch: watchSource(target, () => remove(name)),
      handle,
      focus: !target.background,
    });
    return name;
  };

  publish();

  return {
    open(target: SurfaceWindowTarget): boolean {
      dropClosed();
      const name = surfaceWindowName(target);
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
      else if (!target.background) existing.focus = true;
      const entry = entries.get(name);
      if (entry && isShown(entry)) apply();
      return entries.has(name);
    },
    close: (target: SurfaceWindowTarget) => remove(surfaceWindowName(target)),
    setActiveThread(threadKey: string | null) {
      if (threadKey === activeThreadKey) return;
      activeThreadKey = threadKey;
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
