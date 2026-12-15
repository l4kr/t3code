import { describe, expect, it } from "@effect/vitest";

import type { ProcessRow } from "../activity/deviceProcesses.ts";
import {
  deviceProcessTree,
  deviceRoots,
  orphanedSimulatorProcesses,
  simulatorUse,
} from "./deviceForceStop.ts";

const UDID = "20089062-4479-4CDD-9052-E45DE40DC4FE";
const OTHER = "758C11D0-DED6-4772-93CE-9643626E32A8";
const RUNTIME =
  "/private/var/run/com.apple.security.cryptexd/mnt/x/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 27.2.simruntime/Contents/Resources/RuntimeRoot";

const row = (pid: number, ppid: number, command: string): ProcessRow => ({
  pid,
  ppid,
  cpuTimeMs: 0,
  cpuPercent: 0,
  memoryBytes: 0,
  command,
});

const mac = [
  row(
    3854,
    1,
    `launchd_sim /Volumes/ssd/CoreSimulator/Devices/${UDID}/data/var/run/launchd_bootstrap.plist`,
  ),
  row(
    510,
    3854,
    `${RUNTIME}/System/Library/PrivateFrameworks/GenerationalStorage.framework/revisiond`,
  ),
  row(511, 510, `${RUNTIME}/usr/libexec/helper`),
  row(
    51332,
    1,
    `launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/${OTHER}/data/var/run/launchd_bootstrap.plist`,
  ),
  row(1503, 51332, `${RUNTIME}/System/Library/Frameworks/HealthKit.framework/healthd`),
  row(
    900,
    1,
    `${RUNTIME}/System/Library/WebKit.framework/XPCServices/com.apple.WebKit.WebContent.xpc`,
  ),
  row(901, 1, "/usr/libexec/trustd"),
  row(
    902,
    1,
    `/usr/bin/xctrace record --device ${UDID} --target ${RUNTIME}/System/Library/CoreServices/SpringBoard.app`,
  ),
];

describe("force-stopping a device", () => {
  it("targets only the named simulator and every process it started", () => {
    const roots = deviceRoots(mac, { platform: "ios", id: UDID.toLowerCase() });
    expect(roots).toEqual([3854]);
    expect(deviceProcessTree(mac, roots).toSorted((a, b) => a - b)).toEqual([510, 511, 3854]);
  });

  it("reaps simulator runtime processes launchd adopted, never a live simulator's, the system's or a host tool naming a runtime path", () => {
    expect(orphanedSimulatorProcesses(mac)).toEqual([900]);
  });

  it("finds an emulator by its AVD name or by the console port in its serial", () => {
    const rows = [
      row(70, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Pixel_API_35 -port 5556"),
      row(71, 70, "/sdk/emulator/crashpad_handler"),
      row(80, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Tablet -port 5554"),
    ];
    expect(
      deviceRoots(rows, { platform: "android", id: "emulator-5556", name: "Pixel API 35" }),
    ).toEqual([70]);
    expect(deviceRoots(rows, { platform: "android", id: "emulator-5554" })).toEqual([80]);
    expect(deviceProcessTree(rows, [70]).toSorted((a, b) => a - b)).toEqual([70, 71]);
    expect(deviceRoots(rows, { platform: "android", id: "R52T10ABCDE" })).toEqual([]);
  });

  it("kills an emulator only when its console port proves which one it is", () => {
    const copies = [
      row(70, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Pixel -port 5554"),
      row(80, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Pixel -port 5556"),
    ];
    expect(
      deviceRoots(copies, { platform: "android", id: "emulator-5556", name: "Pixel" }),
    ).toEqual([80]);
    const unported = [
      row(70, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Pixel"),
      row(80, 1, "/sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64 -avd Pixel -read-only"),
    ];
    expect(
      deviceRoots(unported, { platform: "android", id: "emulator-5556", name: "Pixel" }),
    ).toEqual([]);
    expect(
      deviceRoots([copies[0]!], { platform: "android", id: "emulator-5556", name: "Pixel" }),
    ).toEqual([]);
  });
});

describe("telling whether anything uses a simulator", () => {
  const IDLE = "3C293B52-A00D-4C4D-A6F6-6268AE947F91";
  const HUB =
    "/Applications/T3 Code.app/Contents/MacOS/T3 Code /Users/me/.t3/tools/expo-device-hub/0.26.1/node_modules/expo-device-hub/dist/server/cli.mjs --port 55972";
  const launchd = (pid: number, udid: string) =>
    row(
      pid,
      1,
      `launchd_sim /Volumes/ssd/CoreSimulator/Devices/${udid}/data/var/run/launchd_bootstrap.plist`,
    );
  const machine = [
    launchd(100, UDID),
    launchd(200, OTHER),
    launchd(300, IDLE),
    row(101, 100, `${RUNTIME}/System/Library/CoreServices/SpringBoard.app/SpringBoard`),
    row(
      10,
      9,
      `/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test-without-building -destination platform=iOS Simulator,id=${UDID.toLowerCase()}`,
    ),
    row(
      201,
      200,
      `/Volumes/ssd/CoreSimulator/Devices/${OTHER}/data/Containers/Bundle/Application/A/AppUITests-Runner.app/AppUITests-Runner`,
    ),
    row(
      20,
      9,
      "/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test -scheme App -destination platform=iOS Simulator,name=iPhone 18 Pro",
    ),
    row(50, 1, HUB),
    row(51, 50, `/usr/bin/simctl spawn ${IDLE} log stream --predicate process == "SpringBoard"`),
    row(
      60,
      1,
      `/usr/local/bin/node /Users/me/.t3/tools/agent-device/0.21.41/node_modules/agent-device/dist/src/internal/daemon.js`,
    ),
    row(
      61,
      60,
      `/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild test-without-building -destination platform=iOS Simulator,id=${IDLE}`,
    ),
    row(
      301,
      300,
      `/Volumes/ssd/CoreSimulator/Devices/${IDLE}/data/Containers/Bundle/Application/B/AgentDevice-Runner.app/AgentDevice-Runner`,
    ),
    row(
      70,
      1,
      `/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator -CurrentDeviceUDID ${IDLE}`,
    ),
  ];

  it("counts builds and tests driving a simulator, never l4code's own tools or the Simulator app", () => {
    const use = simulatorUse(machine);
    expect(use.booted).toEqual(
      new Map([
        [UDID, 100],
        [OTHER, 200],
        [IDLE, 300],
      ]),
    );
    expect(use.driven).toEqual(new Set([UDID, OTHER]));
    expect(use.sharedHost).toBe(false);
  });

  it("knows a test runner left behind once its xcodebuild exits drives nothing", () => {
    const use = simulatorUse(machine.filter((process) => process.pid !== 20));
    expect(use.driven).toEqual(new Set([UDID]));
  });

  it("notices another l4code's device hub, which may be showing any of them", () => {
    expect(simulatorUse([...machine, row(80, 1, HUB.replace("55972", "60000"))]).sharedHost).toBe(
      true,
    );
  });
});
