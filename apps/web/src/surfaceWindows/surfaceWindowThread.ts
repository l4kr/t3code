import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";

const MAX_DEPTH = 16;

export function surfaceWindowThreadKeys(
  threadRef: ScopedThreadRef,
  parentOf: (threadRef: ScopedThreadRef) => ThreadId | null,
): string[] {
  const keys = [scopedThreadKey(threadRef)];
  let current = threadRef;
  while (keys.length < MAX_DEPTH) {
    const parent = parentOf(current);
    if (parent === null) break;
    current = scopeThreadRef(threadRef.environmentId, parent);
    keys.push(scopedThreadKey(current));
  }
  return keys;
}
