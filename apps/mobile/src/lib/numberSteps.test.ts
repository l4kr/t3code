import { describe, expect, it } from "vite-plus/test";

import { stepNumber, stepValues } from "./numberSteps";

describe("number field steps", () => {
  it("moves whole numbers by one and stops at the bounds", () => {
    expect(stepNumber(14, 1, 1, { min: 0, max: 365 })).toBe(15);
    expect(stepNumber(0, -1, 1, { min: 0, max: 365 })).toBe(0);
    expect(stepNumber(365, 1, 1, { min: 0, max: 365 })).toBe(365);
  });

  it("snaps a larger step to its multiples without leaving the bounds", () => {
    const bounds = { min: 1, max: 100 };
    expect(stepNumber(7.5, 1, 5, bounds)).toBe(10);
    expect(stepNumber(7.5, -1, 5, bounds)).toBe(5);
    expect(stepNumber(5, -1, 5, bounds)).toBe(1);
    expect(stepNumber(98, 1, 5, bounds)).toBe(100);
  });

  it("lists every stop for a picker, including the bounds and a value off the grid", () => {
    expect(stepValues(3, 1, { min: 1, max: 5 })).toEqual([1, 2, 3, 4, 5]);
    expect(stepValues(7.5, 5, { min: 1, max: 22 })).toEqual([1, 5, 7.5, 10, 15, 20, 22]);
  });
});
