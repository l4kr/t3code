import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useRightPanelSheetLayout } from "./useRightPanelSheetLayout";

function Layout() {
  return <output>{useRightPanelSheetLayout() ? "overlay" : "inline"}</output>;
}

it("opens the right panel as an overlay at desktop widths too", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1600, 1000);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await using screen = await render(<Layout />);
  await expect.element(screen.getByRole("status")).toHaveTextContent("overlay");
});
