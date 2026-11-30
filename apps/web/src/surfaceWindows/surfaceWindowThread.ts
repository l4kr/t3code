import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";

const MAX_DEPTH = 16;

export function surfaceWindowOwnerKey(
  threadRef: ScopedThreadRef,
  parentOf: (threadRef: ScopedThreadRef) => ThreadId | null,
): string {
  let current = threadRef;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const parent = parentOf(current);
    if (parent === null) return scopedThreadKey(current);
    current = scopeThreadRef(threadRef.environmentId, parent);
  }
  return scopedThreadKey(threadRef);
}
