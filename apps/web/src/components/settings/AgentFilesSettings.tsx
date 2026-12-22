import { useAtomValue } from "@effect/atom-react";
import { agentFileSyncLines } from "@t3tools/client-runtime/state/agentFiles";
import { AuthFilesystemReadScope, type EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { textDirection } from "../../textDirection";
import { agentFileEnvironment } from "../../state/agentFiles";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const AgentFilesDialog = lazy(() => import("../files/AgentFilesDialog"));

function MachineSyncStatus({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const files = useEnvironmentQuery(agentFileEnvironment.list({ environmentId, input: {} }), m);
  const canSync = useAtomValue(agentFileEnvironment.sync.permissionAtom(environmentId));
  const sync = useAtomCommand(agentFileEnvironment.sync);
  const [syncing, setSyncing] = useState(false);
  const lines =
    files.error !== null
      ? [files.error]
      : files.data === null
        ? []
        : agentFileSyncLines(files.data, m);
  if (lines.length === 0) return null;
  return (
    <div className="flex items-start gap-3 py-2 text-xs">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium text-foreground" dir={textDirection(label)}>
          {label}
        </p>
        {lines.map((line) => (
          <p key={line} className="break-words text-muted-foreground">
            {line}
          </p>
        ))}
      </div>
      {canSync && (files.data?.peers.length ?? 0) > 0 ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={syncing}
          aria-label={gt`Sync ${{ machine: label }} now`}
          onClick={() => {
            setSyncing(true);
            void sync({ environmentId, input: {} }).finally(() => setSyncing(false));
          }}
        >
          {syncing ? gt`Syncing…` : gt`Sync now`}
        </Button>
      ) : null}
    </div>
  );
}

export function AgentFilesSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { scope, connectedEnvironments } = useSettingsScope();
  const readable = useEnvironmentsWithScope(connectedEnvironments, AuthFilesystemReadScope);
  const [editing, setEditing] = useState(false);
  const machines = connectedEnvironments.filter(
    ({ environmentId, serverConfig }) =>
      serverConfig?.environment.capabilities.linkAgentFiles === true && readable.has(environmentId),
  );
  const first = machines[0];
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  return (
    <SettingsSection
      id="instructions-and-skills"
      title={gt`Instructions and skills`}
      headerAction={
        first === undefined ? null : (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <T>Edit files</T>
          </Button>
        )
      }
    >
      <SettingsRow
        serverScoped
        settingKeys={["syncAgentFiles"]}
        {...searchableSetting("sync-agent-files")}
        description={gt`The newest edit wins, and a deleted skill is deleted everywhere.`}
        resetAction={
          settings.syncAgentFiles !== DEFAULT_UNIFIED_SETTINGS.syncAgentFiles ? (
            <SettingResetButton
              ariaLabel={gt`Reset sync between linked machines to default`}
              onClick={() =>
                updateSettings({ syncAgentFiles: DEFAULT_UNIFIED_SETTINGS.syncAgentFiles })
              }
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["syncAgentFiles"]}
            checked={settings.syncAgentFiles}
            onCheckedChange={(checked) => updateSettings({ syncAgentFiles: Boolean(checked) })}
            aria-label={gt`Sync between linked machines`}
          />
        }
      >
        {projectScoped
          ? null
          : machines.flatMap(({ environmentId, label, serverConfig }) =>
              serverConfig?.settings.syncAgentFiles === true
                ? [
                    <MachineSyncStatus
                      key={environmentId}
                      environmentId={environmentId}
                      label={label}
                    />,
                  ]
                : [],
            )}
      </SettingsRow>
      {editing && first !== undefined ? (
        <Suspense fallback={null}>
          <AgentFilesDialog environmentId={first.environmentId} onClose={() => setEditing(false)} />
        </Suspense>
      ) : null}
    </SettingsSection>
  );
}
