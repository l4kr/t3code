import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { createRecentlyShown } from "./recentlyShown";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("keeps a hidden window streaming briefly, so flipping threads never reconnects it", () => {
  let visible = true;
  const listeners = new Set<() => void>();
  const shown = createRecentlyShown({
    visible: () => visible,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const onChange = vi.fn();
  const stop = shown.subscribe(onChange);
  const setVisible = (next: boolean) => {
    visible = next;
    for (const listener of listeners) listener();
  };

  for (const next of [false, true, false, true]) setVisible(next);
  vi.advanceTimersByTime(60_000);
  expect(onChange).not.toHaveBeenCalled();

  setVisible(false);
  vi.advanceTimersByTime(60_000);
  expect(shown.read()).toBe(false);
  setVisible(true);
  expect(shown.read()).toBe(true);
  stop();
  expect(listeners.size).toBe(0);
});
