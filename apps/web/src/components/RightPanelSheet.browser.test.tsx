import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { RightPanelSheet } from "./RightPanelSheet";

const threadA = "test:right-panel-overlay-width:a";
const threadB = "test:right-panel-overlay-width:b";

function sheet(widthStorageKey: string) {
  return (
    <RightPanelSheet
      open
      animationDurationMs={0}
      onClose={() => {}}
      widthStorageKey={widthStorageKey}
    >
      <div data-browser-surface-slot="page" className="absolute inset-0 h-full w-full" />
    </RightPanelSheet>
  );
}

function popupWidth() {
  return document.querySelector('[data-slot="sheet-popup"]')!.getBoundingClientRect().width;
}

async function drag(handle: Element, fromX: number, toX: number) {
  const pointer = { bubbles: true, pointerId: 1, button: 0 };
  await act(() => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: fromX }));
    handle.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: toX }));
  });
  await act(() => {
    handle.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: toX }));
  });
}

it("resizes the overlay from its left edge, per thread, and a double-click restores the default", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1600, 900);
  localStorage.removeItem(threadA);
  localStorage.removeItem(threadB);
  try {
    await using screen = await render(sheet(threadA));
    const defaultWidth = popupWidth();
    const handle = page.getByRole("separator", { name: "Resize panel" }).element();
    // A desktop webview paints over its slot, above the handle.
    const slot = document.querySelector("[data-browser-surface-slot]")!;
    expect(slot.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      handle.getBoundingClientRect().right,
    );
    using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});

    const left = handle.getBoundingClientRect().left;
    await drag(handle, left, left - 120);
    expect(popupWidth()).toBeCloseTo(defaultWidth + 120, 0);

    await screen.rerender(sheet(threadB));
    expect(popupWidth()).toBeCloseTo(defaultWidth, 0);

    await screen.rerender(sheet(threadA));
    expect(popupWidth()).toBeCloseTo(defaultWidth + 120, 0);

    await act(() => {
      handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(popupWidth()).toBeCloseTo(defaultWidth, 0);
    expect(localStorage.getItem(threadA)).toBeNull();
  } finally {
    localStorage.removeItem(threadA);
    localStorage.removeItem(threadB);
  }
});
