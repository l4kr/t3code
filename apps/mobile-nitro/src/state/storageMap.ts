import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { createStorageMapEnvironmentAtoms } from "@t3tools/client-runtime/state/storageMap";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-i18n";

import { m as mNow } from "../i18n/messages.ts";
import { connectionAtomRuntime } from "../connection/runtime.ts";

export const storageMapEnvironment = createStorageMapEnvironmentAtoms(connectionAtomRuntime);

const NO_RESULT = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("nitro:storage:none"),
);

export function useStorageQuery<A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>> | null) {
  const result = useAtomValue(atom ?? NO_RESULT);
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error:
      result._tag === "Failure" && !Cause.hasInterruptsOnly(result.cause)
        ? (errorDisplayMessage(Cause.squash(result.cause), mNow) ??
          mNow(msg("The environment request failed.")))
        : null,
  };
}
