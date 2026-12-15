import type { DesktopBridge, DesktopRunInBackgroundState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";

import { markedTextEnglish, type MarkedText } from "@t3tools/client-runtime/errors";

type DesktopRunInBackgroundBridge = DesktopBridge["runInBackground"];

class DesktopRunInBackgroundLoadError extends Schema.TaggedError<DesktopRunInBackgroundLoadError>()(
  "DesktopRunInBackgroundLoadError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Failed to load whether l4code runs in the background.")];
  }
}

export function getDesktopRunInBackgroundBridge(): DesktopRunInBackgroundBridge | undefined {
  return typeof window === "undefined" ? undefined : window.desktopBridge?.runInBackground;
}

const loadDesktopRunInBackgroundState = Effect.fn("loadDesktopRunInBackgroundState")(function* () {
  return yield* Effect.tryPromise({
    try: (): Promise<DesktopRunInBackgroundState> =>
      getDesktopRunInBackgroundBridge()?.getState() ??
      Promise.resolve({ supported: false, enabled: false }),
    catch: (cause) => new DesktopRunInBackgroundLoadError({ cause }),
  });
});

export const desktopRunInBackgroundStateAtom = Atom.make(loadDesktopRunInBackgroundState()).pipe(
  Atom.keepAlive,
  Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
  Atom.withLabel("desktop:run-in-background:load"),
);

export function refreshDesktopRunInBackgroundState(): void {
  appAtomRegistry.refresh(desktopRunInBackgroundStateAtom);
}
