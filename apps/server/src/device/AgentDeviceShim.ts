import { ensureDeviceDirectory } from "./DeviceDirectory.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNodeExecutable } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

const SHIM_DIR = "device/bin";
const TARGETS_DIR = "device/targets";
const STALE_RUNTIME =
  "This agent-device command is out of date because l4code moved or updated its runtime. Call device_open again for a fresh one.";

const quoteShell = (value: string) => "'" + value.replaceAll("'", "'\"'\"'") + "'";

/** agent-device 0.22.0's flags that take a value, so the launcher can find the command past them. */
const VALUE_FLAGS: ReadonlyArray<string> = [
  "--activity",
  "--all",
  "--android-device-allowlist",
  "--app",
  "--app-url",
  "--appium-version",
  "--artifact",
  "--artifacts-dir",
  "--aws-app-arn",
  "--aws-device-arn",
  "--aws-interaction-mode",
  "--aws-project-arn",
  "--aws-region",
  "-b",
  "--baseline",
  "--bearer-token",
  "--bundle-url",
  "--button",
  "--capture-backend",
  "--config",
  "--count",
  "--crop-on",
  "--custom-network",
  "-d",
  "--daemon-auth-token",
  "--daemon-base-url",
  "--daemon-server-mode",
  "--daemon-transport",
  "--delay-ms",
  "--depth",
  "--device",
  "--device-baseline",
  "--device-mode",
  "--device-orientation",
  "--dsym",
  "--duration-ms",
  "-e",
  "--env",
  "--form",
  "--fps",
  "--from",
  "--geo-location",
  "--header",
  "--hold-ms",
  "--host",
  "--image-tag",
  "--in-app",
  "--include",
  "--interval-ms",
  "--ios-simulator-device-set",
  "--ios-xctest-derived-data-path",
  "--ios-xctest-env-dir",
  "--ios-xctestrun-file",
  "--jitter-px",
  "--keyframes",
  "--kind",
  "--language",
  "--launch-args",
  "--launch-console",
  "--launch-url",
  "--lease-backend",
  "--lease-id",
  "--level",
  "--listen-host",
  "--locale",
  "--max-minutes",
  "--max-passes",
  "--max-steps",
  "--max-usd",
  "--metro-host",
  "--metro-kind",
  "--metro-port",
  "--needs",
  "--network-profile",
  "--on-error",
  "--os",
  "--os-version",
  "--out",
  "--pattern",
  "--pause-ms",
  "--pick",
  "--pixel-density",
  "--pixels",
  "--plan-digest",
  "--platform",
  "--pointer-count",
  "--port",
  "--probe-timeout-ms",
  "--project-root",
  "--provider",
  "--provider-app",
  "--provider-appium-version",
  "--provider-build",
  "--provider-custom-network",
  "--provider-device-orientation",
  "--provider-device-type",
  "--provider-geo-location",
  "--provider-language",
  "--provider-locale",
  "--provider-network-hosts",
  "--provider-network-profile",
  "--provider-os-version",
  "--provider-project",
  "--provider-session",
  "--provider-session-name",
  "--provider-timezone",
  "--proxy-base-url",
  "--public-base-url",
  "--public-origin",
  "--quality",
  "--reason",
  "--record-as",
  "--remote-config",
  "--reporter",
  "--report-junit",
  "--retention-ms",
  "--retries",
  "--run-id",
  "--runtime-file",
  "-s",
  "--scale",
  "--scope",
  "--screen-mask",
  "--search-path",
  "--serial",
  "--session",
  "--session-isolation",
  "--session-lock",
  "--settle-quiet",
  "--shard-all",
  "--shard-split",
  "--startup-timeout-ms",
  "--state-dir",
  "--status-host",
  "--steps",
  "--steps-file",
  "--surface",
  "--system",
  "--target",
  "--target-app",
  "--template",
  "--tenant",
  "--threshold",
  "--timeout",
  "--timezone",
  "--ttl-ms",
  "--udid",
  "--until",
  "--vendor",
  "--wait",
];

// Help gets no bound flags (agent-device reads --config even for help); only args before `--` are flags.
// agent-device 0.21.31 refuses some bound flags per command; connect/disconnect/auth/daemon would
// replace l4code's connection; device status reads this machine's claims. It reports a sandboxed shell and a
// dropped tunnel alike, so check first, at --daemon-base-url if given, as agent-device prefers it.
const launcherSource = (
  node: string,
  entryPath: string,
  boundArgs: ReadonlyArray<string>,
  managed = false,
) =>
  `import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
const entry = ${JSON.stringify(entryPath)};
const bound = ${JSON.stringify(boundArgs)};
const refused = new Map([["cdp", ["--platform", "--udid", "--config", "--session"]], ["connection", ["--platform", "--udid"]]]);
const managed = ["connect", "disconnect", "auth", "daemon"];
const args = process.argv.slice(2);
const end = args.indexOf("--");
const options = end < 0 ? args : args.slice(0, end);
const valued = new Set(${JSON.stringify(VALUE_FLAGS)});
let name = "";
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--") { name = args[index + 1] ?? ""; break; }
  if (!arg.startsWith("-")) { name = arg; break; }
  if (!arg.includes("=") && valued.has(arg)) index++;
}
const informational = args.length === 0 || ["help", "--help", "-h", "--version", "version"].includes(args[0]) || options.includes("--help") || options.includes("-h");
if (!informational && managed.includes(name)) {
  console.error("l4code manages this command's connection to the device, so \`" + name + "\` is not available through it.");
  process.exit(1);
}
if (!informational && name === "device") {
  console.error("\`device status\` reads this machine's device claims, not those on the device's host, so it is not available through this command. Quote the DEVICE_IN_USE error instead.");
  process.exit(1);
}
if (${managed} && !informational) {
  for (const [index, arg] of options.entries()) {
    const [flag] = arg.split("=");
    if (!["--platform","--serial","--udid","--config","--session","--daemon-base-url"].includes(flag)) continue;
    const at = bound.indexOf(flag);
    const value = flag === arg ? options[index + 1] : arg.slice(flag.length + 1);
    if (at < 0 || bound[at + 1] !== value) {
      console.error("Choose another device with device_open before changing targets.");
      process.exit(1);
    }
  }
}
const skip = refused.get(name) ?? [];
if (!informational) for (let index = 0; index + 1 < bound.length; index += 2) if (!skip.includes(bound[index]) && !options.some(arg => arg === bound[index] || arg.startsWith(bound[index] + "="))) options.push(bound[index], bound[index + 1]);
const command = end < 0 ? options : [...options, ...args.slice(end)];
const hasValue = flag => { const index = options.indexOf(flag); return options.some(arg => arg.startsWith(flag + "=") && arg.length > flag.length + 1) || (index >= 0 && !!options[index + 1] && !options[index + 1].startsWith("--")); };
if (!informational && !skip.includes("--session") && !(hasValue("--config") && hasValue("--session"))) {
  console.error("Call device_open first and run the agent-device command it returns.");
  process.exit(1);
}
if (!existsSync(entry)) {
  console.error(${JSON.stringify(STALE_RUNTIME)});
  process.exit(1);
}
const valueOf = flag => { const inline = options.find(arg => arg.startsWith(flag + "=")); if (inline) return inline.slice(flag.length + 1); const index = options.indexOf(flag); return index >= 0 ? options[index + 1] : undefined; };
const endpoint = () => { try { const url = new URL(valueOf("--daemon-base-url") ?? JSON.parse(readFileSync(valueOf("--config"), "utf8")).daemonBaseUrl); return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.port ? url : undefined; } catch { return undefined; } };
const local = informational || refused.has(name) ? undefined : endpoint();
if (local) {
  const failure = await new Promise(resolve => {
    const socket = connect({ host: local.hostname.replace(/^\\[|\\]$/g, ""), port: Number(local.port) });
    socket.setTimeout(3000, () => { socket.destroy(); resolve("ETIMEDOUT"); });
    socket.once("connect", () => { socket.destroy(); resolve(undefined); });
    socket.once("error", error => resolve(error.code ?? "ERROR"));
  });
  if (failure === "EPERM" || failure === "EACCES") {
    console.error("This shell cannot reach l4code's device connection at " + local.host + " (connect " + failure + "): a network sandbox is blocking localhost. Run this command again with network access, outside the sandbox.");
    process.exit(1);
  }
  if (failure) {
    console.error("l4code's device connection at " + local.host + " is not reachable from this shell (connect " + failure + "). Call device_open again to reconnect; if that succeeds and this repeats, this shell runs in a network sandbox, so run the command with network access, outside the sandbox.");
    process.exit(1);
  }
}
const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
delete env.AGENT_DEVICE_DAEMON_BASE_URL;
delete env.AGENT_DEVICE_DAEMON_AUTH_TOKEN;
delete env.AGENT_DEVICE_CONFIG;
const track = bound.length > 0 && !informational;
const recording = new URL("./recording", import.meta.url);
const shared = ${managed} && track;
const boundary = new URL("./device-state", import.meta.url);
const retired = new URL("./retired", import.meta.url);
const using = new URL("./using-device", import.meta.url);
let prior;
if (shared) {
  try { mkdirSync(using); } catch {
    console.error("The device is busy or was released. Call device_open again after the current action.");
    process.exit(1);
  }
  process.on("exit", () => { try { rmSync(using, { recursive: true, force: true }); } catch {} });
  if (name !== "close" && existsSync(retired)) {
    console.error("This inspection ended. Call device_open again.");
    process.exit(1);
  }
  prior = readFileSync(boundary, "utf8");
  if (prior === "closed") prior = "reopen";
  const inspect = ["screenshot","snapshot"].includes(name);
  if (!["open","apps","close","install","install-from-source"].includes(name) &&
      (prior === "reopen" || (["inspect","inspect-link"].includes(prior) && !inspect))) {
    console.error("Device use changed. Run open <app> and inspect a fresh snapshot before input.");
    process.exit(1);
  }
  if (!["inspect","inspect-link", "reopen"].includes(prior)) writeFileSync(boundary, "active");
}
const mark = () => {
  if (track) try { writeFileSync(new URL("./last-use", import.meta.url), ""); } catch {}
};
mark();
const heartbeat = track ? setInterval(mark, 30000).unref() : undefined;
const child = spawn(${JSON.stringify(node)}, [entry, ...command], { stdio: "inherit", env });
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", code => {
  clearInterval(heartbeat);
  mark();
  if (track && code === 0 && name === "record") {
    const operation = args[args.indexOf(name) + 1];
    try {
      if (operation === "start") writeFileSync(recording, "");
      if (operation === "stop") rmSync(recording, { force: true });
    } catch {}
  }
  if (shared && code === 0) {
    if (name === "close") writeFileSync(boundary, "closed");
    else if (name === "open" && prior !== "active") {
      const link = args.some(arg => arg.includes("://"));
      const inspect = ["reopen","inspect","inspect-link"].includes(prior);
      writeFileSync(boundary, link ? (inspect ? "inspect-link" : "active") : (inspect ? "inspect" : "opened"));
    }
    else if (["snapshot","screenshot"].includes(name) && ["new","inspect","opened","ready"].includes(prior)) writeFileSync(boundary, "ready");
    else if (["install","install-from-source"].includes(name) && ["inspect","inspect-link"].includes(prior)) writeFileSync(boundary, "reopen");
    else if ((prior === "inspect-link" && ["snapshot","screenshot"].includes(name)) || !["reopen","inspect","inspect-link"].includes(prior)) writeFileSync(boundary, "active");
  }
  process.exitCode = code ?? 1;
});
`;

export const launcherInUse = Effect.fn("AgentDeviceShim.launcherInUse")(function* (
  launcher: string,
  since: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.dirname(launcher);
  if (yield* fs.exists(path.join(dir, "recording"))) return true;
  return yield* usedSince(dir, since);
});

const usedSince = Effect.fn("AgentDeviceShim.usedSince")(function* (dir: string, since: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const last = yield* fs.stat(path.join(dir, "last-use")).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed(null),
    ),
  );
  return last !== null && Option.exists(last.mtime, (time) => time.getTime() >= since);
});

export const retireAtDeviceBoundary = Effect.fn("AgentDeviceShim.retireAtDeviceBoundary")(
  function* (launcher: string, since: number | null) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.dirname(launcher);
    const lock = path.join(dir, "using-device");
    return yield* Effect.acquireUseRelease(
      fs.makeDirectory(lock),
      () =>
        Effect.gen(function* () {
          if (yield* fs.exists(path.join(dir, "recording"))) return false;
          if (since !== null) {
            const current = yield* fs.readFileString(path.join(dir, "device-state"));
            if (current !== "ready" && current !== "closed") return false;
            if (yield* usedSince(dir, since)) return "recent" as const;
          }
          yield* fs.writeFileString(path.join(dir, "retired"), "");
          return true;
        }),
      () => fs.remove(lock, { force: true, recursive: true }).pipe(Effect.ignore),
    ).pipe(Effect.orElseSucceed(() => false));
  },
);

/** Writes a launcher into `dir` and returns the executable agents run. */
const writeLauncher = Effect.fn("AgentDeviceShim.writeLauncher")(function* (input: {
  readonly stateDir: string;
  readonly dir: string;
  readonly entryPath: string;
  readonly boundArgs: ReadonlyArray<string>;
  readonly managed?: boolean;
  readonly revalidate?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const node = yield* resolveNodeExecutable("Device automation");
  yield* ensureDeviceDirectory(input.stateDir, input.dir);
  if (input.managed) {
    const state = path.join(input.dir, "device-state");
    const retired = path.join(input.dir, "retired");
    if (yield* fs.exists(retired)) {
      yield* fs.writeFileString(state, "reopen");
      yield* fs.remove(retired, { force: true });
    } else if (!(yield* fs.exists(state)))
      yield* fs.writeFileString(state, input.revalidate ? "reopen" : "new");
  }
  const launcherPath = path.join(input.dir, "agent-device-launcher.mjs");
  yield* fs.writeFileString(
    launcherPath,
    launcherSource(node, input.entryPath, input.boundArgs, input.managed),
  );
  if (platform === "win32") {
    const script = `@echo off\r\nsetlocal EnableExtensions DisableDelayedExpansion\r\nif not exist "${node}" (echo ${STALE_RUNTIME} 1>&2 & exit /b 1)\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${node}" "${launcherPath}" %*\r\n`;
    const scriptPath = path.join(input.dir, "agent-device.cmd");
    yield* fs.writeFileString(scriptPath, script);
    return scriptPath;
  }
  const script = `#!/bin/sh\n[ -x ${quoteShell(node)} ] || { echo ${quoteShell(STALE_RUNTIME)} >&2; exit 1; }\nexport ELECTRON_RUN_AS_NODE=1\nexec ${quoteShell(node)} ${quoteShell(launcherPath)} "$@"\n`;
  const scriptPath = path.join(input.dir, "agent-device");
  yield* fs.writeFileString(scriptPath, script);
  yield* fs.chmod(scriptPath, 0o755);
  return scriptPath;
});

/** The unbound launcher: every call needs the device's target flags. */
export const ensureAgentDeviceShim = Effect.fn("AgentDeviceShim.ensure")(function* (input: {
  readonly entryPath: string;
  readonly stateDir: string;
}) {
  const path = yield* Path.Path;
  const shimDir = path.join(input.stateDir, SHIM_DIR);
  yield* writeLauncher({
    stateDir: input.stateDir,
    dir: shimDir,
    entryPath: input.entryPath,
    boundArgs: [],
  });
  return shimDir;
});

/**
 * A launcher for one agent-device session with its target flags built in, so
 * agents pass none, and a shell that does not word-split a variable cannot mangle them.
 */
export const bindAgentDeviceLauncher = Effect.fn("AgentDeviceShim.bind")(function* (input: {
  readonly entryPath: string;
  readonly stateDir: string;
  readonly session: string;
  readonly targetArgs: ReadonlyArray<string>;
  readonly managed?: boolean;
  readonly revalidate?: boolean;
}) {
  const path = yield* Path.Path;
  return yield* writeLauncher({
    stateDir: input.stateDir,
    dir: path.join(input.stateDir, TARGETS_DIR, input.session),
    entryPath: input.entryPath,
    boundArgs: input.targetArgs,
    managed: input.managed === true,
    revalidate: input.revalidate === true,
  });
});

/** Removes the bound launchers of agent-device sessions not in `live`. */
export const pruneAgentDeviceLaunchers = Effect.fn("AgentDeviceShim.prune")(function* (input: {
  readonly stateDir: string;
  readonly live: ReadonlySet<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(input.stateDir, TARGETS_DIR);
  const sessions = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
  yield* Effect.forEach(
    sessions.filter((session) => !input.live.has(session)),
    (session) => fs.remove(path.join(dir, session), { recursive: true, force: true }),
    { discard: true },
  ).pipe(Effect.ignore);
});

export type AgentDeviceCloseOutcome = "closed" | "no-session" | "failed" | "timed-out";

/** What a launcher's `close` did; only a failure or timeout can leave the device claimed. */
export const agentDeviceCloseOutcome = (result: {
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
}): AgentDeviceCloseOutcome =>
  result.timedOut
    ? "timed-out"
    : result.code === 0
      ? "closed"
      : result.stderr.includes("SESSION_NOT_FOUND")
        ? "no-session"
        : "failed";
