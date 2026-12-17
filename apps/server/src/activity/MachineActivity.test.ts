import type {
  DeviceServiceState,
  DeviceShutdownInput,
  MachineActivityPressure,
  ResourceTelemetryProcess,
  ResourceTelemetrySnapshot,
} from "@t3tools/contracts";
import { MachineActivityError } from "@t3tools/contracts";
import { reservedHost } from "../../testkit/MachineQueue.ts";
import * as MachineQueue from "./MachineQueue.ts";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ThreadProcesses from "@t3tools/shared/ThreadProcesses";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DeviceService from "../device/DeviceService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ResourceTelemetry from "../resourceTelemetry/ResourceTelemetry.ts";
import * as MachineActivity from "./MachineActivity.ts";
import {
  buildThreadActivity,
  gradeThreadDemand,
  nvidiaSmiReportsComputeMemory,
  parseNvidiaSmiComputeApps,
  parseNvidiaSmiGpu,
  parsePsCommandLines,
  parsePsEnvironmentSuffixThreadIds,
} from "./threadActivity.ts";

const UDID = "8A1A2FED-25E3-4595-9D23-8EE8C512794A";
const ps = [
  "  100     1   0:10.00  10.0  102400 /Applications/T3 Code.app/Contents/MacOS/T3 Code",
  "  200   100   2:00.00  80.0  409600 rustc --crate-name app",
  "  201   100   2:00.00  70.0  307200 rustc --crate-name core",
  `  300     1   0:30.00   5.0  204800 launchd_sim /Users/q/Library/Developer/CoreSimulator/Devices/${UDID}/data/var/run/launchd_bootstrap.plist`,
  `  301   300   0:10.00  35.0  819200 /Users/q/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers/Bundle/Application/X/4pass.app/4pass`,
].join("\n");

const process = (pid: number, name: string, cpuPercent: number, residentBytes: number) =>
  ({ identity: { pid }, name, cpuPercent, residentBytes }) as unknown as ResourceTelemetryProcess;

const SIMULATOR_PLIST = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<plist><dict>",
  "<key>UDID</key><string>X</string>",
  "<key>name</key>",
  "\t<string>SynthAmp iPhone &amp; iPad</string>",
  "</dict></plist>",
].join("\n");

const makeActivity = Effect.fn(function* ({
  shutdownWorks = true,
  listed = true,
}: { readonly shutdownWorks?: boolean; readonly listed?: boolean } = {}) {
  const shutdowns = yield* Ref.make<ReadonlyArray<DeviceShutdownInput>>([]);
  const commands = yield* Ref.make<ReadonlyArray<string>>([]);
  const activity = yield* MachineActivity.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ResourceTelemetry.ResourceTelemetry)({
          refresh: Effect.succeed({
            processes: [
              process(100, "T3 Code", 10, 100 * 1024 * 1024),
              process(200, "rustc", 80, 400 * 1024 * 1024),
              process(201, "rustc", 70, 300 * 1024 * 1024),
              process(301, "4pass", 35, 800 * 1024 * 1024),
            ],
          } as unknown as ResourceTelemetrySnapshot),
        }),
        Layer.mock(HostResources.HostResources)({
          read: Effect.succeed({
            sampledAt: 0,
            cpuUtilization: null,
            cpuCount: 10,
            availableMemoryBytes: 0,
            totalMemoryBytes: 16 * 1024 ** 3,
          }),
        }),
        Layer.mock(DeviceService.DeviceService)({
          state: Effect.succeed({
            devices: [
              {
                hostId: "local",
                id: listed ? UDID : "SOMETHING-ELSE",
                platform: "ios",
                name: "iPhone 17 Pro",
                version: "26.0",
                booted: true,
                physical: false,
              },
              {
                hostId: "local",
                id: "PHONE-UDID",
                platform: "ios",
                name: "Test iPhone",
                version: "26.0",
                booted: true,
                physical: true,
              },
              {
                hostId: "mac-mini",
                id: "OTHER-PHONE",
                platform: "ios",
                name: "Remote iPhone",
                version: "26.0",
                booted: true,
                physical: true,
              },
            ],
          } as unknown as DeviceServiceState),
          shutdown: (input) =>
            shutdownWorks
              ? Ref.update(shutdowns, (all) => [...all, input])
              : Effect.die("hub unavailable"),
        }),
        FileSystem.layerNoop({
          readFileString: (path) =>
            path === `/Users/q/Library/Developer/CoreSimulator/Devices/${UDID}/device.plist`
              ? Effect.succeed(SIMULATOR_PLIST)
              : Effect.die(`unexpected read of ${path}`),
        }),
        Layer.mock(ProcessRunner.ProcessRunner)({
          run: (input) =>
            Ref.update(commands, (all) => [...all, [input.command, ...input.args].join(" ")]).pipe(
              Effect.as({
                stdout: input.command === "ps" ? ps : "",
                stderr: "",
                code: 0 as never,
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              }),
            ),
        }),
      ),
    ),
    Effect.provideService(HostProcess.Platform, "darwin"),
  );
  return { activity, shutdowns, commands };
});

describe("processName", () => {
  const named = (name: string, command: string) =>
    ({ name, command }) as unknown as ResourceTelemetryProcess;

  it("reads a Linux process's name from its command, since the kernel cuts names at 15 characters", () => {
    expect(
      MachineActivity.processName(
        named("t3-resource-mon", "/opt/t3/bin/t3-resource-monitor --root 1"),
        "linux",
      ),
    ).toBe("t3-resource-monitor");
    expect(MachineActivity.processName(named("node-MainThread", "node bin.ts"), "linux")).toBe(
      "node",
    );
    expect(
      MachineActivity.processName(
        named("T3 Code Helper (Renderer)", "/Applications/T3 Code.app/Contents/Frameworks/x"),
        "darwin",
      ),
    ).toBe("T3 Code");
    expect(MachineActivity.processName(named("T3 Code (Beta) Helper", ""), "darwin")).toBe(
      "T3 Code (Beta)",
    );
    expect(MachineActivity.processName(named("rustc.exe", "C:\\rust\\rustc.exe"), "win32")).toBe(
      "rustc",
    );
  });
});

describe("MachineActivity", () => {
  it.effect("offers known reservation controls while a damaged queue stays unknown", () =>
    Effect.gen(function* () {
      const { queue } = yield* reservedHost;
      const { activity } = yield* makeActivity().pipe(
        Effect.provideService(MachineQueue.MachineQueue, {
          ...queue,
          snapshot: Effect.fail(new MachineActivityError({ reason: "unreadable tickets" })),
        }),
      );
      const snapshot = yield* activity.snapshot;
      expect(snapshot.queue).toBeUndefined();
      expect(snapshot.queueUnavailable).toBe(true);
      const hold = (yield* queue.snapshot).reservation!;
      expect(snapshot.knownReservation).toEqual(hold);
      yield* activity.configureQueue({ reservation: { action: "end", id: hold.id } });
      expect((yield* activity.snapshot).knownReservation).toBeUndefined();
    }),
  );
  it.effect("reports T3 Code's own work apart from the simulators it runs", () =>
    Effect.gen(function* () {
      const { activity } = yield* makeActivity();
      const snapshot = yield* activity.snapshot;
      expect(snapshot.cpuCount).toBe(10);
      expect(snapshot.t3).toEqual({ cpuPercent: 160, memoryBytes: 800 * 1024 * 1024 });
      expect(snapshot.processes[0]).toEqual({
        name: "rustc",
        count: 2,
        cpuPercent: 150,
        memoryBytes: 700 * 1024 * 1024,
      });
      expect(snapshot.devices).toEqual([
        {
          platform: "ios",
          id: UDID,
          name: "iPhone 17 Pro",
          pid: 300,
          cpuPercent: 40,
          memoryBytes: (204800 + 819200) * 1024,
        },
      ]);
    }),
  );

  it.effect("names a simulator the device list has not seen yet from its own device file", () =>
    Effect.gen(function* () {
      const { activity } = yield* makeActivity({ listed: false });
      const snapshot = yield* activity.snapshot;
      expect(snapshot.devices.map((device) => device.name)).toEqual(["SynthAmp iPhone & iPad"]);
    }),
  );

  it.effect("stops a simulator through the device service", () =>
    Effect.gen(function* () {
      const { activity, shutdowns, commands } = yield* makeActivity();
      yield* activity.stopDevice({ platform: "ios", id: UDID, pid: 300 });
      expect(yield* Ref.get(shutdowns)).toEqual([
        { hostId: "local", deviceId: UDID, platform: "ios" },
      ]);
      expect((yield* Ref.get(commands)).some((command) => command.startsWith("kill"))).toBe(false);
    }),
  );

  it.effect("falls back to simctl when the device service cannot stop it", () =>
    Effect.gen(function* () {
      const { activity, commands } = yield* makeActivity({ shutdownWorks: false });
      yield* activity.stopDevice({ platform: "ios", id: UDID, pid: 300 });
      expect(yield* Ref.get(commands)).toContain(`xcrun simctl shutdown ${UDID}`);
    }),
  );

  it.effect("refuses to stop a process that is not a running simulator or emulator", () =>
    Effect.gen(function* () {
      const { activity, shutdowns, commands } = yield* makeActivity();
      const refused = yield* activity
        .stopDevice({ platform: "android", id: "Pixel", pid: 200 })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("MachineActivityError");
      expect(yield* Ref.get(shutdowns)).toEqual([]);
      expect((yield* Ref.get(commands)).some((command) => command.startsWith("kill"))).toBe(false);
    }),
  );

  it.effect(
    "attributes agent and terminal process subtrees to their owning threads and coalesces concurrent snapshots",
    () =>
      Effect.gen(function* () {
        const registry = ThreadProcesses.makeThreadProcesses();
        const releaseGantry = registry.register({
          threadId: "thread-gantry",
          pid: 200,
          source: "agent",
        });
        const releaseAssets = registry.register({
          threadId: "thread-assets",
          pid: 400,
          source: "terminal",
        });
        const releaseCodex = registry.registerShared(500);

        let refreshCalls = 0;
        const processes = [
          {
            identity: { pid: 100, startTimeMs: 1_000 },
            ppid: 1,
            name: "node",
            command: "node server",
            category: "server",
            cpuPercent: 4,
            residentBytes: 120 * 1024 * 1024,
          },
          {
            identity: { pid: 200, startTimeMs: 2_000 },
            ppid: 100,
            name: "claude",
            command: "claude",
            category: "server-child",
            cpuPercent: 5,
            residentBytes: 200 * 1024 * 1024,
          },
          {
            identity: { pid: 201, startTimeMs: 3_000 },
            ppid: 200,
            name: "cargo",
            command: "cargo build",
            category: "server-child",
            cpuPercent: 20,
            residentBytes: 300 * 1024 * 1024,
          },
          {
            identity: { pid: 202, startTimeMs: 4_000 },
            ppid: 201,
            name: "rustc",
            command: "rustc --crate-name gantry",
            category: "server-child",
            cpuPercent: 420,
            residentBytes: 2_500 * 1024 * 1024,
          },
          {
            identity: { pid: 400, startTimeMs: 2_000 },
            ppid: 100,
            name: "zsh",
            command: "zsh",
            category: "server-child",
            cpuPercent: 0,
            residentBytes: 10 * 1024 * 1024,
          },
          {
            identity: { pid: 401, startTimeMs: 5_000 },
            ppid: 400,
            name: "java",
            command: "java -jar asset-builder.jar",
            category: "server-child",
            cpuPercent: 110,
            residentBytes: 2_200 * 1024 * 1024,
          },
          {
            identity: { pid: 500, startTimeMs: 2_000 },
            ppid: 100,
            name: "codex",
            command: "codex app-server",
            category: "server-child",
            cpuPercent: 10,
            residentBytes: 300 * 1024 * 1024,
          },
          {
            identity: { pid: 501, startTimeMs: 6_000 },
            ppid: 500,
            name: "sh",
            command: "sh -c npm test",
            category: "server-child",
            cpuPercent: 15,
            residentBytes: 50 * 1024 * 1024,
          },
        ] as unknown as ReadonlyArray<ResourceTelemetryProcess>;

        const activity = yield* MachineActivity.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ResourceTelemetry.ResourceTelemetry)({
                refresh: Effect.sync(() => {
                  refreshCalls += 1;
                  return { processes } as unknown as ResourceTelemetrySnapshot;
                }),
              }),
              Layer.mock(HostResources.HostResources)({
                read: Effect.succeed({
                  sampledAt: 10_000,
                  cpuUtilization: 0.68,
                  cpuCount: 8,
                  availableMemoryBytes: 4 * 1024 ** 3,
                  totalMemoryBytes: 16 * 1024 ** 3,
                }),
                latestPressure: Effect.succeed({
                  memory: "none",
                  cpu: "elevated",
                  io: "none",
                  disk: "none",
                } satisfies MachineActivityPressure),
              }),
              Layer.mock(DeviceService.DeviceService)({
                state: Effect.succeed({ devices: [] } as unknown as DeviceServiceState),
              }),
              Layer.mock(ProcessRunner.ProcessRunner)({
                run: (input) =>
                  Effect.succeed({
                    stdout:
                      input.command === "ps" && input.args.includes("-p")
                        ? input.args.includes("-E")
                          ? "  501 sh -c npm test T3CODE_THREAD_ID=thread-codex\n"
                          : "  501 sh -c npm test\n"
                        : "",
                    stderr: "",
                    code: 0 as never,
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  }),
              }),
            ),
          ),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(ThreadProcesses.ThreadProcesses, registry),
        );

        const [first, second] = yield* Effect.all([activity.snapshot, activity.snapshot], {
          concurrency: "unbounded",
        });
        expect(refreshCalls).toBe(1);
        expect(first).toEqual(second);
        expect(first.hostCpuPercent).toBe(68);
        expect(first.memoryAvailableBytes).toBe(4 * 1024 ** 3);
        expect(first.pressure?.cpu).toBe("elevated");

        const threads = first.threads ?? [];
        expect(threads.map((thread) => thread.threadId)).toEqual([
          "thread-gantry",
          "thread-assets",
          "thread-codex",
        ]);

        expect(threads[0]).toMatchObject({
          threadId: "thread-gantry",
          cpuPercent: 445,
          memoryBytes: 3_000 * 1024 * 1024,
          processCount: 3,
          sources: ["agent"],
          demand: "high",
          dominantResource: "cpu",
        });
        expect(threads[0]?.topProcesses[0]).toMatchObject({ name: "rustc", count: 1 });

        expect(threads[1]).toMatchObject({
          threadId: "thread-assets",
          cpuPercent: 110,
          memoryBytes: 2_210 * 1024 * 1024,
          processCount: 2,
          sources: ["terminal"],
          demand: "moderate",
        });
        expect(threads[1]?.topProcesses[0]).toMatchObject({ name: "java", count: 1 });

        expect(threads[2]).toMatchObject({
          threadId: "thread-codex",
          cpuPercent: 15,
          sources: ["agent"],
          demand: "low",
        });

        yield* TestClock.adjust("3 seconds");
        yield* activity.snapshot;
        expect(refreshCalls).toBe(2);

        releaseGantry();
        releaseAssets();
        releaseCodex();
      }),
  );
});

describe("threadActivity helpers", () => {
  it("applies hysteresis, single-core saturation, and generation-safe PID reuse", () => {
    const registry = ThreadProcesses.makeThreadProcesses();
    const releaseOld = registry.register({ threadId: "old", pid: 777, source: "agent" });
    const releaseNew = registry.register({ threadId: "new", pid: 777, source: "terminal" });
    releaseOld();
    expect(registry.snapshot().rootsByPid.get(777)).toEqual({
      threadId: "new",
      pid: 777,
      source: "terminal",
    });
    releaseNew();
    expect(registry.snapshot().rootsByPid.size).toBe(0);

    const singleCoreHot = gradeThreadDemand({
      cpuPercent: 95,
      cpuCount: 32,
      memoryBytes: 256 * 1024 * 1024,
      memoryTotalBytes: 64 * 1024 ** 3,
      gpuMemoryBytes: 0,
      gpuTotalBytes: 0,
      pressure: undefined,
      previous: undefined,
    });
    expect(singleCoreHot.demand).toBe("moderate");

    const heldHigh = gradeThreadDemand({
      cpuPercent: 250,
      cpuCount: 10,
      memoryBytes: 512 * 1024 * 1024,
      memoryTotalBytes: 32 * 1024 ** 3,
      gpuMemoryBytes: 0,
      gpuTotalBytes: 0,
      pressure: undefined,
      previous: "high",
    });
    expect(heldHigh.demand).toBe("high");

    const cooledDown = gradeThreadDemand({
      cpuPercent: 50,
      cpuCount: 10,
      memoryBytes: 256 * 1024 * 1024,
      memoryTotalBytes: 32 * 1024 ** 3,
      gpuMemoryBytes: 0,
      gpuTotalBytes: 0,
      pressure: undefined,
      previous: "high",
    });
    expect(cooledDown.demand).toBe("low");
  });

  it("parses nvidia-smi output and attributes per-PID GPU memory to threads", () => {
    const gpu = parseNvidiaSmiGpu("74, 6144, 16384\n");
    expect(gpu).toEqual({
      utilizationPercent: 74,
      memoryUsedBytes: 6144 * 1024 * 1024,
      memoryTotalBytes: 16384 * 1024 * 1024,
    });
    expect(nvidiaSmiReportsComputeMemory("18, 4014, 8192, WDDM\n")).toBe(false);
    expect(nvidiaSmiReportsComputeMemory("18, 4014, 8192, TCC\n")).toBe(true);
    expect(nvidiaSmiReportsComputeMemory("74, 6144, 16384, [N/A]\n")).toBe(true);
    expect(nvidiaSmiReportsComputeMemory("74, 6144, 16384\n")).toBe(true);
    const apps = parseNvidiaSmiComputeApps("900, 4096\n901, 512\n");
    expect(apps.get(900)).toBe(4096 * 1024 * 1024);

    const { threads } = buildThreadActivity({
      processes: [
        {
          identity: { pid: 900, startTimeMs: 1_000 },
          ppid: 100,
          name: "python",
          command: "python train.py",
          category: "server-child",
          cpuPercent: 20,
          residentBytes: 512 * 1024 * 1024,
        } as unknown as ResourceTelemetryProcess,
      ],
      platform: "linux",
      cpuCount: 8,
      memoryTotalBytes: 32 * 1024 ** 3,
      pressure: undefined,
      gpu,
      gpuMemoryByPid: apps,
      rootsByPid: new Map([[900, { threadId: "thread-ml", pid: 900, source: "terminal" }]]),
      sharedPids: new Set(),
      envThreadByPid: new Map(),
      previousDemand: new Map(),
    });
    expect(threads[0]?.gpuMemoryBytes).toBe(4096 * 1024 * 1024);

    const vramHeavy = gradeThreadDemand({
      cpuPercent: 5,
      cpuCount: 8,
      memoryBytes: 256 * 1024 * 1024,
      memoryTotalBytes: 32 * 1024 ** 3,
      gpuMemoryBytes: 15 * 1024 ** 3,
      gpuTotalBytes: 16 * 1024 ** 3,
      pressure: undefined,
      previous: undefined,
    });
    expect(vramHeavy).toEqual({ demand: "high", dominantResource: "gpu" });
  });

  it("ignores thread markers inside macOS ps arguments and parses only the environment suffix", () => {
    const argsOnly = parsePsCommandLines(
      "  601 node script.js T3CODE_THREAD_ID=spoofed\n  602 node worker.js\n",
    );
    const withEnv = parsePsCommandLines(
      "  601 node script.js T3CODE_THREAD_ID=spoofed PATH=/usr/bin T3CODE_THREAD_ID=real-thread\n" +
        "  602 node worker.js PATH=/usr/bin\n",
    );
    const parsed = parsePsEnvironmentSuffixThreadIds(withEnv, argsOnly);
    expect(parsed.get(601)).toBe("real-thread");
    expect(parsed.has(602)).toBe(false);
  });

  it.effect(
    "caches negative shared-descendant probes and covers 160 candidates without starvation",
    () =>
      Effect.gen(function* () {
        const registry = ThreadProcesses.makeThreadProcesses();
        const releaseShared = registry.registerShared(500);
        const processes = [
          {
            identity: { pid: 500, startTimeMs: 1_000 },
            ppid: 1,
            name: "codex",
            command: "codex app-server",
            category: "server-child",
            cpuPercent: 2,
            residentBytes: 100 * 1024 * 1024,
          },
          ...Array.from({ length: 160 }, (_, index) => ({
            identity: { pid: 1000 + index, startTimeMs: 2_000 },
            ppid: 500,
            name: "worker",
            command: "worker",
            category: "server-child",
            cpuPercent: 1,
            residentBytes: 10 * 1024 * 1024,
          })),
        ] as unknown as ReadonlyArray<ResourceTelemetryProcess>;

        const activity = yield* MachineActivity.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ResourceTelemetry.ResourceTelemetry)({
                refresh: Effect.succeed({ processes } as unknown as ResourceTelemetrySnapshot),
              }),
              Layer.mock(HostResources.HostResources)({
                read: Effect.succeed({
                  sampledAt: 10_000,
                  cpuUtilization: 0.2,
                  cpuCount: 8,
                  availableMemoryBytes: 8 * 1024 ** 3,
                  totalMemoryBytes: 16 * 1024 ** 3,
                }),
              }),
              Layer.mock(DeviceService.DeviceService)({
                state: Effect.succeed({ devices: [] } as unknown as DeviceServiceState),
              }),
              Layer.mock(ProcessRunner.ProcessRunner)({
                run: (input) => {
                  if (input.command === "ps" && input.args.includes("-p")) {
                    const pids = (input.args.at(-1) ?? "").split(",").map(Number);
                    const withEnv = input.args.includes("-E");
                    const stdout = pids
                      .map((pid) =>
                        pid === 1159 && withEnv
                          ? `  ${pid} worker T3CODE_THREAD_ID=thread-160`
                          : `  ${pid} worker`,
                      )
                      .join("\n");
                    return Effect.succeed({
                      stdout,
                      stderr: "",
                      code: 0 as never,
                      timedOut: false,
                      stdoutTruncated: false,
                      stderrTruncated: false,
                      stdoutInvalidUtf8: false,
                      stderrInvalidUtf8: false,
                    });
                  }
                  return Effect.succeed({
                    stdout: "",
                    stderr: "",
                    code: 0 as never,
                    timedOut: false,
                    stdoutTruncated: false,
                    stderrTruncated: false,
                    stdoutInvalidUtf8: false,
                    stderrInvalidUtf8: false,
                  });
                },
              }),
            ),
          ),
          Effect.provideService(HostProcess.Platform, "darwin"),
          Effect.provideService(ThreadProcesses.ThreadProcesses, registry),
        );

        let found: ReadonlyArray<string> = [];
        for (let sample = 0; sample < 5; sample++) {
          if (sample > 0) yield* TestClock.adjust("5 seconds");
          const snapshot = yield* activity.snapshot;
          found = (snapshot.threads ?? []).map((thread) => thread.threadId);
        }
        expect(found).toEqual(["thread-160"]);

        releaseShared();
      }),
  );

  it.effect(
    "skips nvidia-smi compute-apps on Windows WDDM and refreshes GPU every 30 seconds",
    () =>
      Effect.gen(function* () {
        const nvidiaArgs: Array<ReadonlyArray<string>> = [];
        const firstProbe = yield* Deferred.make<void>();
        const secondProbe = yield* Deferred.make<void>();
        const activity = yield* MachineActivity.make.pipe(
          Effect.provide(
            Layer.mergeAll(
              Layer.mock(ResourceTelemetry.ResourceTelemetry)({
                refresh: Effect.succeed({ processes: [] } as unknown as ResourceTelemetrySnapshot),
              }),
              Layer.mock(HostResources.HostResources)({
                read: Effect.succeed({
                  sampledAt: 0,
                  cpuUtilization: 0.1,
                  cpuCount: 8,
                  availableMemoryBytes: 8 * 1024 ** 3,
                  totalMemoryBytes: 16 * 1024 ** 3,
                }),
              }),
              Layer.mock(DeviceService.DeviceService)({
                state: Effect.succeed({ devices: [] } as unknown as DeviceServiceState),
              }),
              Layer.mock(ProcessRunner.ProcessRunner)({
                run: (input) =>
                  Effect.gen(function* () {
                    if (input.command === "nvidia-smi") {
                      nvidiaArgs.push(input.args);
                      if (nvidiaArgs.length === 1) yield* Deferred.succeed(firstProbe, undefined);
                      if (nvidiaArgs.length === 2) yield* Deferred.succeed(secondProbe, undefined);
                    }
                    return {
                      stdout: input.command === "nvidia-smi" ? "18, 4014, 8192, WDDM\n" : "",
                      stderr: "",
                      code: 0 as never,
                      timedOut: false,
                      stdoutTruncated: false,
                      stderrTruncated: false,
                      stdoutInvalidUtf8: false,
                      stderrInvalidUtf8: false,
                    };
                  }),
              }),
            ),
          ),
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, {}),
        );

        yield* TestClock.adjust("1 second");
        yield* activity.snapshot;
        yield* Deferred.await(firstProbe);
        yield* TestClock.adjust("20 seconds");
        const midSnapshot = yield* activity.snapshot;
        expect(nvidiaArgs).toHaveLength(1);
        expect(nvidiaArgs[0]?.some((arg) => arg.includes("compute-apps"))).toBe(false);
        expect(midSnapshot.gpu).toEqual({
          utilizationPercent: 18,
          memoryUsedBytes: 4014 * 1024 * 1024,
          memoryTotalBytes: 8192 * 1024 * 1024,
        });

        yield* TestClock.adjust("15 seconds");
        yield* activity.snapshot;
        yield* Deferred.await(secondProbe);
        expect(nvidiaArgs).toHaveLength(2);
      }).pipe(Effect.scoped),
  );
});
