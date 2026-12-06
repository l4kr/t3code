import {
  DeviceBootError,
  type DeviceHostId,
  DeviceOperationError,
  type DevicePlatform,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  PS_ARGS,
  WINDOWS_EMULATOR_SCRIPT,
  parsePsTable,
  parseWindowsProcessTable,
} from "../activity/deviceProcesses.ts";
import type { DeviceHostReady, DeviceOperations, HostDevice } from "./DeviceHost.ts";
import { deviceProcessTree, deviceRoots, orphanedSimulatorProcesses } from "./deviceForceStop.ts";

const BOOT_TIMEOUT = Duration.minutes(3);
const SCREENSHOT_TIMEOUT = Duration.seconds(20);
// The hub's Android shutdown waits up to 30 s for the emulator to leave adb after the kill.
const ANDROID_SHUTDOWN_TIMEOUT = Duration.seconds(45);
const ADB_DEVICES_TIMEOUT = Duration.seconds(10);
// A thrashing Mac can take this long just to list its processes.
const PROCESS_LIST_TIMEOUT_MS = 30_000;
const PROCESS_TABLE_BYTES = 16 * 1024 * 1024;
const KILL_CONFIRM_TIMEOUT = Duration.seconds(10);
const POLL_INTERVAL = Duration.millis(500);
// Let the hub's 30 s simctl timeout report its cause first.
const LIST_TIMEOUT_SECONDS = 40;
// expo-device-hub 0.19.1 reports a failed simulator listing only as text; its error ids are hashes.
const SIMULATOR_LIST_FAILED =
  /^\[apple-utils\] (?:Failed to (?:run `xcrun simctl list devices|parse JSON output:|list devices:)|`xcrun simctl list devices --json` did not respond within )/;
// The hub passes numeric display IDs that Xcode 26 rejects; iOS 27 needs them for multiple displays.
// expo-device-hub 0.22.1 returns no Android devices when avdmanager fails, before it runs adb.
const AVDMANAGER_LIST_FAILED = "[android-utils] Failed to run `avdmanager list avd`";
const GETPROP_LINE = /^\[([^\]]+)\]: \[(.*)\]$/;
const runsOnXcode26Runtime = (version: string) => Number(/^iOS (\d+)/.exec(version)?.[1]) <= 26;
const DEFAULT_DISPLAY_SCREENSHOT = `f=$(mktemp -t t3-screenshot) || exit 1
trap 'rm -f "$f"' 0
xcrun simctl io "$1" screenshot --type=png "$f" >/dev/null && base64 -i "$f"`;

const HubDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  platform: Schema.Literals(["ios", "android"]),
  booted: Schema.Boolean,
  physical: Schema.Boolean,
});
const HubDeviceList = Schema.Struct({
  simulators: Schema.Array(HubDevice),
  emulators: Schema.Array(HubDevice),
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String, error: Schema.optional(Schema.String) })),
  ),
});
const HubActionResult = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.optional(Schema.String),
  serial: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String, error: Schema.optional(Schema.String) })),
  ),
});

// Hub diagnostics can carry a whole stderr dump.
const boundDiagnostics = (text: string) =>
  text.length > 2_000 ? `${text.slice(0, 1_999)}…` : text;

// The hub's `error` is a util.inspect of Node's exec error; the stack and the
// inspected fields follow the first frame, so keep the lines before it.
const errorHead = (error: string) => {
  const lines = error.split(/\r?\n/);
  const firstFrame = lines.findIndex((line) => /^\s+at /.test(line));
  return (firstFrame === -1 ? lines : lines.slice(0, firstFrame))
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
};

const vendorPrefix = (platform: DevicePlatform) =>
  platform === "ios" ? "/vendor/serve-sim" : "/vendor/serve-emu";

/** Device operations for a host that runs expo-device-hub at `origin`. */
export const makeDeviceHubOperations = (options: {
  readonly hostId: DeviceHostId;
  readonly origin: string;
  readonly token?: string | undefined;
  readonly http: HttpClient.HttpClient;
  readonly run: DeviceHostReady["run"];
  readonly platformAvailable: (platform: DevicePlatform) => Effect.Effect<boolean>;
  /** Gates listing AVDs, which the hub does not report until they boot. Phones need only adb. */
  readonly avdsAvailable?: Effect.Effect<boolean>;
  /** On a Windows host, the PowerShell that lists its processes; taskkill ends them. */
  readonly windowsPowerShell?: string | undefined;
}): DeviceOperations => {
  const { hostId, origin, run } = options;
  const { token } = options;
  const httpClient = (
    token === undefined
      ? options.http
      : options.http.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)))
  ).pipe(HttpClient.withScope);

  const fetchJson = Effect.fn("DeviceHubOperations.fetchJson")(function* <A, I>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, I>,
  ) {
    return yield* httpClient
      .execute(request)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
        Effect.scoped,
      );
  });

  const hubJson = <A, I>(
    request: HttpClientRequest.HttpClientRequest,
    schema: Schema.Codec<A, I>,
    operation: string,
    timeout: Duration.Input = Duration.seconds(15),
  ) =>
    fetchJson(request, schema).pipe(
      Effect.timeout(timeout),
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation, reason: "request_failed", cause }),
      ),
    );

  const postJson = (path: string, body: Record<string, string>, operation: string) =>
    HttpClientRequest.post(`${origin}${path}`).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation, reason: "invalid_payload", cause }),
      ),
    );

  // Booting alone does not attach a serve-sim helper; the grid start does both
  // and is idempotent for a booted simulator.
  const attachIosStream = (udid: string, operation: string) =>
    postJson(`${vendorPrefix("ios")}/grid/api/start`, { udid }, operation).pipe(
      Effect.flatMap((request) => hubJson(request, HubActionResult, "attach stream", BOOT_TIMEOUT)),
    );

  // Mirrors the hub's own adb discovery for when it skips it.
  const listAdbDevices = Effect.gen(function* () {
    const listed = yield* run("adb", ["devices", "-l"]);
    if (listed.code !== 0) return undefined;
    const serials = listed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim().split(/\s+/))
      .flatMap(([serial, state]) => (serial && state === "device" ? [serial] : []));
    return yield* Effect.forEach(serials, (serial) =>
      Effect.gen(function* () {
        const getprop = yield* run("adb", ["-s", serial, "shell", "getprop"]);
        const props = new Map(
          getprop.stdout.split(/\r?\n/).flatMap((line) => {
            const match = GETPROP_LINE.exec(line.trim());
            return match ? [[match[1]!, match[2]!] as const] : [];
          }),
        );
        const emulator = props.get("ro.kernel.qemu") === "1" || props.get("ro.boot.qemu") === "1";
        const avdName = emulator
          ? (yield* run("adb", ["-s", serial, "emu", "avd", "name"])).stdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .find((line) => line && line !== "OK" && !line.startsWith("KO"))
          : undefined;
        const model = props.get("ro.product.model");
        const manufacturer = props.get("ro.product.manufacturer");
        const release = props.get("ro.build.version.release");
        return {
          id: serial,
          name: emulator
            ? (avdName ?? serial)
            : model
              ? [manufacturer, model].filter(Boolean).join(" ")
              : serial,
          platform: "android",
          version: release
            ? `Android ${/^\d+$/.test(release) ? `${release}.0` : release}`
            : "Android",
          booted: true,
          physical: !emulator,
        } satisfies HostDevice;
      }),
    );
  });

  const list: DeviceOperations["list"] = Effect.gen(function* () {
    const listed = yield* fetchJson(
      HttpClientRequest.get(`${origin}/api/devices`),
      HubDeviceList,
    ).pipe(
      Effect.mapError(
        (cause) => new DeviceOperationError({ operation: "list", reason: "request_failed", cause }),
      ),
      Effect.timeoutOption(Duration.seconds(LIST_TIMEOUT_SECONDS)),
    );
    if (Option.isNone(listed)) {
      return {
        devices: [],
        detail: `The device hub did not answer within ${LIST_TIMEOUT_SECONDS} seconds.`,
        incompletePlatforms: yield* Effect.filter(["ios", "android"] as const, (platform) =>
          options.platformAvailable(platform),
        ),
      };
    }
    const hubList = listed.value;
    const devices: Array<HostDevice> = [...hubList.simulators, ...hubList.emulators];
    const androidAvailable = yield* options.platformAvailable("android");
    const avdsAvailable =
      androidAvailable && (yield* options.avdsAvailable ?? Effect.succeed(true));
    const warnings = hubList.errors?.filter(
      (error) =>
        // The host summary already explains a missing Android SDK; the hub's failed probes are noise.
        !(!androidAvailable && error.message.startsWith("[android-utils] ")) &&
        // Without emulator tooling, avdmanager is expected to be missing.
        !(!avdsAvailable && error.message.startsWith(AVDMANAGER_LIST_FAILED)) &&
        // CoreSimulator can retain deleted devices; their optional usage timestamps are absent.
        !(
          error.message.startsWith("[apple-utils] Failed to read CoreSimulator plist at ") &&
          /\/CoreSimulator\/Devices\/[^/]+\/device\.plist:$/.test(error.message) &&
          /(?:^Error:\s*ENOENT:|\bcode:\s*['"]ENOENT['"])/.test(error.error ?? "")
        ),
    );
    const details =
      warnings?.map((error) => {
        const head = errorHead(error.error ?? "");
        return boundDiagnostics(head ? `${error.message} ${head}` : error.message);
      }) ?? [];
    let androidDiscoveryIncomplete = false;
    if (androidAvailable) {
      if (hubList.errors?.some((error) => error.message.startsWith(AVDMANAGER_LIST_FAILED))) {
        const adbDevices = yield* listAdbDevices;
        if (adbDevices === undefined) {
          androidDiscoveryIncomplete = true;
          details.push("Could not list Android devices (adb devices -l).");
        } else {
          devices.push(...adbDevices);
        }
      }
    }
    if (avdsAvailable) {
      const avds = yield* run("emulator", ["-list-avds"]);
      // Discovered devices stay listed; the AVDs that could not be listed are a warning.
      if (avds.code !== 0) {
        androidDiscoveryIncomplete = true;
        details.push(
          `Could not list Android virtual devices (emulator -list-avds, exit code ${avds.code}). Discovered devices remain available.`,
        );
      }
      for (const name of (avds.code === 0 ? avds.stdout : "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)) {
        if (!devices.some((device) => device.platform === "android" && device.name === name)) {
          devices.push({
            id: name,
            name,
            platform: "android",
            version: "Android",
            booted: false,
            physical: false,
          });
        }
      }
    }
    const simulatorsUnlisted =
      hubList.simulators.length === 0 &&
      (hubList.errors ?? []).some((error) => SIMULATOR_LIST_FAILED.test(error.message));
    return {
      devices,
      detail: details.join("\n") || undefined,
      androidDiscoveryIncomplete,
      ...(simulatorsUnlisted ? { incompletePlatforms: ["ios"] as const } : {}),
    };
  }).pipe(Effect.withSpan("DeviceHubOperations.list"));

  const boot: DeviceOperations["boot"] = Effect.fn("DeviceHubOperations.boot")(function* (device) {
    const result = yield* postJson(
      "/api/devices/boot",
      { platform: device.platform, id: device.id, name: device.name },
      "boot",
    ).pipe(Effect.flatMap((request) => hubJson(request, HubActionResult, "boot", BOOT_TIMEOUT)));
    if (!result.ok) {
      // Keep the hub's launch command and nested failure available to agents for recovery.
      const diagnostics = [
        result.error,
        ...(result.errors ?? []).flatMap((error) => [error.message, error.error]),
      ]
        .filter((text) => text?.trim())
        .join("\n\n");
      return yield* new DeviceBootError({
        hostId,
        deviceId: device.id,
        reason: /insufficient.*(?:disk|space)|not enough.*(?:disk|space)|no space left/i.test(
          diagnostics,
        )
          ? "disk_space"
          : /timed? out|timeout/i.test(diagnostics)
            ? "timeout"
            : "launch_failed",
        ...(diagnostics ? { diagnostics: boundDiagnostics(diagnostics) } : {}),
        cause: result,
      });
    }
    if (device.platform === "ios") yield* attachIosStream(device.id, "boot");
    return result.serial ?? result.id ?? device.id;
  });

  const attach: DeviceOperations["attach"] = (device) =>
    device.platform === "ios"
      ? attachIosStream(device.id, "open").pipe(Effect.asVoid)
      : Effect.void;

  // The hub rejects a shutdown once `adb emu kill` has no serial left, as on a retry after an
  // exit that outlasted the request. Like the hub, count an emulator as off once adb no longer
  // lists its serial in any state.
  const emulatorExited = (serial: string) =>
    /^emulator-\d+$/.test(serial)
      ? run("adb", ["devices"], { timeoutMs: Duration.toMillis(ADB_DEVICES_TIMEOUT) }).pipe(
          Effect.map(
            ({ code, stdout }) =>
              code === 0 &&
              !stdout.split(/\r?\n/).some((line) => line.trim().split(/\s+/)[0] === serial),
          ),
          Effect.orElseSucceed(() => false),
        )
      : Effect.succeed(false);

  const shutdown: DeviceOperations["shutdown"] = Effect.fn("DeviceHubOperations.shutdown")(
    function* (device) {
      const postShutdown = (path: string, body: Record<string, string>, timeout?: Duration.Input) =>
        postJson(path, body, "shutdown").pipe(
          Effect.flatMap((request) => hubJson(request, HubActionResult, "shutdown", timeout)),
          Effect.flatMap((result) =>
            result.ok
              ? Effect.void
              : Effect.fail(
                  new DeviceOperationError({
                    operation: "shutdown",
                    reason: "hub_rejected",
                    cause: result,
                  }),
                ),
          ),
        );
      // serve-sim's shutdown closes its in-process capture session before it
      // runs `simctl shutdown`; the hub's generic shutdown can leave that
      // session cached across a reboot. serve-sim runs simctl bare, though, so
      // a simulator that is already off fails there.
      yield* device.platform === "ios"
        ? postShutdown(`${vendorPrefix("ios")}/grid/api/shutdown`, { udid: device.id }).pipe(
            Effect.catch((cause) =>
              list.pipe(
                Effect.flatMap(({ devices }) =>
                  devices.find((candidate) => candidate.id === device.id)?.booted === false
                    ? Effect.logInfo("iOS simulator was already shut down", { deviceId: device.id })
                    : Effect.fail(cause),
                ),
              ),
            ),
          )
        : postShutdown(
            "/api/devices/shutdown",
            { platform: device.platform, id: device.id },
            ANDROID_SHUTDOWN_TIMEOUT,
          ).pipe(
            Effect.catch((cause) =>
              emulatorExited(device.id).pipe(
                Effect.flatMap((exited) =>
                  exited
                    ? Effect.logInfo("Android emulator has exited", {
                        deviceId: device.id,
                      })
                    : Effect.fail(cause),
                ),
              ),
            ),
          );
    },
  );

  const defaultDisplayScreenshot = Effect.fn("DeviceHubOperations.defaultDisplayScreenshot")(
    function* (udid: string) {
      const capture = yield* run("sh", ["-c", DEFAULT_DISPLAY_SCREENSHOT, "sh", udid], {
        timeoutMs: Duration.toMillis(SCREENSHOT_TIMEOUT),
        maxOutputBytes: 64 * 1024 * 1024,
      });
      if (capture.code !== 0) {
        return yield* new DeviceOperationError({
          operation: "screenshot",
          reason: "command_failed",
          exitCode: capture.code,
          cause: capture.stderr.trim(),
        });
      }
      return new Uint8Array(Buffer.from(capture.stdout, "base64"));
    },
  );

  const screenshot: DeviceOperations["screenshot"] = (device) =>
    httpClient
      .execute(
        HttpClientRequest.post(
          `${origin}${vendorPrefix(device.platform)}/api/screenshot?device=${encodeURIComponent(device.id)}`,
        ),
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.arrayBuffer),
        Effect.map((buffer) => new Uint8Array(buffer)),
        Effect.scoped,
        Effect.timeout(SCREENSHOT_TIMEOUT),
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({
              operation: "screenshot",
              reason:
                HttpClientError.isHttpClientError(cause) && cause.reason._tag === "StatusCodeError"
                  ? "hub_rejected"
                  : "request_failed",
              cause,
            }),
        ),
        Effect.catchIf(
          (error) =>
            device.platform === "ios" &&
            runsOnXcode26Runtime(device.version) &&
            error.reason === "hub_rejected",
          () => defaultDisplayScreenshot(device.id),
        ),
        Effect.withSpan("DeviceHubOperations.screenshot"),
      );

  const processFailure = (operation: string, cause: unknown, exitCode?: number) =>
    new DeviceOperationError({
      operation,
      reason: "command_failed",
      ...(exitCode === undefined ? {} : { exitCode }),
      cause,
    });

  const { windowsPowerShell } = options;
  const listProcesses = (
    windowsPowerShell !== undefined
      ? run(
          windowsPowerShell,
          ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_EMULATOR_SCRIPT],
          { timeoutMs: PROCESS_LIST_TIMEOUT_MS, maxOutputBytes: PROCESS_TABLE_BYTES },
        ).pipe(
          Effect.map((result) => ({ ...result, rows: parseWindowsProcessTable(result.stdout) })),
        )
      : run("ps", PS_ARGS, {
          timeoutMs: PROCESS_LIST_TIMEOUT_MS,
          maxOutputBytes: PROCESS_TABLE_BYTES,
        }).pipe(Effect.map((result) => ({ ...result, rows: parsePsTable(result.stdout) })))
  ).pipe(
    Effect.flatMap((result) =>
      result.code === 0
        ? Effect.succeed(result.rows)
        : Effect.fail(processFailure("list device processes", result.stderr, result.code)),
    ),
  );

  const kill = (pids: ReadonlyArray<number>) =>
    pids.length === 0
      ? Effect.void
      : (windowsPowerShell !== undefined
          ? run("taskkill", ["/F", "/T", ...pids.flatMap((pid) => ["/PID", String(pid)])])
          : run("kill", ["-9", ...pids.map(String)])
        ).pipe(
          Effect.flatMap((result) =>
            // kill exits 1 when some pids already exited, which is the outcome wanted.
            result.code === 0 || result.code === 1
              ? Effect.void
              : Effect.fail(processFailure("kill device processes", result.stderr, result.code)),
          ),
        );

  const reapOrphans: Effect.Effect<number, DeviceOperationError> =
    windowsPowerShell !== undefined
      ? Effect.succeed(0)
      : Effect.gen(function* () {
          const orphans = orphanedSimulatorProcesses(yield* listProcesses);
          yield* kill(orphans);
          if (orphans.length > 0)
            yield* Effect.logInfo("Reaped orphaned simulator runtime processes", {
              hostId,
              count: orphans.length,
            });
          return orphans.length;
        }).pipe(Effect.withSpan("DeviceHubOperations.reapOrphans"));

  const ensureStopped: NonNullable<DeviceOperations["ensureStopped"]> = Effect.fn(
    "DeviceHubOperations.ensureStopped",
  )(function* (device, graceMs) {
    // The deadline counts listing time too, which on a thrashing host can be most of it.
    const deadline = (yield* Clock.currentTimeMillis) + graceMs;
    let rows = yield* listProcesses;
    let roots = deviceRoots(rows, device);
    while (roots.length > 0 && (yield* Clock.currentTimeMillis) < deadline) {
      yield* Effect.sleep(POLL_INTERVAL);
      rows = yield* listProcesses;
      roots = deviceRoots(rows, device);
    }
    if (device.platform === "android" && roots.length > 1)
      return yield* processFailure(
        "force shutdown",
        `${roots.length} emulators match ${device.id}, so none was stopped. Stop it with adb -s ${device.id} emu kill.`,
      );
    let killed = 0;
    if (roots.length > 0) {
      const tree = windowsPowerShell !== undefined ? roots : deviceProcessTree(rows, roots);
      yield* Effect.logWarning("Device did not stop; killing its processes", {
        hostId,
        deviceId: device.id,
        processes: tree.length,
      });
      yield* kill(tree);
      killed = tree.length;
      const survivors = yield* listProcesses.pipe(
        Effect.map((latest) => deviceRoots(latest, device)),
        Effect.repeat({
          until: (left) => left.length === 0,
          schedule: Schedule.spaced(POLL_INTERVAL),
        }),
        Effect.timeoutOption(KILL_CONFIRM_TIMEOUT),
      );
      if (Option.isNone(survivors) || survivors.value.length > 0)
        return yield* processFailure(
          "force shutdown",
          `The device's processes kept running after they were killed.`,
        );
    }
    if (device.platform === "ios") yield* reapOrphans;
    else if (/^emulator-\d+$/.test(device.id)) {
      // adb drops the serial once the emulator's console is gone; the hub uses the same test.
      const exited = yield* emulatorExited(device.id).pipe(
        killed > 0
          ? (effect) =>
              effect.pipe(
                Effect.repeat({ until: (done) => done, schedule: Schedule.spaced(POLL_INTERVAL) }),
                Effect.timeoutOption(ANDROID_SHUTDOWN_TIMEOUT),
                Effect.map(Option.getOrElse(() => false)),
              )
          : (effect) => effect,
      );
      if (!exited) return yield* processFailure("force shutdown", `adb still lists ${device.id}.`);
    }
    return { killed };
  });

  const create: NonNullable<DeviceOperations["create"]> = Effect.fn("DeviceHubOperations.create")(
    function* (input) {
      if (input.platform === "android") {
        if (!input.runtime)
          return yield* processFailure(
            "create device",
            'Creating an Android virtual device needs create.runtime: an installed system image, such as "system-images;android-37;google_apis_playstore;x86_64".',
          );
        // AVD names allow only these characters and must be unique, unlike simulator names.
        const stamp = (yield* Clock.currentTimeMillis).toString(36);
        const name = `${input.name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "")}_${stamp}`;
        const result = yield* run(
          "avdmanager",
          ["create", "avd", "-n", name, "-k", input.runtime, "-d", input.model],
          { timeoutMs: 120_000, stdin: "no\n" },
        );
        if (result.code !== 0)
          return yield* processFailure(
            "create device",
            boundDiagnostics(result.stderr.trim() || result.stdout.trim()),
            result.code,
          );
        return name;
      }
      const result = yield* run(
        "xcrun",
        ["simctl", "create", input.name, input.model, ...(input.runtime ? [input.runtime] : [])],
        { timeoutMs: 120_000 },
      );
      const udid = /[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}/i.exec(result.stdout)?.[0];
      if (result.code !== 0 || !udid)
        return yield* processFailure(
          "create device",
          boundDiagnostics(result.stderr.trim() || result.stdout.trim()),
          result.code,
        );
      return udid.toUpperCase();
    },
  );

  const remove: NonNullable<DeviceOperations["remove"]> = Effect.fn("DeviceHubOperations.remove")(
    function* (device) {
      const result =
        device.platform === "ios"
          ? yield* run("xcrun", ["simctl", "delete", device.id], { timeoutMs: 120_000 })
          : yield* run("avdmanager", ["delete", "avd", "-n", device.id], { timeoutMs: 120_000 });
      // simctl reports a device that is already gone as an invalid device.
      if (
        result.code !== 0 &&
        !/Invalid device|could not be found|does not exist/i.test(result.stderr)
      )
        return yield* processFailure(
          "delete device",
          boundDiagnostics(result.stderr.trim()),
          result.code,
        );
    },
  );

  const instance: NonNullable<DeviceOperations["instance"]> = (device) =>
    listProcesses.pipe(
      Effect.map((rows) => {
        const roots = deviceRoots(rows, device);
        return roots.length === 1 ? String(roots[0]) : null;
      }),
    );

  return {
    list,
    boot,
    attach,
    shutdown,
    screenshot,
    ensureStopped,
    reapOrphans,
    create,
    remove,
    instance,
  };
};
