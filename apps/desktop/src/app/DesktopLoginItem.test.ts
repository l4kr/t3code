import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopLoginItem from "./DesktopLoginItem.ts";

const ENTRY = "com.t3tools.T3Code.desktop";

interface Input {
  readonly autostartDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly isPackaged?: boolean;
  readonly launcherPath?: string;
  readonly appImagePath?: string;
  readonly args?: ReadonlyArray<string>;
  readonly wasOpenedAtLogin?: boolean;
}

const loginItemFor = (input: Input) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const calls: Electron.Settings[] = [];
    const environment = DesktopEnvironment.DesktopEnvironment.of({
      path,
      platform: input.platform ?? "linux",
      isPackaged: input.isPackaged ?? true,
      displayName: "T3 Code (Beta)",
      linuxDesktopEntryName: ENTRY,
      linuxAutostartDir: input.autostartDir ?? "/nonexistent/autostart",
      desktopLauncherPath: Option.fromNullishOr(input.launcherPath),
      appImagePath: Option.fromNullishOr(input.appImagePath),
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);
    const electronApp = ElectronApp.ElectronApp.of({
      getLoginItemSettings: () =>
        Effect.succeed({
          wasOpenedAtLogin: input.wasOpenedAtLogin ?? false,
        } as Electron.LoginItemSettings),
      setLoginItemSettings: (settings: Electron.Settings) =>
        Effect.sync(() => {
          calls.push(settings);
        }),
    } as unknown as ElectronApp.ElectronApp["Service"]);
    const loginItem = yield* DesktopLoginItem.make.pipe(
      Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
      Effect.provideService(ElectronApp.ElectronApp, electronApp),
      Effect.provideService(HostProcess.ExecutablePath, "/opt/T3 Code/t3code"),
      Effect.provideService(HostProcess.Arguments, ["/opt/T3 Code/t3code", ...(input.args ?? [])]),
    );
    return { loginItem, calls };
  });

it.layer(NodeServices.layer)("DesktopLoginItem", (it) => {
  it.effect(
    "adds a Linux autostart entry that opens the app in the background, and removes it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const autostartDir = path.join(yield* fs.makeTempDirectoryScoped(), "autostart");
        const { loginItem } = yield* loginItemFor({ autostartDir });
        const entryPath = path.join(autostartDir, ENTRY);

        yield* loginItem.setOpenAtLogin(true);
        const entry = yield* fs.readFileString(entryPath);
        expect(entry).toContain("[Desktop Entry]");
        expect(entry).toContain("Type=Application");
        expect(entry).toContain(
          `Exec="/opt/T3 Code/t3code" ${DesktopLoginItem.OPENED_AT_LOGIN_ARG}`,
        );

        yield* loginItem.setOpenAtLogin(false);
        expect(yield* fs.exists(entryPath)).toBe(false);
        yield* loginItem.setOpenAtLogin(false);
      }),
  );

  it.effect("starts the AppImage itself, or the distribution launcher, at login", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const autostartDir = yield* fs.makeTempDirectoryScoped();
      const appImage = yield* loginItemFor({
        autostartDir,
        appImagePath: "/home/me/Apps/T3-Code.AppImage",
      });
      yield* appImage.loginItem.setOpenAtLogin(true);
      expect(yield* fs.readFileString(path.join(autostartDir, ENTRY))).toContain(
        `Exec=/home/me/Apps/T3-Code.AppImage ${DesktopLoginItem.OPENED_AT_LOGIN_ARG}`,
      );

      const launcher = yield* loginItemFor({
        autostartDir,
        isPackaged: false,
        launcherPath: "/usr/bin/t3code",
        appImagePath: "/home/me/Apps/T3-Code.AppImage",
      });
      expect(launcher.loginItem.supported).toBe(true);
      yield* launcher.loginItem.setOpenAtLogin(true);
      expect(yield* fs.readFileString(path.join(autostartDir, ENTRY))).toContain(
        `Exec=/usr/bin/t3code ${DesktopLoginItem.OPENED_AT_LOGIN_ARG}`,
      );
    }),
  );

  it.effect("points its own entry at a moved AppImage but leaves others alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const autostartDir = yield* fs.makeTempDirectoryScoped();
      const entryPath = path.join(autostartDir, ENTRY);
      const before = yield* loginItemFor({ autostartDir, appImagePath: "/old/T3.AppImage" });
      yield* before.loginItem.setOpenAtLogin(true);

      const after = yield* loginItemFor({ autostartDir, appImagePath: "/new/T3.AppImage" });
      yield* after.loginItem.refresh;
      expect(yield* fs.readFileString(entryPath)).toContain("Exec=/new/T3.AppImage");

      const disabled = (yield* fs.readFileString(entryPath)) + "Hidden=true\n";
      yield* fs.writeFileString(entryPath, disabled);
      yield* before.loginItem.refresh;
      expect(yield* fs.readFileString(entryPath)).toBe(disabled);

      const foreign = "[Desktop Entry]\nType=Application\nExec=/usr/bin/t3code\n";
      yield* fs.writeFileString(entryPath, foreign);
      yield* after.loginItem.refresh;
      expect(yield* fs.readFileString(entryPath)).toBe(foreign);

      yield* fs.remove(entryPath);
      yield* after.loginItem.refresh;
      expect(yield* fs.exists(entryPath)).toBe(false);
    }),
  );

  it.effect("registers a Windows login item with the background flag", () =>
    Effect.gen(function* () {
      const { loginItem, calls } = yield* loginItemFor({ platform: "win32" });
      yield* loginItem.setOpenAtLogin(true);
      yield* loginItem.setOpenAtLogin(false);
      expect(calls).toEqual([
        {
          openAtLogin: true,
          path: "/opt/T3 Code/t3code",
          args: [DesktopLoginItem.OPENED_AT_LOGIN_ARG],
        },
        {
          openAtLogin: false,
          path: "/opt/T3 Code/t3code",
          args: [DesktopLoginItem.OPENED_AT_LOGIN_ARG],
        },
      ]);
    }),
  );

  it.effect("knows when the login item opened it", () =>
    Effect.gen(function* () {
      const linux = yield* loginItemFor({ args: [DesktopLoginItem.OPENED_AT_LOGIN_ARG] });
      expect(yield* linux.loginItem.openedAtLogin).toBe(true);
      const launchedByHand = yield* loginItemFor({ platform: "win32" });
      expect(yield* launchedByHand.loginItem.openedAtLogin).toBe(false);
      const mac = yield* loginItemFor({ platform: "darwin", wasOpenedAtLogin: true });
      expect(yield* mac.loginItem.openedAtLogin).toBe(true);
    }),
  );
});
