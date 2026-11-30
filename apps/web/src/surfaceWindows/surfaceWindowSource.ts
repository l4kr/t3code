import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AsyncResult } from "effect/reactivity";

import { previewStateAtom } from "~/previewStateStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { deviceEnvironment } from "~/state/device";

import type { SurfaceWindowTarget } from "./surfaceWindow";

export function createSourceLiveness(onEnded: () => void): (live: boolean) => void {
  let wasLive = false;
  let ended = false;
  return (live) => {
    if (ended) return;
    if (live) wasLive = true;
    else if (wasLive) {
      ended = true;
      onEnded();
    }
  };
}

export function watchSurfaceSource(
  { threadRef, source }: SurfaceWindowTarget,
  onEnded: () => void,
): () => void {
  const observe = createSourceLiveness(onEnded);
  if (source.kind === "browser") {
    const atom = previewStateAtom(scopedThreadKey(threadRef));
    observe(source.tabId in appAtomRegistry.get(atom).sessions);
    return appAtomRegistry.subscribe(atom, (state) => observe(source.tabId in state.sessions));
  }
  return appAtomRegistry.subscribe(
    deviceEnvironment.state({ environmentId: threadRef.environmentId, input: {} }),
    (result) => {
      const state = AsyncResult.getOrElse(result, () => null);
      if (state === null) return;
      observe(
        state.sessions.some(
          (session) =>
            session.threadId === threadRef.threadId &&
            session.hostId === source.hostId &&
            session.deviceId === source.deviceId,
        ),
      );
    },
    { immediate: true },
  );
}
