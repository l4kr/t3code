import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it } from "vite-plus/test";

import { surfaceWindowThreadKeys } from "./surfaceWindowThread";

const ref = (threadId: string) => ({
  environmentId: "env-1" as EnvironmentId,
  threadId: threadId as ThreadId,
});

it("names a thread and every thread it is shown under", () => {
  const parents: Record<string, string> = { step: "agent", agent: "main" };
  expect(
    surfaceWindowThreadKeys(
      ref("step"),
      ({ threadId }) => (parents[threadId] ?? null) as ThreadId | null,
    ),
  ).toEqual(["step", "agent", "main"].map((threadId) => scopedThreadKey(ref(threadId))));
});

it("stops on a chain that loops", () => {
  expect(surfaceWindowThreadKeys(ref("a"), () => "a" as ThreadId).length).toBeLessThan(20);
});
