import { create } from "zustand";

export const useShelfDockStore = create<{
  host: HTMLElement | null;
  height: number;
  button: HTMLElement | null;
}>(() => ({ host: null, height: 0, button: null }));

export function attachShelfDockButtonHost(element: HTMLElement) {
  useShelfDockStore.setState({ button: element });
  return () => {
    if (useShelfDockStore.getState().button === element) {
      useShelfDockStore.setState({ button: null });
    }
  };
}
