import { create } from "zustand";

export const useShelfDockStore = create<{
  host: HTMLElement | null;
  height: number;
  button: HTMLElement | null;
  details: HTMLElement | null;
  reviewing: string | null;
}>(() => ({ host: null, height: 0, button: null, details: null, reviewing: null }));

export function attachShelfDockButtonHost(element: HTMLElement) {
  useShelfDockStore.setState({ button: element });
  return () => {
    if (useShelfDockStore.getState().button === element) {
      useShelfDockStore.setState({ button: null });
    }
  };
}

export function attachDetailsDock(element: HTMLElement | null) {
  if (!element) return;
  useShelfDockStore.setState({ details: element });
  return () => {
    if (useShelfDockStore.getState().details === element) {
      useShelfDockStore.setState({ details: null });
    }
  };
}

export function attachReviewRow(row: HTMLElement | null) {
  if (!row) return;
  const reviewing = row.dataset.threadItem ?? null;
  useShelfDockStore.setState({ reviewing });
  return () => {
    if (useShelfDockStore.getState().reviewing === reviewing)
      useShelfDockStore.setState({ reviewing: null });
  };
}
