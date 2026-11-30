import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";

const HIDDEN_GRACE_MS = 30_000;

export function createRecentlyShown(source: {
  readonly visible: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}) {
  let shown = true;
  return {
    read: () => shown,
    subscribe: (listener: () => void): (() => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const set = (next: boolean) => {
        if (next === shown) return;
        shown = next;
        listener();
      };
      const update = () => {
        clearTimeout(timer);
        timer = undefined;
        if (source.visible()) set(true);
        else timer = setTimeout(() => set(false), HIDDEN_GRACE_MS);
      };
      const stop = source.subscribe(update);
      update();
      return () => {
        clearTimeout(timer);
        stop();
      };
    },
  };
}

const recentlyShown = createRecentlyShown({
  visible: () => getDocumentActivity().visible,
  subscribe: subscribeDocumentActivity,
});

export const readRecentlyShown = recentlyShown.read;
export const subscribeRecentlyShown = recentlyShown.subscribe;
