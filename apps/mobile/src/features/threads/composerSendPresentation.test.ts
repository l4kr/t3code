import { describe, expect, it } from "vite-plus/test";

import { presentPendingQuestion } from "./pendingUserInputLayout";
import { resolveComposerSendPresentation } from "./composerSendPresentation";

const idle = {
  editingQueuedMessage: false,
  running: false,
  canSteer: false,
  followUpBehavior: "queue",
  deliveryDeferred: false,
} as const;

describe("resolveComposerSendPresentation", () => {
  it("never promises steering the provider cannot do", () => {
    const presentation = resolveComposerSendPresentation({
      ...idle,
      running: true,
      canSteer: false,
      followUpBehavior: "steer",
    });

    expect(presentation.label).toBe("Queue");
    expect(presentation.action).toBe("queue");
    expect(presentation.alternate).toBeNull();
    expect(presentation.offersFollowUpChoice).toBe(false);
  });
});

it("returns the composer after Close and expands a different request even when its id repeats on another machine", () => {
  const closed = { threadKey: "local:thread", requestId: "q1", collapsed: true };
  expect(presentPendingQuestion("local:thread", "q1", closed, true)).toEqual({
    motion: "collapsed",
    expanded: false,
    inFlow: false,
  });
  expect(presentPendingQuestion("remote:thread", "q1", closed, true)).toEqual({
    motion: "fresh",
    expanded: true,
    inFlow: true,
  });
  expect(presentPendingQuestion("local:thread", "q2", closed, false)).toEqual({
    motion: "fresh",
    expanded: true,
    inFlow: false,
  });
  expect(
    presentPendingQuestion("local:thread", "q1", { ...closed, collapsed: false }, true),
  ).toEqual({ motion: "expanded", expanded: true, inFlow: true });
  expect(presentPendingQuestion("local:thread", null, closed, true).expanded).toBe(false);
});
