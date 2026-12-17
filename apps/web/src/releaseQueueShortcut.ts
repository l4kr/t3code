import type { ScopedThreadRef } from "@t3tools/contracts";

type QueueHandler = (target?: ScopedThreadRef) => boolean;
const handlers = new Set<QueueHandler>();
export function onReleaseQueue(handler: QueueHandler) {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}
export function openReleaseQueue(target?: ScopedThreadRef) {
  for (const handler of handlers) if (handler(target)) return true;
  return false;
}
