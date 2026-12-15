import { describe, expect, it } from "vite-plus/test";

import { threadEmoji } from "./threadEmoji.ts";

const graphemes = (text: string) => [...new Intl.Segmenter().segment(text)].length;

describe("thread emojis", () => {
  it("gives the same thread the same emoji every time", () => {
    const thread = { id: "thread-a", title: "Sidebar flickers on resize" };
    expect(threadEmoji(thread)).toBe(threadEmoji({ ...thread }));
  });

  it("picks an emoji about what the thread is about", () => {
    expect(threadEmoji({ id: "a", title: "Flaky vitest run in CI" })).toBe("🧪");
    expect(threadEmoji({ id: "b", title: "Android build on bimanipishi" })).toBe("🤖");
    expect(threadEmoji({ id: "c", title: "Translate settings to Japanese" })).toBe("🌍");
    expect(threadEmoji({ id: "d", title: "Docker image for the relay" })).toBe("🐳");
  });

  it("names the subject over the verb", () => {
    expect(threadEmoji({ id: "a", title: "Fix the login redirect" })).toBe("🔑");
    expect(threadEmoji({ id: "b", title: "Fix something weird" })).toBe("🔧");
  });

  it("matches plural and -ing forms", () => {
    expect(threadEmoji({ id: "a", title: "Notifications on wake" })).toBe("🔔");
    expect(threadEmoji({ id: "b", title: "Testing the composer" })).toBe("🧪");
  });

  it("still tells apart threads whose titles say nothing", () => {
    const emojis = new Set(
      Array.from({ length: 200 }, (_, index) =>
        threadEmoji({ id: `thread-${index}`, title: "New thread" }),
      ),
    );
    expect(emojis.size).toBeGreaterThan(40);
  });

  it("is always one emoji", () => {
    for (const title of ["", "  ", "Ünïcødé 日本語", "Fix fix fix", "Theme colors and icons"]) {
      const emoji = threadEmoji({ id: title, title });
      expect(graphemes(emoji)).toBe(1);
      expect(emoji).toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
