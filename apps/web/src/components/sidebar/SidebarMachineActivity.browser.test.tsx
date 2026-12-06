import { EnvironmentId, ThreadId, type DeviceSummary } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import { SidebarMachineActivity } from "./SidebarMachineActivity";
import "~/index.css";

const environmentId = EnvironmentId.make("mac");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const udid = "B20BFE4D-4D48-4F98-B295-359F56E45711";
const simulator = {
  hostId: "local",
  id: udid,
  platform: "ios",
  name: "iPhone",
  version: "iOS 27.2",
  booted: true,
  physical: false,
} as DeviceSummary;
const session = { hostId: "local", deviceId: udid };

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  open: vi.fn(),
  openDevice: vi.fn(),
  navigate: vi.fn(),
  pathname: "/mac/thread-1",
  known: [] as ReadonlyArray<unknown>,
  sessions: [] as ReadonlyArray<unknown>,
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({
    environments: [{ environmentId, label: "Mac", connection: { phase: "connected" } }],
  }),
}));
vi.mock("~/state/machineActivity", () => ({
  machineActivityEnvironment: { snapshot: () => "snapshot", stopDevice: "stop" },
}));
vi.mock("~/state/query", () => ({
  formatEnvironmentQueryError: () => "Device failed",
  useEnvironmentQuery: () => ({
    data: {
      cpuCount: 8,
      memoryTotalBytes: 16 * 1024 ** 3,
      t3: { cpuPercent: 10, memoryBytes: 1024 ** 3 },
      processes: [],
      devices: [
        { platform: "ios", id: udid, name: "iPhone", pid: 1, cpuPercent: 1, memoryBytes: 1024 },
      ],
    },
  }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/state/entities", () => ({ readThreadShells: () => [] }));
vi.mock("~/state/device", () => ({
  deviceEnvironment: { list: "list", open: "open" },
  useDeviceState: () => ({
    state: { devices: mocks.known, sessions: mocks.sessions },
    loaded: true,
  }),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: string) => (command === "list" ? mocks.list : mocks.open),
}));
vi.mock("~/rightPanelStore", () => ({
  useRightPanelStore: { getState: () => ({ openDevice: mocks.openDevice }) },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({
    navigate: mocks.navigate,
    state: {
      get location() {
        return { pathname: mocks.pathname };
      },
    },
  }),
}));
vi.mock("~/hooks/useThreadRouteTarget", () => ({
  useThreadRouteTarget: () => ({ kind: "server", threadRef }),
}));

function setup(known: ReadonlyArray<DeviceSummary>) {
  vi.resetAllMocks();
  mocks.known = known;
  mocks.sessions = [];
  mocks.pathname = "/mac/thread-1";
  mocks.list.mockResolvedValue({
    _tag: "Success",
    value: { devices: [simulator], sessions: [] },
  });
  const opening = Promise.withResolvers<unknown>();
  mocks.open.mockReturnValue(opening.promise);
  return opening;
}

const target = { hostId: "local", deviceId: udid, platform: "ios", name: "iPhone" };

describe("opening a running simulator from the activity view", () => {
  it.each([
    { listing: "already listed", known: [simulator], lists: 0 },
    { listing: "not listed yet", known: [], lists: 1 },
  ])("shows its window before the slow open finishes when $listing", async ({ known, lists }) => {
    const opening = setup(known);
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await page.getByRole("button", { name: "iPhone" }).click();

    await vi.waitFor(() => expect(mocks.openDevice.mock.calls).toEqual([[threadRef, target]]));
    expect(mocks.list).toHaveBeenCalledTimes(lists);
    await expect.element(page.getByRole("button", { name: "iPhone" })).toBeDisabled();

    opening.resolve({ _tag: "Success", value: session });
    await expect.element(page.getByRole("button", { name: "iPhone" })).not.toBeInTheDocument();
    expect(mocks.openDevice).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("goes to the thread using the simulator, where its window shows", async () => {
    setup([simulator]);
    mocks.sessions = [
      { ...session, threadId: "thread-2", platform: "ios", openedAt: "2026-01-01T00:00:00.000Z" },
    ];
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await page.getByRole("button", { name: "iPhone" }).click();
    await vi.waitFor(() =>
      expect(mocks.openDevice.mock.calls).toEqual([
        [{ environmentId, threadId: "thread-2" }, target],
      ]),
    );
    expect(mocks.navigate.mock.calls).toEqual([
      [
        {
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: "thread-2" },
        },
      ],
    ]);
  });

  it("stays on a thread opened while the simulator was being looked up", async () => {
    setup([]);
    const listing = Promise.withResolvers<unknown>();
    mocks.list.mockReturnValue(listing.promise);
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await page.getByRole("button", { name: "iPhone" }).click();
    mocks.pathname = "/mac/thread-3";
    listing.resolve({
      _tag: "Success",
      value: {
        devices: [simulator],
        sessions: [
          {
            ...session,
            threadId: "thread-2",
            platform: "ios",
            openedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      },
    });
    await vi.waitFor(() => expect(mocks.openDevice).toHaveBeenCalledOnce());
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it("keeps the reason visible when the open fails", async () => {
    const opening = setup([simulator]);
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await page.getByRole("button", { name: "iPhone" }).click();
    opening.resolve({ _tag: "Failure", cause: new Error("boom") });
    await expect.element(page.getByText("Device failed")).toBeVisible();
  });
});
