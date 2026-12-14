import { describe, expect, it } from "@effect/vitest";
import { TERMINAL_PALETTES } from "@t3tools/shared/terminalOutput";

import { commandOutputLines } from "./commandOutput.logic.ts";

const palette = TERMINAL_PALETTES.dark;

describe("commandOutputLines", () => {
  it("keeps colors on the shown tail of output too long to style whole", () => {
    const text = Array.from(
      { length: 1020 },
      (_, index) => `\u001b[0;32mPASS ${index}\u001b[0m \u001b[0;2mok\u001b[0m\n`,
    ).join("");
    const { lines, clipped } = commandOutputLines(text, palette, 3);
    expect(clipped).toBe(true);
    expect(lines.map((line) => line.spans.map((span) => span.text).join(""))).toEqual([
      "PASS 1017 ok",
      "PASS 1018 ok",
      "PASS 1019 ok",
    ]);
    expect(lines[2]!.spans[0]!.style?.color).toBe(palette[2]);
  });

  it("wraps a long line at the column limit like a terminal, keeping colors across the break", () => {
    const text = "ok \u001b[31mexpected 2, got 3\u001b[0m\nnext\n";
    const { lines } = commandOutputLines(text, palette, 10, 10);
    expect(lines.map((line) => line.spans.map((span) => span.text))).toEqual([
      ["ok ", "expecte"],
      ["d 2, got 3"],
      ["next"],
    ]);
    expect(lines[1]!.spans[0]!.style?.color).toBe(palette[1]);
    expect(new Set(lines.map((line) => line.key)).size).toBe(3);
  });

  it("gives wide characters two columns when wrapping", () => {
    const { lines } = commandOutputLines("你好AB\n", palette, 10, 4);
    expect(lines.map((line) => line.spans.map((span) => span.text).join(""))).toEqual([
      "你好",
      "AB",
    ]);
  });
});
