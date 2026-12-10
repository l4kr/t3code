import { create } from "zustand";

export const useWorkingDockStore = create<{
  host: HTMLElement | null;
  height: number;
}>(() => ({ host: null, height: 0 }));
