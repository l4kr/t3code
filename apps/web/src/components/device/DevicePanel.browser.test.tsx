import {
  EnvironmentId,
  ThreadId,
  type DeviceServiceState,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { RightPanelSurface } from "~/rightPanelStore";

import { act, render } from "../../../test/render";

import { DevicePanel } from "./DevicePanel";
import "~/index.css";

type CommandResult =
  | { _tag: "Success"; value: { hostId: string; deviceId: string } }
  | { _tag: "Failure"; cause: unknown };
const mocks = vi.hoisted(() => ({
  open: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  close: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  list: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  shutdown: vi.fn<(request: unknown) => Promise<CommandResult>>(),
  openDevice: vi.fn(),
  closeSurface: vi.fn(),
  closePanel: vi.fn(),
  panelOpen: true,
  extraSurfaces: [] as unknown[],
  closeStoppedDevice: vi.fn(),
}));
const phone = {
  hostId: "local",
  id: "phone",
  name: "Phone",
  platform: "ios",
  version: "iOS 19",
  booted: false,
  physical: false,
} as const;
const deviceState: DeviceServiceState = {
  hosts: [
    {
      id: "local",
      kind: "local",
      label: "This Mac",
      platforms: [{ platform: "ios", available: true }],
      hubInstalled: true,
      agentDeviceInstalled: true,
    },
  ],
  hostStatus: "ready",
  hostStatuses: { local: { status: "ready" } },
  devices: [phone],
  sessions: [
    {
      threadId: ThreadId.make("thread-1"),
      hostId: "local",
      deviceId: "phone",
      platform: "ios",
      openedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  onboardingCompleted: true,
  agentAccessEnabled: true,
  hubBasePath: "/api/device-hub",
  revision: 1,
};
let currentState = deviceState;
// One probe per environment, however many views mount it; each probe sends one list.
vi.mock("~/state/device", async () => {
  const Effect = await import("effect/Effect");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    deviceEnvironment: { list: "list", open: "open", close: "close", shutdown: "shutdown" },
    deviceHostProbeAtom: Atom.family((environmentId: string) =>
      Atom.make(() => Effect.promise(() => mocks.list({ environmentId, input: {} }))),
    ),
    NO_DEVICE_PROBE_ATOM: Atom.make(AsyncResult.initial<void, never>()),
    useDeviceState: () => ({ state: currentState, loaded: true }),
  };
});
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "open"
      ? mocks.open
      : command === "close"
        ? mocks.close
        : command === "list"
          ? mocks.list
          : command === "shutdown"
            ? mocks.shutdown
            : () => Promise.resolve({ _tag: "Success", value: {} }),
}));
vi.mock("~/state/query", () => ({ formatEnvironmentQueryError: () => "Device failed" }));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: {
    getState: () => ({
      byThreadKey: {},
      openDevice: mocks.openDevice,
      closeSurface: mocks.closeSurface,
      close: mocks.closePanel,
      closeStoppedDevice: mocks.closeStoppedDevice,
    }),
    subscribe: () => () => undefined,
  },
  rightPanelHostRef: (ref: unknown) => ref,
  selectThreadRightPanelState: () => ({
    isOpen: mocks.panelOpen,
    activeSurfaceId: "device",
    surfaces: [picker, ...mocks.extraSurfaces],
  }),
}));
vi.mock("~/components/preview/agentOpenedPreviews", () => ({
  trackUserDeviceOpen: () => () => undefined,
}));
vi.mock("~/components/device/DeviceHostUpdates", () => ({ DeviceHostUpdates: () => null }));
vi.mock("~/components/device/DeviceWorkspace", () => ({
  DeviceWorkspace: ({ onClose, onPowerOff }: { onClose: () => void; onPowerOff: () => void }) => (
    <>
      <button onClick={onClose}>Close</button>
      <button onClick={onPowerOff}>Power off</button>
    </>
  ),
}));
vi.mock("~/components/preview/PreviewPanelShell", () => ({
  PreviewPanelShell: ({ children }: { children: ReactNode }) => (
    <div className="flex h-full min-h-0 flex-col">{children}</div>
  ),
}));

const threadA = {
  environmentId: EnvironmentId.make("environment-a"),
  threadId: ThreadId.make("thread-1"),
};
// The panel stays mounted across both kinds of switch.
const switches = [
  ["another thread", { environmentId: threadA.environmentId, threadId: ThreadId.make("thread-2") }],
  [
    "the same thread id in another environment",
    { ...threadA, environmentId: EnvironmentId.make("environment-b") },
  ],
] as const;
const threadB = switches[0][1];
const picker: Extract<RightPanelSurface, { kind: "device" }> = { id: "device", kind: "device" };
const phoneTarget = {
  hostId: "local",
  deviceId: "phone",
  platform: "ios",
  name: "Phone",
} as const;
const opened = { _tag: "Success", value: { hostId: "local", deviceId: "phone" } } as const;
const failed = { _tag: "Failure", cause: new Error("boom") } as const;

const deferred = () => {
  let settle!: (result: CommandResult) => void;
  const promise = new Promise<CommandResult>((resolve) => (settle = resolve));
  return { promise, settle };
};

let container: HTMLDivElement;
// Fixed key and a changing threadRef, as RightPanelSurfaceContent mounts it.
const devicePanel = (threadRef: ScopedThreadRef, surface = picker) => (
  <DevicePanel
    key="device-panel"
    mode="embedded"
    threadRef={threadRef}
    surface={surface}
    visible
    onDismissSetup={() => undefined}
  />
);
const startButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Start Phone"]');
const click = (button: HTMLButtonElement | null) =>
  act(async () => {
    button!.click();
  });
const errors = () => container.querySelectorAll('[role="alert"]');

function setup() {
  vi.resetAllMocks();
  mocks.panelOpen = true;
  mocks.extraSurfaces = [];
  mocks.list.mockResolvedValue({ _tag: "Success", value: { hostId: "local", deviceId: "" } });
  currentState = deviceState;
  container = document.createElement("div");
  container.style.width = "480px";
  container.style.height = "800px";
}

describe("DevicePanel thread switches", () => {
  it("keeps the latest pick pending across switches away and back", async () => {
    setup();
    const first = deferred();
    const second = deferred();
    const latest = deferred();
    mocks.open
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(latest.promise);
    await using screen = await render(devicePanel(threadA), { container });
    await click(startButton());
    await screen.rerender(devicePanel(threadB));
    await click(startButton());
    await screen.rerender(devicePanel(threadA));
    await click(startButton());

    await act(async () => first.settle(failed));

    expect(startButton()).toBeNull();
    expect(errors()).toHaveLength(0);
    expect(mocks.openDevice).not.toHaveBeenCalled();

    await act(async () => second.settle(opened));

    expect(startButton()).toBeNull();
    expect(mocks.openDevice.mock.calls).toEqual([[threadB, phoneTarget]]);

    await act(async () => latest.settle(opened));

    expect(startButton()?.disabled).toBe(false);
    expect(errors()).toHaveLength(0);
    expect(mocks.openDevice.mock.calls).toEqual([
      [threadB, phoneTarget],
      [threadA, phoneTarget],
    ]);
  });

  it("keeps the panel closed when the started device arrives after a dismissal", async () => {
    setup();
    const opening = deferred();
    mocks.open.mockReturnValueOnce(opening.promise);
    await using _screen = await render(devicePanel(threadA), { container });
    await click(startButton());
    mocks.panelOpen = false;
    await act(async () => opening.settle(opened));
    expect(mocks.openDevice.mock.calls).toEqual([[threadA, phoneTarget]]);
    expect(mocks.closePanel.mock.calls).toEqual([[threadA]]);
  });
});

describe("DevicePanel opening from elsewhere", () => {
  it.each([
    { opener: "this thread", threadId: threadA.threadId, waits: true },
    { opener: "another thread", threadId: ThreadId.make("thread-2"), waits: false },
  ])("a window opened first waits only for $opener's open", async ({ threadId, waits }) => {
    setup();
    const running = { ...phone, booted: true };
    currentState = {
      ...deviceState,
      devices: [running],
      sessions: [],
      bootingDevices: [{ ...running, threadId }],
    };
    const surface = { id: "device:local:phone", kind: "device", target: phoneTarget } as const;
    await using screen = await render(devicePanel(threadA, surface), { container });

    const opening = screen.getByText("Opening device…");
    const openButton = screen.getByRole("button", { name: "Open Phone" });
    if (waits) {
      await expect.element(opening).toBeVisible();
      await expect.element(openButton).not.toBeInTheDocument();
      await expect.element(screen.getByText(/This can take a minute/)).not.toBeInTheDocument();
    } else {
      await expect.element(openButton).toBeVisible();
      await expect.element(opening).not.toBeInTheDocument();
    }
  });
});

describe("DevicePanel physical iPhones", () => {
  it("shows a plugged-in iPhone above the simulators under iOS Devices", async () => {
    setup();
    const plugged = {
      ...phone,
      id: "00008110-00060C6A0EC0401E",
      name: "Plugged iPhone",
      booted: true,
      physical: true,
    } as const;
    const running = { ...phone, id: "running", name: "Alpha", booted: true } as const;
    currentState = { ...deviceState, devices: [phone, running, plugged] };
    await using screen = await render(devicePanel(threadA), { container });

    await expect
      .element(screen.getByRole("heading", { name: "iOS Devices", exact: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open Plugged iPhone" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Stop Plugged iPhone" }))
      .not.toBeInTheDocument();
    const names = [...container.querySelectorAll("section .truncate.font-medium")].map(
      (element) => element.textContent,
    );
    expect(names).toEqual(["Plugged iPhone", "Alpha", "Phone"]);
  });
});

describe("DevicePanel stopping devices", () => {
  const tablet = { ...phone, id: "tablet", name: "Tablet", booted: true } as const;
  const usbPhone = {
    ...phone,
    id: "usb",
    name: "USB Phone",
    booted: true,
    physical: true,
  } as const;
  const shutdownOf = (device: { readonly id: string }) => [
    {
      environmentId: threadA.environmentId,
      input: { hostId: "local", deviceId: device.id, platform: "ios" },
    },
  ];

  it("stops one running device, and stop all stops every running simulator", async () => {
    setup();
    const runningPhone = { ...phone, booted: true };
    currentState = { ...deviceState, devices: [runningPhone, tablet, usbPhone] };
    mocks.shutdown.mockResolvedValue(opened);
    await using screen = await render(devicePanel(threadA), { container });

    await expect
      .element(screen.getByRole("button", { name: "Stop USB Phone" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Stop Tablet" }).click();
    await vi.waitFor(() => expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(tablet)]));

    mocks.shutdown.mockClear();
    await screen.getByRole("button", { name: "Stop all devices" }).click();
    await vi.waitFor(() =>
      expect(mocks.shutdown.mock.calls).toEqual([shutdownOf(runningPhone), shutdownOf(tablet)]),
    );
  });
});

describe("DevicePanel picking a running device", () => {
  it("shows its tab before the slow open finishes, and only once", async () => {
    setup();
    currentState = { ...deviceState, devices: [{ ...phone, booted: true }], sessions: [] };
    const opening = deferred();
    mocks.open.mockReturnValueOnce(opening.promise);
    await using _screen = await render(devicePanel(threadA), { container });
    await click(container.querySelector<HTMLButtonElement>('[aria-label="Open Phone"]'));
    expect(mocks.openDevice.mock.calls).toEqual([[threadA, phoneTarget]]);
    await act(async () => opening.settle(opened));
    expect(mocks.openDevice).toHaveBeenCalledOnce();
  });
});

describe("DevicePanel closing a device tab", () => {
  const usbPhone = {
    ...phone,
    id: "usb",
    name: "USB Phone",
    booted: true,
    physical: true,
  } as const;
  const usbTarget = { ...phoneTarget, deviceId: "usb", name: "USB Phone" } as const;
  const sessionOn = (deviceId: string, openedBy: "user" | "agent") => ({
    ...deviceState.sessions[0]!,
    deviceId,
    openedBy,
  });

  it("frees a real device the user opened, so other threads can have it", async () => {
    setup();
    currentState = { ...deviceState, devices: [usbPhone], sessions: [sessionOn("usb", "user")] };
    mocks.close.mockResolvedValue(opened);
    const surface = { id: "device:local:usb", kind: "device", target: usbTarget } as const;
    await using screen = await render(devicePanel(threadA, surface), { container });

    await screen.getByRole("button", { name: "Close", exact: true }).click();

    expect(mocks.closeSurface.mock.calls).toEqual([[threadA, surface.id]]);
    await vi.waitFor(() =>
      expect(mocks.close.mock.calls).toEqual([
        [
          {
            environmentId: threadA.environmentId,
            input: {
              threadId: threadA.threadId,
              hostId: "local",
              deviceId: "usb",
              shutdown: false,
            },
          },
        ],
      ]),
    );
  });
});

describe("DevicePanel opening a real device", () => {
  const usbPhone = {
    ...phone,
    id: "usb",
    name: "USB Phone",
    booted: true,
    physical: true,
  } as const;
  const usbTarget = { ...phoneTarget, deviceId: "usb", name: "USB Phone" } as const;
  const openedUsb = { _tag: "Success", value: { hostId: "local", deviceId: "usb" } } as const;

  it.each([
    { tab: "closed while it opened", shown: false },
    { tab: "still open", shown: true },
  ])("frees the phone only when its tab was $tab", async ({ shown }) => {
    setup();
    currentState = { ...deviceState, devices: [usbPhone], sessions: [] };
    if (shown)
      mocks.extraSurfaces = [{ id: "device:local:usb", kind: "device", target: usbTarget }];
    const opening = deferred();
    mocks.open.mockReturnValueOnce(opening.promise);
    mocks.close.mockResolvedValue(openedUsb);
    await using screen = await render(devicePanel(threadA), { container });
    await screen.getByRole("button", { name: "Open USB Phone" }).click();
    await act(async () => opening.settle(openedUsb));

    expect(mocks.close.mock.calls).toEqual(
      shown
        ? []
        : [
            [
              {
                environmentId: threadA.environmentId,
                input: {
                  threadId: threadA.threadId,
                  hostId: "local",
                  deviceId: "usb",
                  shutdown: false,
                },
              },
            ],
          ],
    );
  });
});
