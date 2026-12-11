import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as Electron from "electron";
import { msg } from "gt-i18n";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const { logWarning } = makeComponentLogger("desktop-tray");

/** On Windows and Linux, the way back to an app that keeps running without a window. */
export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly sync: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const context = yield* Effect.context<DesktopWindow.DesktopWindow | ElectronApp.ElectronApp>();
  const runPromise = Effect.runPromiseWith(context);
  let tray: Electron.Tray | null = null;

  const open = () =>
    void runPromise(
      Effect.gen(function* () {
        if (yield* Ref.get(state.quitting)) return;
        yield* (yield* DesktopWindow.DesktopWindow).activate;
      }).pipe(
        Effect.catch((error) =>
          logWarning("tray could not open the window", { message: error.message }),
        ),
      ),
    );
  const quit = () => void runPromise(Effect.flatMap(ElectronApp.ElectronApp, (app) => app.quit));

  const applyMenu = (target: Electron.Tray) => {
    target.setToolTip(environment.displayName);
    target.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: m(msg`Open ${{ appName: environment.displayName }}`), click: open },
        { type: "separator" },
        { label: m(msg`Quit ${{ appName: environment.displayName }}`), click: quit },
      ]),
    );
  };
  onLocaleChange(() => {
    if (tray !== null) applyMenu(tray);
  });

  const sync = Effect.gen(function* () {
    if (environment.platform !== "win32" && environment.platform !== "linux") return;
    const wanted = yield* Ref.get(state.runInBackground);
    if (!wanted) {
      tray?.destroy();
      tray = null;
      return;
    }
    if (tray !== null) return;
    const icons = yield* assets.iconPaths;
    const icon = environment.platform === "win32" ? icons.ico : icons.png;
    if (Option.isNone(icon)) {
      yield* logWarning("tray icon is missing");
      return;
    }
    const created = new Electron.Tray(icon.value);
    created.on("click", open);
    applyMenu(created);
    tray = created;
  }).pipe(Effect.withSpan("desktop.tray.sync"));

  return DesktopTray.of({ sync });
});

export const layer = Layer.effect(DesktopTray, make);
