import { expect, it } from "vite-plus/test";

import { resolveCaretMenuPlacement } from "./ComposerCommandMenuLayer";

it.each([
  ["there is room above the composer", 400, { top: 700, bottom: 716 }, null],
  ["the caret offers little extra room", 120, { top: 160, bottom: 176 }, null],
  ["the caret is unknown", 20, null, null],
  ["the caret is low", 20, { top: 700, bottom: 716 }, { bottom: 206, maxHeight: 670 }],
  ["the caret is at the top", 20, { top: 80, bottom: 96 }, { top: 102, maxHeight: 698 }],
])("the composer menu opens beside the caret only when needed: %s", (_, room, caret, expected) => {
  expect(
    resolveCaretMenuPlacement({
      roomAboveComposer: room,
      composerBottom: caret && caret.top === 160 ? 260 : 800,
      windowHeight: 900,
      caret,
    }),
  ).toEqual(expected);
});
