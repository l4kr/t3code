import { DesktopRunInBackgroundStateSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as DesktopLoginItem from "../../app/DesktopLoginItem.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

const currentState = Effect.gen(function* () {
  const loginItem = yield* DesktopLoginItem.DesktopLoginItem;
  const settings = yield* (yield* DesktopAppSettings.DesktopAppSettings).get;
  return { supported: loginItem.supported, enabled: settings.runInBackground };
});

export const getRunInBackgroundState = makeIpcMethod({
  channel: IpcChannels.RUN_IN_BACKGROUND_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopRunInBackgroundStateSchema,
  handler: Effect.fn("desktop.ipc.runInBackground.getState")(function* () {
    return yield* currentState;
  }),
});

export const setRunInBackground = makeIpcMethod({
  channel: IpcChannels.RUN_IN_BACKGROUND_SET_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopRunInBackgroundStateSchema,
  handler: Effect.fn("desktop.ipc.runInBackground.setEnabled")(function* (enabled) {
    const loginItem = yield* DesktopLoginItem.DesktopLoginItem;
    const state = yield* DesktopState.DesktopState;
    if (loginItem.supported) yield* loginItem.setOpenAtLogin(enabled);
    yield* (yield* DesktopAppSettings.DesktopAppSettings).setRunInBackground(enabled);
    yield* Ref.set(state.runInBackground, enabled);
    yield* (yield* DesktopTray.DesktopTray).sync;
    return yield* currentState;
  }),
});
