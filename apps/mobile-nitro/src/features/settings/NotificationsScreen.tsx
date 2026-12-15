import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { directPushEnvironmentIdsAtom } from "../notifications/directPush.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import {
  type NotificationPermission,
  pushRegistrationAtom,
  readNotificationPermission,
  refreshPushRegistration,
  requestNotificationPermission,
  setLiveActivitiesEnabled,
} from "../notifications/pushRegistration.ts";
import { ActionRow, SettingsPage, ToggleRow } from "./controls.tsx";

async function alertOpenSettings(title: string, message: string): Promise<void> {
  const buttons = [
    { title: mNow(msg("Cancel")), style: "cancel" as const },
    { title: mNow(msg("Open Settings")) },
  ];
  if ((await showAlert(title, message, buttons)) === 1) t3Platform().openAppSettings();
}

/** Settings → Notifications: Device Notifications and Live Activities from environments that push. */
export function NotificationsScreen() {
  const m = useMessages();
  const available = useAtomValue(directPushEnvironmentIdsAtom).length > 0;
  const registration = useAtomValue(pushRegistrationAtom);
  const preferences = useAtomValue(preferencesAtom);
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const [permission, setPermission] = useState<NotificationPermission | "checking">("checking");
  const [requesting, setRequesting] = useState(false);
  const [liveActivityUpdating, setLiveActivityUpdating] = useState(false);
  const [savingOnlyWhenNeeded, setSavingOnlyWhenNeeded] = useState(false);
  const liveActivityWriteInFlight = useRef(false);

  useEffect(() => {
    let current = true;
    const read = () =>
      void readNotificationPermission().then((next) => {
        if (current) setPermission(next);
      });
    read();
    const stop = onAppStateChange((state) => {
      if (state === "active") read();
    });
    return () => {
      current = false;
      stop();
    };
  }, []);

  const enableNotifications = async () => {
    if (permission === "denied") {
      await alertOpenSettings(
        mNow(msg("Notifications disabled")),
        mNow(msg("Notifications were denied for this app. Open Settings to enable them.")),
      );
      return;
    }
    setRequesting(true);
    const next = await requestNotificationPermission().catch(() => null);
    setRequesting(false);
    if (next === null) {
      void showAlert(
        mNow(msg("Notifications unavailable")),
        mNow(msg("Could not request notification permission.")),
      );
      return;
    }
    setPermission(next);
    if (next === "denied") {
      void showAlert(
        mNow(msg("Notifications disabled")),
        mNow(msg("Notifications were not enabled.")),
      );
      return;
    }
    const { status, withPushToken } = appAtomRegistry.get(pushRegistrationAtom);
    if (next === "granted" && !(status === "registered" && withPushToken)) {
      void showAlert(
        mNow(msg("Couldn't finish enabling notifications")),
        mNow(
          msg(
            "Notification access was granted, but this device could not be registered with your environments. Notifications will start once registration succeeds.",
          ),
        ),
      );
    }
  };

  const onNotificationsChange = (value: boolean) => {
    if (value) {
      void enableNotifications();
      return;
    }
    void alertOpenSettings(
      mNow(msg("Disable notifications")),
      mNow(msg`Open system Settings to disable notifications for ${{ product: "l4code" }}.`),
    );
  };

  const onOnlyWhenNeededChange = async (notificationsOnlyWhenNeeded: boolean) => {
    setSavingOnlyWhenNeeded(true);
    try {
      await savePreferences({ notificationsOnlyWhenNeeded }).catch(() => undefined);
      if (!(await refreshPushRegistration())) {
        void showAlert(
          mNow(msg("Couldn't update notifications")),
          mNow(
            msg(
              "Your choice is saved, but this device could not reach your environments. It will apply the next time you open the app.",
            ),
          ),
        );
      }
    } finally {
      setSavingOnlyWhenNeeded(false);
    }
  };

  const onLiveActivitiesChange = async (enabled: boolean) => {
    if (liveActivityWriteInFlight.current) return;
    liveActivityWriteInFlight.current = true;
    setLiveActivityUpdating(true);
    try {
      await setLiveActivitiesEnabled({
        enabled,
        previousEnabled: preferences.liveActivitiesEnabled,
      });
      if (enabled && appAtomRegistry.get(pushRegistrationAtom).status !== "registered") {
        void showAlert(
          mNow(msg("Couldn't finish enabling activity updates")),
          mNow(
            msg(
              "This device could not be registered with your environments, so activity updates won't appear yet. They'll start once registration succeeds.",
            ),
          ),
        );
      }
    } catch (error) {
      void showAlert(
        mNow(msg("Live Activities unavailable")),
        error instanceof Error
          ? (errorDisplayMessage(error, mNow) ?? error.message)
          : mNow(msg("Could not enable agent activity updates.")),
      );
    } finally {
      liveActivityWriteInFlight.current = false;
      setLiveActivityUpdating(false);
    }
  };

  const notificationsReady = registration.status === "registered" && registration.withPushToken;
  const deviceRegistered = registration.status === "registered";
  const liveActivityChecked = !preferencesLoaded
    ? null
    : available && (preferences.liveActivitiesEnabled || liveActivityUpdating) && deviceRegistered;

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Agent activity"))}>
        <ToggleRow
          title={m(msg("Device Notifications"))}
          description={m(msg("Approvals, questions and finished work"))}
          value={
            permission === "checking"
              ? null
              : available && permission === "granted" && notificationsReady
          }
          disabled={!available || requesting}
          onChange={onNotificationsChange}
        />
        <ToggleRow
          title={m(msg("Only when a thread needs you"))}
          description={m(msg("Approvals, questions and failures. Finished turns stay quiet."))}
          value={preferencesLoaded ? preferences.notificationsOnlyWhenNeeded : null}
          disabled={!available || savingOnlyWhenNeeded}
          onChange={(value) => void onOnlyWhenNeededChange(value)}
        />
        <ToggleRow
          title={m(msg("Live Activity Updates"))}
          description={m(
            msg("Show running agents and pending approvals on the Lock Screen and Dynamic Island"),
          )}
          value={liveActivityChecked}
          disabled={!available || !preferencesLoaded || liveActivityUpdating}
          onChange={(value) => void onLiveActivitiesChange(value)}
        />
        {/* The switch reads off until this device registers, so it cannot turn a saved preference off. */}
        {!deviceRegistered && preferencesLoaded && preferences.liveActivitiesEnabled ? (
          <ActionRow
            icon="bolt.circle"
            title={m(msg("Turn off Live Activity preference"))}
            disabled={liveActivityUpdating}
            onPress={() => void onLiveActivitiesChange(false)}
          />
        ) : null}
      </GroupedSection>
    </SettingsPage>
  );
}
