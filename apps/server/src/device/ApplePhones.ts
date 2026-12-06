import {
  type DeviceHostId,
  DeviceOperationError,
  DevicePlatformUnavailableError,
} from "@t3tools/contracts";
import type * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { applePhoneBridgeScript } from "./applePhoneBridge.ts";
import APPLE_PHONE_TOOL from "./applePhoneToolVersions.json" with { type: "json" };
import type { DeviceHostReady, HostDevice, HubUpstream } from "./DeviceHost.ts";

export const APPLE_PHONE_TOOL_VERSION = APPLE_PHONE_TOOL.version;

const FIRST_STREAMING_IOS = 27;
const LIST_TIMEOUT = Duration.seconds(20);
const LIST_MAX_BYTES = 16 * 1024 * 1024;
const SCREENSHOT_TIMEOUT = Duration.seconds(20);
const INSTALL_TIMEOUT = Duration.minutes(10);
const READY_TIMEOUT = Duration.seconds(90);

const LIST_PHONES = `f=$(mktemp -t t3-phones) || exit 1
trap 'rm -f "$f"' 0
xcrun devicectl list devices --json-output "$f" >/dev/null 2>&1 && cat "$f"`;

const CAPTURE_PHONE = `d=$(mktemp -d -t t3-phone) || exit 1
trap 'rm -rf "$d"' 0
xcrun devicectl device capture screenshot --device "$1" --destination "$d/screen.png" >/dev/null && base64 -i "$d/screen.png"`;

const INSTALL_BRIDGE = `set -e
root=\${1:-"$HOME/.t3/device/tools/pymobiledevice3@$2"}
parent=$(dirname "$root")
mkdir -p "$parent"
if [ ! -f "$root/.install-complete" ]; then
  staging=$(mktemp -d "$parent/.install-XXXXXX")
  trap 'rm -rf "$staging"' 0
  printf '%s\\n' "$4" > "$staging/constraints.txt"
  xcrun python3 -m venv "$staging/venv" >&2
  "$staging/venv/bin/python" -m pip install --quiet --no-input --disable-pip-version-check -c "$staging/constraints.txt" "pymobiledevice3==$2" >&2
  printf %s "$2" > "$staging/.install-complete"
  if [ ! -f "$root/.install-complete" ]; then
    rm -rf "$root"
    mv "$staging" "$root"
  fi
fi
bridge="$root/bridge-$3.py"
cat > "$bridge.$$"
mv "$bridge.$$" "$bridge"
printf %s "$root"`;

const DeviceCtlList = Schema.Struct({
  result: Schema.Struct({
    devices: Schema.Array(
      Schema.Struct({
        connectionProperties: Schema.Struct({
          pairingState: Schema.optional(Schema.String),
          transportType: Schema.optional(Schema.String),
          tunnelState: Schema.optional(Schema.String),
        }),
        deviceProperties: Schema.Struct({
          name: Schema.optional(Schema.String),
          osVersionNumber: Schema.optional(Schema.String),
        }),
        hardwareProperties: Schema.Struct({
          marketingName: Schema.optional(Schema.String),
          platform: Schema.optional(Schema.String),
          reality: Schema.optional(Schema.String),
          udid: Schema.optional(Schema.String),
        }),
      }),
    ),
  }),
});
const decodeDeviceCtlList = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceCtlList));
const BridgeReport = Schema.Union([
  Schema.Struct({ ready: Schema.Literal(true) }),
  Schema.Struct({ error: Schema.String }),
]);
const decodeBridgeReport = Schema.decodeUnknownOption(Schema.fromJsonString(BridgeReport));
const encodeBridgeRequest = Schema.encodeSync(
  Schema.fromJsonString(
    Schema.Struct({ udid: Schema.String, port: Schema.Int, token: Schema.String }),
  ),
);

export const isApplePhoneId = (deviceId: string) => /^[0-9A-F]{8}-[0-9A-F]{16}$/i.test(deviceId);

export const listApplePhones = (run: DeviceHostReady["run"]) =>
  run("sh", ["-c", LIST_PHONES], {
    timeoutMs: Duration.toMillis(LIST_TIMEOUT),
    maxOutputBytes: LIST_MAX_BYTES,
  }).pipe(
    Effect.map(({ code, stdout }): ReadonlyArray<HostDevice> => {
      const listed = code === 0 ? decodeDeviceCtlList(stdout) : Option.none();
      if (Option.isNone(listed)) return [];
      return listed.value.result.devices.flatMap(
        ({ connectionProperties, deviceProperties, hardwareProperties }): Array<HostDevice> => {
          const { udid } = hardwareProperties;
          if (
            udid === undefined ||
            !isApplePhoneId(udid) ||
            hardwareProperties.reality !== "physical" ||
            hardwareProperties.platform !== "iOS" ||
            connectionProperties.pairingState !== "paired" ||
            connectionProperties.transportType !== "wired" ||
            connectionProperties.tunnelState === "unavailable"
          )
            return [];
          return [
            {
              id: udid,
              name: deviceProperties.name?.trim() || hardwareProperties.marketingName || udid,
              platform: "ios",
              version: `iOS ${deviceProperties.osVersionNumber ?? ""}`.trim(),
              booted: true,
              physical: true,
            },
          ];
        },
      );
    }),
    Effect.withSpan("ApplePhones.list"),
  );

export const captureApplePhone = (run: DeviceHostReady["run"], udid: string) =>
  run("sh", ["-c", CAPTURE_PHONE, "sh", udid], {
    timeoutMs: Duration.toMillis(SCREENSHOT_TIMEOUT),
    maxOutputBytes: 64 * 1024 * 1024,
  }).pipe(
    Effect.flatMap(({ code, stdout, stderr }) =>
      code === 0
        ? Effect.succeed(new Uint8Array(Buffer.from(stdout, "base64")))
        : Effect.fail(
            new DeviceOperationError({
              operation: "screenshot",
              reason: "command_failed",
              exitCode: code,
              cause: stderr.trim(),
            }),
          ),
    ),
    Effect.withSpan("ApplePhones.capture"),
  );

export interface ApplePhoneBridge {
  readonly child: ChildProcessSpawner.ChildProcessHandle;
  readonly origin: string;
}

export interface ApplePhones {
  readonly attach: (device: HostDevice) => Effect.Effect<void, DevicePlatformUnavailableError>;
  readonly upstream: (
    hubPath: string,
    search: URLSearchParams,
  ) => Effect.Effect<HubUpstream | null | undefined>;
  readonly stop: Effect.Effect<void>;
}

interface RunningBridge {
  readonly origin: string;
  readonly token: string;
  readonly scope: Scope.Closeable;
}

const PHONE_ROUTES = new Set(["stream.avcc", "stream.mjpeg", "config", "health"]);

const phoneRequest = (hubPath: string, search: URLSearchParams) => {
  if (!hubPath.startsWith("/vendor/serve-sim/")) return undefined;
  const helper = /^\/vendor\/serve-sim\/helper\/([^/]+)\/([^/]+)/.exec(hubPath);
  const deviceId = helper?.[1] ?? search.get("device") ?? "";
  if (!isApplePhoneId(deviceId)) return undefined;
  const route = helper
    ? PHONE_ROUTES.has(helper[2]!) && hubPath === helper[0]
      ? helper[2]!
      : null
    : hubPath === "/vendor/serve-sim/helper/ws"
      ? "ws"
      : null;
  return { deviceId, route };
};

export const makeApplePhones = Effect.fn("ApplePhones.make")(function* (options: {
  readonly hostId: DeviceHostId;
  readonly run: DeviceHostReady["run"];
  readonly installDir?: string;
  readonly launch: (
    command: string,
    args: ReadonlyArray<string>,
    stdin: (port: number) => Stream.Stream<Uint8Array>,
  ) => Effect.Effect<
    ApplePhoneBridge,
    PlatformError.PlatformError | NetService.NetError,
    Scope.Scope
  >;
}) {
  const parent = yield* Scope.Scope;
  const bridges = new Map<string, RunningBridge>();
  const attached = new Set<string>();
  const lock = yield* Semaphore.make(1);
  let generation = 0;

  const unavailable = (reason: string) =>
    new DevicePlatformUnavailableError({ hostId: options.hostId, platform: "ios", reason });

  const install = Effect.gen(function* () {
    const hash = yield* Effect.promise(() =>
      globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(applePhoneBridgeScript)),
    );
    const revision = Hex.encode(new Uint8Array(hash)).slice(0, 12);
    const result = yield* options.run(
      "sh",
      [
        "-c",
        INSTALL_BRIDGE,
        "sh",
        options.installDir ?? "",
        APPLE_PHONE_TOOL.version,
        revision,
        APPLE_PHONE_TOOL.constraints.join("\n"),
      ],
      { stdin: applePhoneBridgeScript, timeoutMs: Duration.toMillis(INSTALL_TIMEOUT) },
    );
    if (result.code !== 0)
      return yield* unavailable(
        `Installing iPhone support failed. ${result.stderr.trim().slice(-500)}`,
      );
    const root = result.stdout.trim();
    return { python: `${root}/venv/bin/python`, bridge: `${root}/bridge-${revision}.py` };
  });

  const start = Effect.fn("ApplePhones.start")(function* (udid: string) {
    const startedIn = generation;
    const { python, bridge } = yield* install;
    const token = Hex.encode(globalThis.crypto.getRandomValues(new Uint8Array(24)));
    const scope = yield* Scope.fork(parent);
    return yield* Effect.gen(function* () {
      const { child, origin } = yield* options
        .launch(python, [bridge], (port) =>
          Stream.make(
            new TextEncoder().encode(`${encodeBridgeRequest({ udid, port, token })}\n`),
          ).pipe(Stream.concat(Stream.never)),
        )
        .pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.mapError(() => unavailable("iPhone support could not be started.")),
        );
      const report = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => decodeBridgeReport(line)),
        Stream.filter(Option.isSome),
        Stream.map((line) => line.value),
        Stream.runHead,
        Effect.timeoutOption(READY_TIMEOUT),
        Effect.map(Option.flatten),
        Effect.orElseSucceed(() => Option.none<typeof BridgeReport.Type>()),
      );
      if (Option.isNone(report))
        return yield* unavailable("The device did not start its screen stream.");
      if ("error" in report.value) return yield* unavailable(report.value.error);
      if (startedIn !== generation)
        return yield* unavailable("Device support was turned off while the device was opening.");
      const running: RunningBridge = { origin, token, scope };
      bridges.set(udid, running);
      yield* child.exitCode.pipe(
        Effect.ignore,
        Effect.andThen(
          Effect.suspend(() => {
            if (bridges.get(udid) === running) bridges.delete(udid);
            return Scope.close(scope, Exit.void);
          }),
        ),
        Effect.forkIn(parent),
      );
      return running;
    }).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
  });

  const ensure = (udid: string) =>
    lock.withPermit(
      Effect.suspend(() => {
        const running = bridges.get(udid);
        return running ? Effect.succeed(running) : start(udid);
      }),
    );

  return {
    attach: Effect.fn("ApplePhones.attach")(function* (device) {
      const major = Number(/^iOS (\d+)/.exec(device.version)?.[1]);
      if (major < FIRST_STREAMING_IOS)
        return yield* unavailable(
          `${device.name} runs ${device.version}. Showing a physical iPhone or iPad needs iOS ${FIRST_STREAMING_IOS} or later.`,
        );
      yield* ensure(device.id);
      attached.add(device.id);
    }),
    upstream: (hubPath, search) =>
      Effect.suspend(() => {
        const request = phoneRequest(hubPath, search);
        if (request === undefined) return Effect.undefined;
        const { deviceId, route } = request;
        if (route === null || !attached.has(deviceId)) return Effect.succeed(null);
        return ensure(deviceId).pipe(
          Effect.map(({ origin, token }): HubUpstream => ({
            url: `${origin}/${route}`,
            headers: { authorization: `Bearer ${token}` },
            protocols: [],
          })),
          Effect.catchCause((cause) =>
            Effect.logWarning("Physical iPhone stream is unavailable", {
              cause: Cause.pretty(cause),
            }).pipe(Effect.as(null)),
          ),
        );
      }),
    stop: Effect.suspend(() => {
      generation++;
      const running = [...bridges.values()];
      bridges.clear();
      attached.clear();
      return Effect.forEach(running, ({ scope }) => Scope.close(scope, Exit.void), {
        discard: true,
      });
    }),
  } satisfies ApplePhones;
});
