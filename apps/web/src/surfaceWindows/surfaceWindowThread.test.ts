import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it } from "vite-plus/test";

import { surfaceWindowOwnerKey } from "./surfaceWindowThread";

const ref = (threadId: string) => ({
  environmentId: "env-1" as EnvironmentId,
  threadId: threadId as ThreadId,
});

it("gives a thread and everything shown under it one owner", () => {
  const parents: Record<string, string> = { step: "agent", agent: "main" };
  for (const threadId of ["step", "agent", "main"]) {
    expect(
      surfaceWindowOwnerKey(
        ref(threadId),
        (thread) => (parents[thread.threadId] ?? null) as ThreadId | null,
      ),
    ).toBe(scopedThreadKey(ref("main")));
  }
});

it("owns itself when its parents loop", () => {
  expect(surfaceWindowOwnerKey(ref("a"), () => "b" as ThreadId)).toBe(scopedThreadKey(ref("a")));
});
