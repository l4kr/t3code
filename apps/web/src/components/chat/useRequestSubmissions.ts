import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

const useSubmitting = create<ReadonlySet<string>>(() => new Set());

export function useRequestSubmissions(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  requests: readonly { readonly requestId: RuntimeRequestId }[],
) {
  const keyOf = (requestId: RuntimeRequestId) =>
    userInputDraftKey(environmentId, threadId, requestId);
  const responding = useSubmitting(
    useShallow((active) =>
      requests
        .filter(({ requestId }) => active.has(keyOf(requestId)))
        .map(({ requestId }) => requestId),
    ),
  );
  const submit = async <T>(requestId: RuntimeRequestId, send: () => Promise<T>) => {
    if (!threadId) return;
    return submitOnce(keyOf(requestId), send);
  };
  return { responding, submit };
}

async function submitOnce<T>(key: string, send: () => Promise<T>) {
  if (useSubmitting.getState().has(key)) return;
  useSubmitting.setState((current) => new Set(current).add(key), true);
  try {
    return await send();
  } finally {
    useSubmitting.setState((current) => {
      const remaining = new Set(current);
      remaining.delete(key);
      return remaining;
    }, true);
  }
}
