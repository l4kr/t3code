import { describe, expect, it, vi } from "vite-plus/test";

import { createSourceLiveness } from "./surfaceWindowSource";

describe("createSourceLiveness", () => {
  it("waits for a device that is still opening, then ends once when it goes away", () => {
    const ended = vi.fn();
    const observe = createSourceLiveness(ended);
    observe(false);
    observe(false);
    expect(ended).not.toHaveBeenCalled();
    observe(true);
    observe(true);
    observe(false);
    observe(true);
    observe(false);
    expect(ended).toHaveBeenCalledOnce();
  });
});
