import { describe, expect, it, vi } from "vite-plus/test";

import { createSourceLiveness } from "./surfaceWindowSource";

describe("createSourceLiveness", () => {
  it("waits for a device that is still opening, then ends once when it goes away", () => {
    const live = vi.fn();
    const ended = vi.fn();
    const observe = createSourceLiveness({ live, ended });
    observe(false);
    observe(false);
    expect(live).not.toHaveBeenCalled();
    expect(ended).not.toHaveBeenCalled();
    observe(true);
    observe(true);
    observe(false);
    observe(true);
    observe(false);
    expect(live).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
  });
});
