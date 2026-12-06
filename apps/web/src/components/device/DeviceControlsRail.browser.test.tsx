import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DeviceControlsRail } from "./DeviceControlsRail";

const rail = (hostKind: "ssh" | "simlock", physical: boolean) => (
  <DeviceControlsRail
    platform="ios"
    physical={physical}
    hostKind={hostKind}
    handle={null}
    view={{
      phone: false,
      streaming: true,
      phoneUnavailableReason: null,
      showPhone: vi.fn(),
      showFlat: vi.fn(),
      resetView: vi.fn(),
      keyboard: null,
      handle: null,
    }}
    controls={{
      detail: null,
      pending: false,
      error: null,
      act: vi.fn(),
      disabled: true,
      foregroundApp: null,
    }}
    screenshotPending={false}
    onScreenshot={vi.fn()}
    toolsOpen={false}
    onTools={vi.fn()}
    onFloat={undefined}
    onClose={vi.fn()}
    onPowerOff={vi.fn()}
  />
);

describe("DeviceControlsRail power menu", () => {
  it.each([
    { hostKind: "ssh", physical: false, item: "Power off device", shown: true },
    { hostKind: "ssh", physical: true, item: "Power off device", shown: false },
    { hostKind: "simlock", physical: true, item: "Return device to the pool", shown: true },
  ] as const)(
    "a $hostKind device that is physical: $physical offers $item: $shown",
    async ({ hostKind, physical, item, shown }) => {
      await using screen = await render(rail(hostKind, physical));
      await screen.getByRole("button", { name: "More device actions" }).click();
      await expect
        .element(page.getByRole("menuitem", { name: "Close device panel" }))
        .toBeVisible();
      const entry = page.getByRole("menuitem", { name: item });
      if (shown) await expect.element(entry).toBeVisible();
      else await expect.element(entry).not.toBeInTheDocument();
    },
  );
});
