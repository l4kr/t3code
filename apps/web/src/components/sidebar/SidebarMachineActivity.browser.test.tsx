import {
  EnvironmentId,
  RunId,
  ThreadId,
  type DeviceSummary,
  type MachineActivity,
} from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { formatBytes } from "~/lib/formatBytes";
import { useShelfDockStore } from "~/shelfDockStore";
import { render } from "../../../test/render";

import { SidebarMachineActivity } from "./SidebarMachineActivity";
import { SidebarThreadResourceIndicator } from "./SidebarThreadResourceIndicator";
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

const GiB = 1024 ** 3;
const gantry = ThreadId.make("gantry");
const assets = ThreadId.make("assets");
const baseActivity: MachineActivity = {
  cpuCount: 8,
  memoryTotalBytes: 16 * GiB,
  t3: { cpuPercent: 10, memoryBytes: GiB },
  processes: [],
  devices: [
    { platform: "ios", id: udid, name: "iPhone", pid: 1, cpuPercent: 1, memoryBytes: 1024 },
  ],
};
const busyActivity: MachineActivity = {
  ...baseActivity,
  hostCpuPercent: 71,
  memoryAvailableBytes: 4 * GiB,
  processes: [{ name: "rustc", count: 3, cpuPercent: 400, memoryBytes: 2 * GiB }],
  threads: [
    {
      threadId: gantry,
      cpuPercent: 480,
      memoryBytes: 3 * GiB,
      processCount: 5,
      sources: ["agent", "terminal"],
      demand: "high",
      dominantResource: "cpu",
      topProcesses: [
        { name: "rustc", count: 3, cpuPercent: 400, memoryBytes: 2 * GiB },
        { name: "cargo", count: 1, cpuPercent: 80, memoryBytes: GiB },
      ],
    },
    {
      threadId: assets,
      cpuPercent: 80,
      memoryBytes: 2 * GiB,
      processCount: 1,
      sources: ["terminal"],
      demand: "moderate",
      dominantResource: "memory",
      topProcesses: [{ name: "java", count: 1, cpuPercent: 80, memoryBytes: 2 * GiB }],
    },
  ],
};

const mocks = vi.hoisted(() => ({
  configure: vi.fn(),
  list: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  forceStopThread: vi.fn(),
  activity: null as unknown,
  openDevice: vi.fn(),
  navigate: vi.fn(),
  pathname: "/mac/thread-1",
  shells: {} as Record<string, unknown>,
  known: [] as ReadonlyArray<unknown>,
  sessions: [] as ReadonlyArray<unknown>,
  label: "Mac",
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({
    environments: [{ environmentId, label: mocks.label, connection: { phase: "connected" } }],
  }),
}));
const demands = vi.hoisted(() => new Map<string, unknown>());
vi.mock("~/state/machineActivity", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    machineActivityEnvironment: {
      snapshot: () => "snapshot",
      stopDevice: "stop",
      configureQueue: "configure",
      threadDemand: (key: string) => Atom.make(demands.get(key) ?? null),
    },
  };
});
vi.mock("~/state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentHostPressureAtom: Atom.make(new Map()),
    environmentPresentations: {
      presentationsAtom: Atom.make(new Map([["mac", { connection: { phase: "connected" } }]])),
    },
  };
});
vi.mock("~/state/query", () => ({
  formatEnvironmentQueryError: () => "Device failed",
  useEnvironmentQuery: () => ({ data: mocks.activity, refresh: vi.fn() }),
}));
vi.mock("~/state/terminal", () => ({ terminalEnvironment: { close: "close" } }));
vi.mock("./SidebarMachineStorage", async () => {
  const { MachineMeter } = await import("./MachineMeter");
  const { HardDriveIcon } = await import("lucide-react");
  return {
    MachineStorageIndicator: () => (
      <MachineMeter
        icon={HardDriveIcon}
        label="Disk"
        percent={64}
        value="180 GB free of 500 GB"
        tone={null}
      />
    ),
    MachineStorageSection: () => null,
  };
});
vi.mock("../chat/useForceStopThread", () => ({
  useForceStopThread: () => ({
    canForceStop: true,
    stoppingThreadId: null,
    forceStopThread: mocks.forceStopThread,
  }),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));
vi.mock("~/state/entities", () => ({
  readThreadShells: () => [],
  useThreadShell: (ref: { threadId: string }) =>
    ({ gantry: { title: "Gantry" }, assets: { title: "4K assets" } })[ref.threadId] ?? null,
  useQuietThreadShell: (ref: { threadId: string }) => mocks.shells[ref.threadId] ?? null,
}));
vi.mock("~/state/device", () => ({
  deviceEnvironment: { list: "list", open: "open" },
  useDeviceState: () => ({
    state: { devices: mocks.known, sessions: mocks.sessions },
    loaded: true,
  }),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "configure"
      ? mocks.configure
      : command === "list"
        ? mocks.list
        : command === "close"
          ? mocks.close
          : mocks.open,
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

function setup(known: ReadonlyArray<DeviceSummary>, activity: MachineActivity = baseActivity) {
  vi.resetAllMocks();
  mocks.activity = activity;
  mocks.known = known;
  mocks.sessions = [];
  mocks.label = "Mac";
  mocks.pathname = "/mac/thread-1";
  mocks.shells = {
    gantry: {
      runtime: { activeRunId: "gantry-run" },
      latestRun: { runId: "gantry-follow-up", status: "queued" },
    },
  };
  mocks.list.mockResolvedValue({
    _tag: "Success",
    value: { devices: [simulator], sessions: [] },
  });
  const opening = Promise.withResolvers<unknown>();
  mocks.open.mockReturnValue(opening.promise);
  return opening;
}

const target = { hostId: "local", deviceId: udid, platform: "ios", name: "iPhone" };

it("shows each running simulator once, the shared wait order and a limit for just this machine", async () => {
  const active = {
    kind: "simulator" as const,
    id: "1",
    deviceId: udid,
    label: "iPhone",
    title: "Test layout",
    threadId: gantry,
    environmentId,
    since: 1,
  };
  setup([simulator], {
    ...busyActivity,
    devices: [
      ...baseActivity.devices,
      {
        platform: "ios",
        id: "45FF38A6-1BA1-4193-A68B-3B479689FF22",
        name: "SynthAmp iPhone",
        pid: 2,
        cpuPercent: 1,
        memoryBytes: 1024,
      },
    ],
    queue: {
      simulatorLimit: 2,
      active: [active],
      waiting: [
        {
          kind: "game",
          id: "2",
          title: "Check controller",
          threadId: assets,
          environmentId,
          since: 2,
        },
        { ...active, id: "3", title: "Record video", threadId: threadRef.threadId, since: 3 },
      ],
    },
  });
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  using stack = new DisposableStack();
  const dock = document.createElement("div");
  dock.className = "absolute right-3 bottom-3 flex w-70 flex-col";
  document.body.append(dock);
  useShelfDockStore.setState({ host: dock });
  stack.defer(() => {
    useShelfDockStore.setState({ host: null });
    dock.remove();
  });
  await using _screen = await render(<SidebarMachineActivity />);
  const trigger = page.getByRole("button", { name: /Mac/ });
  expect(trigger.element().textContent).toContain("2/2");
  expect(dock.contains(trigger.element())).toBe(true);
  await trigger.click();
  const waiting = page.getByRole("list", { name: "Waiting" });
  await expect.element(waiting).toBeVisible();
  expect(waiting.element().textContent).toMatch(/1.*Check controller.*2.*Record video/);
  const running = page.getByRole("list", { name: "Running" });
  await expect.element(running.getByRole("button", { name: "iPhone", exact: true })).toBeVisible();
  await expect.element(running.getByRole("button", { name: "SynthAmp iPhone" })).toBeVisible();
  expect(page.getByRole("button", { name: "iPhone", exact: true }).all()).toHaveLength(1);
  expect(page.getByRole("button", { name: "SynthAmp iPhone" }).all()).toHaveLength(1);
  expect(page.getByRole("button", { name: "Stop", exact: true }).all()).toHaveLength(2);
  expect(running.getByRole("button", { name: "Stop", exact: true }).all()).toHaveLength(2);
  await page.getByRole("button", { name: "Increase simulator limit" }).click();
  await vi.waitFor(() =>
    expect(mocks.configure).toHaveBeenCalledWith({ environmentId, input: { simulatorLimit: 3 } }),
  );
  await page.getByRole("button", { name: "Test layout" }).click();
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId, threadId: gantry },
  });
});

it("wraps a busy machine inside a narrow sidebar and keeps its name readable", async () => {
  const sims = [
    {
      platform: "ios" as const,
      id: "sim-a",
      name: "iPhone A",
      pid: 1,
      cpuPercent: 1,
      memoryBytes: 1,
    },
    {
      platform: "ios" as const,
      id: "sim-b",
      name: "iPhone B",
      pid: 2,
      cpuPercent: 1,
      memoryBytes: 1,
    },
  ];
  const entry = {
    kind: "simulator" as const,
    label: "iPhone",
    title: "Test layout",
    threadId: gantry,
    environmentId,
    since: 1,
  };
  setup([], {
    ...busyActivity,
    devices: sims,
    queue: {
      simulatorLimit: 2,
      active: sims.map((sim) => ({ ...entry, id: sim.id, deviceId: sim.id })),
      waiting: [
        { ...entry, id: "w1" },
        { ...entry, id: "w2" },
      ],
    },
  });
  mocks.label = "kirari-workstation";
  using stack = new DisposableStack();
  const dock = document.createElement("div");
  dock.className = "absolute right-3 bottom-3 flex w-60 flex-col";
  document.body.append(dock);
  useShelfDockStore.setState({ host: dock });
  stack.defer(() => {
    useShelfDockStore.setState({ host: null });
    dock.remove();
  });
  await using _screen = await render(<SidebarMachineActivity />);
  const trigger = page.getByRole("button", { name: /kirari/ });
  await expect.element(trigger).toBeVisible();
  const row = trigger.element();
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
  expect(trigger.getByText("kirari-workstation").element().clientWidth).toBeGreaterThanOrEqual(64);
  await expect.element(trigger.getByLabelText("Simulators")).toHaveTextContent("2/2");
  await expect.element(trigger.getByLabelText("Waiting")).toHaveTextContent("2");
  await expect.element(trigger.getByRole("meter", { name: "CPU" })).toHaveTextContent("71%");
  await expect.element(trigger.getByRole("meter", { name: "Memory" })).toHaveTextContent("75%");
  await expect.element(trigger.getByRole("meter", { name: "Disk" })).toHaveTextContent("64%");
});

it("separates I/O stalls from CPU and low storage and shows the age of a sample", async () => {
  setup([], {
    ...busyActivity,
    sampledAt: 1800000000000,
    pressure: { cpu: "none", memory: "none", io: "elevated", disk: "severe" },
  });
  await using screen = await render(<SidebarMachineActivity />);
  const trigger = screen.getByRole("button", { name: /Mac/ });
  await expect
    .element(trigger.getByRole("meter", { name: "CPU" }))
    .not.toHaveAttribute("data-tone");
  await expect.element(trigger.getByText("Disk wait")).toBeVisible();
  await trigger.click();
  await expect.element(screen.getByText("Low storage")).toBeVisible();
  await expect.element(screen.getByText("GPU · Unknown")).toBeVisible();
  expect(
    document.querySelector("time[datetime='" + new Date(1800000000000).toISOString() + "']"),
  ).toBeTruthy();
});

it("reserves simulators without changing the existing simulator limit", async () => {
  setup([], {
    ...baseActivity,
    queue: { supportsReservations: true, simulatorLimit: 2, active: [], waiting: [] },
  });
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SidebarMachineActivity />);
  await screen.getByRole("button", { name: /Mac/ }).click();
  await page.getByRole("button", { name: "Hold simulators" }).click();
  await vi.waitFor(() =>
    expect(mocks.configure).toHaveBeenCalledWith({
      environmentId,
      input: { reservation: { action: "reserve", scope: "simulators", minutes: 60 } },
    }),
  );
});

it("locks the visible run rather than whichever run is current when the command arrives", async () => {
  setup([], {
    ...baseActivity,
    queue: { supportsReservations: true, simulatorLimit: 2, active: [], waiting: [] },
  });
  mocks.shells[threadRef.threadId] = { runtime: { activeRunId: "running-id" } };
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SidebarMachineActivity />);
  await screen.getByRole("button", { name: /Mac/ }).click();
  await page.getByRole("button", { name: "Reserve for this run" }).click();
  expect(mocks.configure).toHaveBeenCalledWith({
    environmentId,
    input: {
      reservation: {
        action: "reserveRun",
        scope: "machine",
        threadId: threadRef.threadId,
        runId: "running-id",
      },
    },
  });
});

it("releases the displayed reservation by id and never automatically terminates active devices", async () => {
  setup([], {
    ...baseActivity,
    queue: {
      supportsReservations: true,
      reservation: { id: "hold", environmentId, scope: "machine", expiresAt: 1830137400000 },
      waitingRuns: [gantry],
      simulatorLimit: 2,
      active: [],
      waiting: [],
    },
  });
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SidebarMachineActivity />);
  await screen.getByRole("button", { name: /Mac/ }).click();
  await expect.element(page.getByRole("button", { name: "Gantry" })).toBeVisible();
  await page.getByRole("button", { name: "End reservation" }).click();
  await vi.waitFor(() =>
    expect(mocks.configure).toHaveBeenCalledWith({
      environmentId,
      input: { reservation: { action: "end", id: "hold" } },
    }),
  );
  expect(mocks.open).not.toHaveBeenCalled();
});

it("ends a known reservation while the unrelated queue is unknown", async () => {
  setup([], {
    ...baseActivity,
    queueUnavailable: true,
    knownReservation: { id: "retained", environmentId, scope: "machine", expiresAt: 1830137400000 },
  });
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SidebarMachineActivity />);
  await expect.element(screen.getByRole("img", { name: "Reserved" })).toBeVisible();
  await expect.element(screen.getByText("Unknown")).toBeVisible();
  await screen.getByRole("button", { name: /Mac/ }).click();
  await expect
    .element(page.getByRole("button", { name: "Increase simulator limit" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "End reservation" }).click();
  expect(mocks.configure).toHaveBeenCalledWith({
    environmentId,
    input: { reservation: { action: "end", id: "retained" } },
  });
});

it("keeps both capacities visible on an idle host and turns simulators off at 0", async () => {
  setup([], {
    ...baseActivity,
    devices: [],
    queue: { simulatorLimit: 1, active: [], waiting: [] },
  });
  mocks.configure.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<SidebarMachineActivity />);
  await screen.getByRole("button", { name: /Mac/ }).click();
  await expect.element(page.getByText("Exclusive game")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Increase simulator limit" }))
    .toBeEnabled();
  await page.getByRole("button", { name: "Decrease simulator limit" }).click();
  await vi.waitFor(() =>
    expect(mocks.configure).toHaveBeenCalledWith({ environmentId, input: { simulatorLimit: 0 } }),
  );
});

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

describe("seeing which thread is weighing on the machine", () => {
  const rows = () =>
    page
      .getByRole("listitem")
      .elements()
      .map((element) => element.textContent ?? "");

  it("lists each busy thread heaviest first with what it runs", async () => {
    setup([], busyActivity);
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await expect.element(page.getByRole("button", { name: "Gantry" })).toBeVisible();
    expect(rows()).toEqual([
      `Gantry60% CPU · ${formatBytes(3 * GiB)}rustc ×3, cargoForce stopStop terminals`,
      `4K assets10% CPU · ${formatBytes(2 * GiB)}javaStop terminals`,
    ]);
    await expect.element(page.getByRole("dialog").getByText("71%")).toBeVisible();
    await expect.element(page.getByText("GPU")).not.toBeInTheDocument();
  });

  it("shows the GPU only when the machine reports one", async () => {
    setup([], {
      ...busyActivity,
      gpu: { utilizationPercent: 40, memoryUsedBytes: 6 * GiB, memoryTotalBytes: 8 * GiB },
    });
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await expect
      .element(page.getByText(`40% · ${formatBytes(6 * GiB)} / ${formatBytes(8 * GiB)}`))
      .toBeVisible();
  });

  it("goes to a thread from its row", async () => {
    setup([], busyActivity);
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await page.getByRole("button", { name: "4K assets" }).click();
    expect(mocks.navigate.mock.calls).toEqual([
      [{ to: "/$environmentId/$threadId", params: { environmentId, threadId: assets } }],
    ]);
    await expect.element(page.getByRole("button", { name: "4K assets" })).not.toBeInTheDocument();
  });

  it("stops a thread's agent or its terminals, whichever it runs", async () => {
    setup([], busyActivity);
    mocks.close.mockResolvedValue({ _tag: "Success", value: undefined });
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    expect(page.getByRole("button", { name: "Force stop" }).elements()).toHaveLength(1);
    await page.getByRole("button", { name: "Force stop" }).click();
    expect(mocks.forceStopThread.mock.calls).toEqual([[gantry, RunId.make("gantry-run")]]);
    await page.getByRole("button", { name: "Stop terminals" }).last().click();
    expect(mocks.close.mock.calls).toEqual([[{ environmentId, input: { threadId: assets } }]]);
  });

  it("offers no Force stop while the thread's running turn is unknown", async () => {
    setup([], busyActivity);
    mocks.shells = {
      gantry: { runtime: null, latestRun: { runId: "gantry-next", status: "queued" } },
    };
    await using screen = await render(<SidebarMachineActivity />);
    await screen.getByRole("button", { name: /Mac/ }).click();
    await expect.element(page.getByRole("button", { name: "Gantry" })).toBeVisible();
    expect(page.getByRole("button", { name: "Force stop" }).elements()).toHaveLength(0);
    expect(page.getByRole("button", { name: "Stop terminals" }).elements()).toHaveLength(2);
  });

  it("leaves a quiet thread's sidebar row untouched and marks a demanding one", async () => {
    demands.clear();
    demands.set(`${environmentId}\u0000${gantry}`, {
      demand: "high",
      dominantResource: "cpu",
      cpuShare: 60,
      memoryBytes: 3 * GiB,
      gpuMemoryBytes: null,
      processCount: 5,
      sources: ["agent"],
    });
    await using screen = await render(
      <>
        <SidebarThreadResourceIndicator environmentId={environmentId} threadId={assets} />
        <SidebarThreadResourceIndicator environmentId={environmentId} threadId={gantry} />
      </>,
    );
    await expect
      .element(screen.getByRole("img", { name: `60% CPU · ${formatBytes(3 * GiB)}` }))
      .toHaveAttribute("data-demand", "high");
    expect(screen.getByTestId(`sidebar-thread-resource-${assets}`).elements()).toHaveLength(0);
  });
});
