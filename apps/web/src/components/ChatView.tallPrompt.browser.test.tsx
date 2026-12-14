import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/components/ThreadTerminalDrawer";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it.each(["thread", "draft"] as const)(
  "a long prompt grows the %s composer to the full chat height and leaves room for a terminal",
  async (kind) => {
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    using _style = { [Symbol.dispose]: () => style.remove() };
    await page.viewport(1280, 900);
    const thread = threadWithHistory("thread-tall-prompt", 3);
    using _environment = installFakeEnvironment([thread]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const draftId = DraftId.make("draft-tall-prompt");
    if (kind === "draft") {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
    }
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    const target = kind === "draft" ? draftId : threadRef;
    const router = getRouter(
      createMemoryHistory({
        initialEntries: [
          kind === "draft" ? `/draft/${draftId}` : `/${ENVIRONMENT_ID}/${thread.id}`,
        ],
      }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      router: false,
    });
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`${selector} did not render`);
      return element.getBoundingClientRect();
    };
    const setLines = (count: number) =>
      act(() =>
        useComposerDraftStore
          .getState()
          .setPrompt(target, Array.from({ length: count }, (_, line) => `line ${line}`).join("\n")),
      );

    await setLines(20);
    await vi.waitFor(() => {
      const element = editor.element();
      expect(element.scrollHeight).toBeGreaterThan(300);
      expect(element.scrollHeight - element.clientHeight).toBeLessThanOrEqual(1);
    });

    await setLines(200);
    await vi.waitFor(() => {
      const canvas = box("[data-chat-canvas]");
      const top = box(
        kind === "draft" ? "[data-draft-hero-headline]" : "[data-chat-composer-main-surface]",
      ).top;
      expect(top - canvas.top).toBeGreaterThanOrEqual(0);
      expect(top - canvas.top).toBeLessThanOrEqual(32);
      const bottom = box("[data-slot=composer-shell]").bottom;
      expect(canvas.bottom - bottom).toBeGreaterThanOrEqual(0);
      expect(canvas.bottom - bottom).toBeLessThanOrEqual(32);
      expect(editor.element().scrollHeight).toBeGreaterThan(editor.element().clientHeight);
    });

    const tall = editor.element().clientHeight;
    if (kind === "thread") {
      const terminals = useTerminalUiStateStore.getState();
      await act(() => terminals.setTerminalOpen(threadRef, true));
      await vi.waitFor(() => {
        const drawer = box("[data-thread-terminal-drawer]");
        expect(drawer.height).toBeGreaterThanOrEqual(180);
        expect(box("[data-slot=composer-shell]").bottom).toBeLessThanOrEqual(drawer.top);
        expect(box("[data-chat-composer-main-surface]").top).toBeGreaterThanOrEqual(
          box("[data-chat-canvas]").top,
        );
      });
      const drawer = document.querySelector("[data-thread-terminal-drawer]")!;
      const drawerHeights: number[] = [];
      const drawerObserver = new ResizeObserver(() =>
        drawerHeights.push(drawer.getBoundingClientRect().height),
      );
      drawerObserver.observe(drawer);
      await vi.waitFor(() => expect(drawerHeights).not.toEqual([]));
      await page.viewport(1280, 600);
      await vi.waitFor(() => expect(box("[data-chat-canvas]").bottom).toBeLessThan(421));
      await page.viewport(1280, 700);
      await vi.waitFor(() => expect(box("[data-chat-canvas]").bottom).toBeLessThan(521));
      await page.viewport(1280, 900);
      await vi.waitFor(() => expect(box("[data-chat-canvas]").bottom).toBeGreaterThan(600));
      drawerObserver.disconnect();
      expect(Math.min(...drawerHeights)).toBeGreaterThanOrEqual(180);
      await act(() => terminals.setTerminalOpen(threadRef, false));
      await vi.waitFor(() => expect(editor.element().clientHeight).toBe(tall));

      await page.viewport(1280, 600);
      await vi.waitFor(() => expect(editor.element().clientHeight).toBeLessThanOrEqual(tall - 299));
    }

    await setLines(1);
    await vi.waitFor(() => expect(editor.element().clientHeight).toBeLessThan(100));
  },
);
