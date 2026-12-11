import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import {
  escapeDesktopEntryExecTarget,
  escapeDesktopEntryString,
} from "./DesktopLinuxUrlHandler.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logWarning } = makeComponentLogger("desktop-login-item");

export const OPENED_AT_LOGIN_ARG = "--opened-at-login";

const OWN_ENTRY_MARKER = "X-T3Code-OpenAtLogin=true";

export class DesktopLoginItemError extends Schema.TaggedError<DesktopLoginItemError>()(
  "DesktopLoginItemError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not change whether T3 Code opens at login.";
  }
}

export class DesktopLoginItem extends Context.Service<
  DesktopLoginItem,
  {
    readonly supported: boolean;
    readonly setOpenAtLogin: (enabled: boolean) => Effect.Effect<void, DesktopLoginItemError>;
    /** Points this app's own Linux autostart entry at the current install, which an update may move. */
    readonly refresh: Effect.Effect<void>;
    readonly openedAtLogin: Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/app/DesktopLoginItem") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const fs = yield* FileSystem.FileSystem;
  const executablePath = yield* HostProcess.ExecutablePath;
  const args = yield* HostProcess.Arguments;

  const launcherPath = Option.getOrUndefined(environment.desktopLauncherPath);
  const supported = environment.isPackaged || launcherPath !== undefined;
  const entryPath = environment.path.join(
    environment.linuxAutostartDir,
    environment.linuxDesktopEntryName,
  );
  const execTarget =
    launcherPath ?? Option.getOrUndefined(environment.appImagePath) ?? executablePath;
  const entry = [
    "[Desktop Entry]",
    "Type=Application",
    `Name=${escapeDesktopEntryString(environment.displayName)}`,
    `Exec=${escapeDesktopEntryExecTarget(execTarget)} ${OPENED_AT_LOGIN_ARG}`,
    `Icon=${environment.linuxDesktopEntryName.replace(/\.desktop$/u, "")}`,
    "Terminal=false",
    OWN_ENTRY_MARKER,
    "",
  ].join("\n");
  const windowsLoginItem = { path: executablePath, args: [OPENED_AT_LOGIN_ARG] };

  const writeEntry = Effect.gen(function* () {
    yield* fs.makeDirectory(environment.linuxAutostartDir, { recursive: true });
    yield* fs.writeFileString(entryPath, entry);
  });

  const setOpenAtLogin = Effect.fn("DesktopLoginItem.setOpenAtLogin")(function* (enabled: boolean) {
    yield* Effect.annotateCurrentSpan({ enabled });
    if (environment.platform === "linux") {
      yield* (enabled ? writeEntry : fs.remove(entryPath, { force: true })).pipe(
        Effect.mapError((cause) => new DesktopLoginItemError({ cause })),
      );
      return;
    }
    yield* electronApp.setLoginItemSettings(
      environment.platform === "win32"
        ? { openAtLogin: enabled, ...windowsLoginItem }
        : { openAtLogin: enabled },
    );
  });

  const refresh = Effect.gen(function* () {
    if (environment.platform !== "linux" || !supported) return;
    const current = yield* fs.readFileString(entryPath).pipe(Effect.option);
    if (Option.isNone(current) || current.value === entry) return;
    const ours = current.value.includes(OWN_ENTRY_MARKER);
    const disabled = /^(Hidden=true|X-GNOME-Autostart-enabled=false)$/mu.test(current.value);
    if (!ours || disabled) return;
    yield* writeEntry;
  }).pipe(
    Effect.catch((error) => logWarning("login item refresh failed", { message: error.message })),
    Effect.withSpan("DesktopLoginItem.refresh"),
  );

  const openedAtLogin = Effect.gen(function* () {
    if (args.includes(OPENED_AT_LOGIN_ARG)) return true;
    if (environment.platform !== "darwin") return false;
    return (yield* electronApp.getLoginItemSettings()).wasOpenedAtLogin;
  });

  return DesktopLoginItem.of({ supported, setOpenAtLogin, refresh, openedAtLogin });
});

export const layer = Layer.effect(DesktopLoginItem, make);
