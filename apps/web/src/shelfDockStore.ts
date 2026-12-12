import { create } from "zustand";

export const useShelfDockStore = create<{
  host: HTMLElement | null;
  height: number;
}>(() => ({ host: null, height: 0 }));
