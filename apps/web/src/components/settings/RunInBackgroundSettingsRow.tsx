import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import {
  desktopRunInBackgroundStateAtom,
  getDesktopRunInBackgroundBridge,
  refreshDesktopRunInBackgroundState,
} from "~/state/desktopRunInBackground";
import { useEnvironmentQuery } from "~/state/query";
import { m } from "../../i18n/messages";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function RunInBackgroundSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const resolve = useMessages();
  const bridge = getDesktopRunInBackgroundBridge();
  const query = useEnvironmentQuery(bridge ? desktopRunInBackgroundStateAtom : null);
  const [pending, setPending] = useState<boolean | null>(null);
  const state = bridge ? query.data : undefined;

  if (!bridge || !state?.supported) return null;

  const setEnabled = (enabled: boolean) => {
    setPending(enabled);
    void bridge
      .setEnabled(enabled)
      .then(refreshDesktopRunInBackgroundState)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not update background setting")),
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : m(msg("Something went wrong.")),
          }),
        );
      })
      .finally(() => setPending(null));
  };

  return (
    <SettingsRow
      {...searchableSetting("run-in-background")}
      description={resolve(
        msg("Start T3 Code when you sign in and keep it running after you close the window."),
      )}
      control={
        <Switch
          checked={pending ?? state.enabled}
          disabled={pending !== null}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
          aria-label={resolve(msg("Run in background"))}
        />
      }
    />
  );
}
