import { InstructionSettings } from "./InstructionSettings.tsx";
import { useAtomValue } from "@effect/atom-react";
import {
  machineReadout,
  reservationActions,
  reservationQueue,
} from "@t3tools/client-runtime/state/machineActivity";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { machineActivityEnvironment } from "../../state/machineActivity.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  AuthEnvironmentMaintainScope,
  sessionGrantsScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { environmentSession } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ActionRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";
import { StorageSection } from "../storage/StorageSection.tsx";
import { ProvidersSection, RoutesSection, ServerUpdateSection } from "./EnvironmentSections.tsx";
import { ConnectionEnvironmentRow, setEnvironmentPinned } from "./EnvironmentRows.tsx";

/** apps/mobile's environment detail page: connection, routes, l4code updates and providers. */
export function EnvironmentScreen() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId } = useRoute().params as SettingsRoutes["Environment"];
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const sessionResult = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const [expanded, setExpanded] = useState(false);

  if (presentation === null) {
    return (
      <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
        <SettingsPage>
          <Note>{m(msg("This environment is no longer saved on this device."))}</Note>
        </SettingsPage>
      </View>
    );
  }
  const entry = presentation.entry;
  const connected = entry.enabled && presentation.connection.phase === "connected";
  const outdated = entry.serverUpdateRequired === true;
  const failed = AsyncResult.isFailure(sessionResult);
  const session = AsyncResult.getOrElse(sessionResult, () => null);
  const allowed =
    !failed &&
    connected &&
    session?.authenticated === true &&
    sessionGrantsScope(session, AuthEnvironmentMaintainScope);
  const permissionNotice = outdated
    ? null
    : !connected
      ? m(msg("Connect this environment to manage it."))
      : allowed
        ? null
        : failed || session === null || !session.authenticated
          ? sessionPermissionsUnavailableMessage(
              {
                connected,
                failed,
                rejected: !failed && session?.authenticated === false,
              },
              m,
            )
          : m(msg("This connection does not have permission to manage the environment."));

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Connection"))}>
        <ConnectionEnvironmentRow
          presentation={presentation}
          expanded={expanded}
          onToggle={() => setExpanded((value) => !value)}
          onRemoved={() => navigation.goBack()}
        />
        <ToggleRow
          title={m(msg({ context: "verb, keep the environment at the top" })`Pin`)}
          description={m(msg("Pinned environments come first in environment pickers."))}
          value={entry.pinned === true}
          onChange={(pinned) => setEnvironmentPinned(environmentId, pinned)}
        />
      </GroupedSection>
      {connected && !outdated ? <StorageSection environmentId={environmentId} /> : null}
      {connected && !outdated ? <ReservationSection environmentId={environmentId} /> : null}
      {connected && !outdated ? <InstructionSettings environmentId={environmentId} /> : null}
      <RoutesSection environmentId={environmentId} />
      {outdated ? (
        <ServerUpdateSection environmentId={environmentId} connected={connected} outdated />
      ) : null}
      {permissionNotice === null ? null : <Note>{permissionNotice}</Note>}
      {presentation.serverConfig !== null && !outdated ? (
        <ServerUpdateSection environmentId={environmentId} connected={connected} outdated={false} />
      ) : null}
      {presentation.serverConfig !== null && !outdated ? (
        <ProvidersSection environmentId={environmentId} />
      ) : null}
    </SettingsPage>
  );
}

function ReservationSection({ environmentId }: { environmentId: EnvironmentId }) {
  const m = useMessages();
  const query = machineActivityEnvironment.snapshot({ environmentId, input: {} });
  const data = AsyncResult.getOrElse(useAtomValue(query), () => null);
  const queue = reservationQueue(data);
  const allowed = useAtomValue(
    machineActivityEnvironment.configureQueue.permissionAtom(environmentId),
  );
  const [saving, setSaving] = useState(false);
  if (!allowed || !queue) return null;
  if (queue === "unknown")
    return (
      <GroupedSection title={[m(msg("Machine queue")), m(msg("Unknown"))].join(" · ")}>
        <ActionRow
          icon="arrow.clockwise"
          title={m(msg("Retry"))}
          onPress={() => appAtomRegistry.refresh(query)}
        />
      </GroupedSection>
    );
  const hold = queue.reservation;
  const title =
    "unreadableReservation" in queue
      ? [m(msg("Machine queue")), m(msg("Unknown"))].join(" · ")
      : hold
        ? [
            hold.title || m(msg("Personal use")),
            hold.scope === "machine" ? m(msg("Machine")) : m(msg("Simulators")),
            hold.untilRunEnds
              ? m(msg("Until this run ends"))
              : new Date(hold.expiresAt).toLocaleTimeString(),
          ].join(" · ")
        : m(msg("Machine queue"));
  return (
    <GroupedSection
      title={title}
      footer={m(
        msg("Applies to new managed work. Existing jobs and external shells can still run."),
      )}
    >
      {data ? <Note>{machineReadout(data, m)}</Note> : null}
      {reservationActions(queue).map(({ title: actionTitle, input }) => (
        <ActionRow
          key={actionTitle}
          icon="clock"
          title={m(actionTitle)}
          disabled={saving}
          onPress={() => {
            setSaving(true);
            void runAtomCommand(appAtomRegistry, machineActivityEnvironment.configureQueue, {
              environmentId,
              input: { reservation: input },
            }).finally(() => {
              appAtomRegistry.refresh(query);
              setSaving(false);
            });
          }}
        />
      ))}
    </GroupedSection>
  );
}
