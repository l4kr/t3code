import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { relativeTime as elapsedSince } from "@t3tools/client-runtime/state/thread-list";
import {
  opensInStorageMap,
  storageCategory,
  storageFolder,
  storageFolderRules,
  storageTone,
} from "@t3tools/client-runtime/state/storageMap";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  DEFAULT_STORAGE_LOW_SPACE_PERCENT,
  type StorageEntry,
  type StorageVolume,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { openTabDetail } from "../../navigation/rootNavigation.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { storageMapEnvironment, useStorageQuery } from "../../state/storageMap.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { type Theme, useTheme } from "../../ui/theme.ts";
import { relativeTime } from "../home/threadRowStatus.ts";
import { Note, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { useNowMinuteMs } from "../usage/UsageLimits.tsx";
import {
  STORAGE_CATEGORY_COLOR,
  STORAGE_CATEGORY_LABEL,
  storageLastSegment,
  storageRuleSummary,
} from "./storageLabels.ts";

function toneColor(theme: Theme, volume: StorageVolume, lowSpacePercent: number) {
  const tone = storageTone(volume, lowSpacePercent);
  return tone === "error" ? theme.danger : tone === "warning" ? theme.warningForeground : null;
}

function Bar(props: { readonly fraction: number; readonly color: string }) {
  const theme = useTheme();
  const percent = Math.max(0, Math.min(100, props.fraction * 100));
  return (
    <View
      layout={{ height: 4, overflow: "hidden" }}
      style={{ background: theme.separator, cornerRadius: 2 }}
    >
      {percent >= 2 ? (
        <View
          layout={{ height: 4, width: `${percent}%` }}
          style={{ background: props.color, cornerRadius: 2 }}
        />
      ) : null}
    </View>
  );
}

function VolumeRow(props: {
  readonly volume: StorageVolume;
  readonly lowSpacePercent: number;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { volume } = props;
  const used = Math.max(0, volume.totalBytes - volume.freeBytes);
  const tone = toneColor(theme, volume, props.lowSpacePercent);
  return (
    <Pressable onPress={props.onPress}>
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Icon name="internaldrive" size={20} color={tone ?? theme.icon} />
          <Text fontSize={17} color={theme.foreground} numberOfLines={1} layout={{ flex: 1 }}>
            {volume.mountPath}
          </Text>
          <Text fontSize={15} color={tone ?? theme.muted}>
            {m(msg`${{ free: formatBytes(volume.freeBytes) }} free`)}
          </Text>
          <Icon name="chevron.right" size={14} color={theme.chevron} />
        </View>
        <Bar
          fraction={volume.totalBytes > 0 ? used / volume.totalBytes : 0}
          color={tone ?? theme.secondary}
        />
      </View>
    </Pressable>
  );
}

function EntryRow(props: {
  readonly entry: StorageEntry;
  readonly parentBytes: number;
  readonly nowMs: number;
  readonly onOpen: (() => void) | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { entry } = props;
  const category = storageCategory(entry);
  const named = entry.kind === "directory" || entry.kind === "file";
  const accent = STORAGE_CATEGORY_COLOR[category];
  const details = [
    ...(accent === undefined || !named ? [] : [m(STORAGE_CATEGORY_LABEL[category])]),
    ...(named && entry.modifiedAt !== null
      ? [relativeTime(new Date(entry.modifiedAt).toISOString(), props.nowMs, m)]
      : []),
  ];
  const content = (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        paddingLeft: 18,
        paddingRight: 18,
        paddingTop: 10,
        paddingBottom: 10,
        minHeight: 56,
      }}
    >
      <Icon
        name={entry.kind === "directory" ? "folder" : "doc"}
        size={20}
        color={accent ?? theme.iconMuted}
      />
      <View layout={{ flex: 1, gap: 5 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            fontSize={16}
            color={named ? theme.foreground : theme.secondary}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {named ? entry.name : m(STORAGE_CATEGORY_LABEL[category])}
          </Text>
          <Text fontSize={15} color={theme.secondary}>
            {formatBytes(entry.bytes)}
          </Text>
        </View>
        <Bar
          fraction={props.parentBytes > 0 ? entry.bytes / props.parentBytes : 0}
          color={accent ?? theme.tertiary}
        />
        {details.length === 0 ? null : (
          <Text fontSize={13} color={theme.muted} numberOfLines={1}>
            {details.join(" · ")}
          </Text>
        )}
      </View>
      {props.onOpen === null ? null : <Icon name="chevron.right" size={14} color={theme.chevron} />}
    </View>
  );
  return props.onOpen === null ? content : <Pressable onPress={props.onOpen}>{content}</Pressable>;
}

export function StorageScreen() {
  const theme = useTheme();
  const m = useMessages();
  const nowMs = useNowMinuteMs();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId, path } = useRoute().params as SettingsRoutes["Storage"];
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const machine = useAtomValue(
    environmentPresentations.presentationAtom(environmentId),
    (presentation) => presentation?.entry.target.label ?? null,
  );
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const rules = settings?.storageCleanup.folderRules ?? [];
  const lowSpacePercent =
    settings?.storageCleanup.lowSpacePercent ?? DEFAULT_STORAGE_LOW_SPACE_PERCENT;
  const overview = useStorageQuery(storageMapEnvironment.overview({ environmentId, input: {} }));
  const mapAtom = canRead ? storageMapEnvironment.map({ environmentId, input: { path } }) : null;
  const map = useStorageQuery(mapAtom);
  const [rescanning, setRescanning] = useState(false);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const trimWhenLow = settings?.storageCleanup.trimWhenLow ?? true;
  const windowsHost =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.platform.os ===
    "windows";
  const [savingTrim, setSavingTrim] = useState(false);
  const [trimError, setTrimError] = useState<string | null>(null);
  const folder = storageFolder(map.data);
  const volume = map.data?.volume ?? null;
  const scanning = rescanning || map.data?.scanPhase === "scanning";
  const otherVolumes = (overview.data?.volumes ?? []).filter(
    (entry) => entry.mountPath !== volume?.mountPath,
  );

  const open = (target: string | null) =>
    navigation.push("Storage", { environmentId, path: target });

  const rescan = () => {
    setRescanning(true);
    void runAtomCommand(appAtomRegistry, storageMapEnvironment.rescan, {
      environmentId,
      input: { path },
    }).then(() => {
      setRescanning(false);
      if (mapAtom !== null) appAtomRegistry.refresh(mapAtom);
    });
  };

  const saveTrimWhenLow = (value: boolean) => {
    setSavingTrim(true);
    setTrimError(null);
    void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch: { storageCleanup: { trimWhenLow: value } } },
    }).then((result) => {
      setSavingTrim(false);
      if (result._tag === "Failure") setTrimError(m(msg("Could not save storage settings")));
    });
  };

  const title =
    folder === null
      ? m(msg("Storage"))
      : folder.atVolumeRoot
        ? (machine ?? folder.root.path)
        : storageLastSegment(folder.root.path);

  const rulesOf = folder === null ? null : storageFolderRules(folder.root, rules);
  const ruleTitle =
    rulesOf === null
      ? null
      : rulesOf.own !== null
        ? storageRuleSummary(m, rulesOf.own)
        : rulesOf.inherited !== null
          ? storageRuleSummary(m, rulesOf.inherited)
          : m(msg({ context: "storage folder rule" })`No rule`);
  const tag = folder?.root.tag ?? null;

  return (
    <>
      <NavigationBar
        title={{
          text: title,
          ...(folder === null || folder.atVolumeRoot ? {} : { subtitle: folder.root.path }),
        }}
        actions={{
          items: canRead
            ? [{ id: "rescan", title: m(msg("Scan again")), systemImage: "arrow.clockwise" }]
            : [],
          onSelect: rescan,
        }}
      />
      <SettingsPage>
        {!canRead ? (
          <Note>{m(msg("This connection cannot read files on this machine."))}</Note>
        ) : null}
        {map.error !== null && map.data === null ? <Note tone="danger">{map.error}</Note> : null}
        {canRead && folder === null && map.error === null ? (
          <View layout={{ alignItems: "center", paddingTop: 40 }}>
            <ActivityIndicator />
          </View>
        ) : null}
        {folder === null ? null : (
          <View layout={{ gap: 10, paddingLeft: 4, paddingRight: 4 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Text fontSize={34} fontWeight="bold" color={theme.foreground}>
                {formatBytes(folder.usedBytes)}
              </Text>
              {scanning ? <ActivityIndicator layout={{ width: 20, height: 20 }} /> : null}
            </View>
            {folder.atVolumeRoot && volume !== null ? (
              <>
                <Bar
                  fraction={
                    volume.totalBytes > 0
                      ? (volume.totalBytes - volume.freeBytes) / volume.totalBytes
                      : 0
                  }
                  color={toneColor(theme, volume, lowSpacePercent) ?? theme.secondary}
                />
                <Text
                  fontSize={15}
                  color={toneColor(theme, volume, lowSpacePercent) ?? theme.secondary}
                >
                  {m(
                    msg`${{ free: formatBytes(volume.freeBytes) }} free of ${{ total: formatBytes(volume.totalBytes) }}`,
                  )}
                </Text>
              </>
            ) : folder.root.modifiedAt !== null ? (
              <Text fontSize={15} color={theme.secondary}>
                {m(
                  msg`Changed ${{ age: elapsedSince(new Date(folder.root.modifiedAt).toISOString(), nowMs, m) }} ago`,
                )}
              </Text>
            ) : null}
          </View>
        )}
        {folder !== null && tag?.threadId != null ? (
          <GroupedSection>
            <GroupedRow
              icon="bubble.left"
              title={tag.title ?? m(msg("Open thread"))}
              chevron
              onPress={() =>
                openTabDetail("Chats", "Thread", {
                  environmentId,
                  threadId: tag.threadId,
                  title: tag.title ?? "",
                  subtitle: "",
                })
              }
            />
          </GroupedSection>
        ) : null}
        {folder !== null && !folder.atVolumeRoot && folder.root.kind === "directory" ? (
          <GroupedSection>
            <GroupedRow
              icon="checkmark.shield"
              title={ruleTitle ?? ""}
              {...(rulesOf?.own === null && rulesOf.inherited !== null
                ? { subtitle: rulesOf.inherited.path }
                : {})}
              chevron
              onPress={() =>
                navigation.push("StorageRule", { environmentId, path: folder.root.path })
              }
            />
          </GroupedSection>
        ) : null}
        {folder !== null && folder.children.length > 0 ? (
          <GroupedSection>
            {folder.children.map((entry) => (
              <EntryRow
                key={entry.path}
                entry={entry}
                parentBytes={folder.usedBytes}
                nowMs={nowMs}
                onOpen={opensInStorageMap(entry) ? () => open(entry.path) : null}
              />
            ))}
          </GroupedSection>
        ) : null}
        {folder !== null && folder.atVolumeRoot && !windowsHost ? (
          <GroupedSection>
            <ToggleRow
              title={m(msg("Trim idle build output when space is low"))}
              value={trimWhenLow}
              disabled={!canWrite || savingTrim}
              onChange={saveTrimWhenLow}
            />
          </GroupedSection>
        ) : null}
        {trimError !== null ? <Note tone="danger">{trimError}</Note> : null}
        {folder !== null && folder.atVolumeRoot && otherVolumes.length > 0 ? (
          <GroupedSection title={m(msg("Other disks"))}>
            {otherVolumes.map((entry) => (
              <VolumeRow
                key={entry.mountPath}
                volume={entry}
                lowSpacePercent={lowSpacePercent}
                onPress={() => open(entry.roles.includes("home") ? null : entry.mountPath)}
              />
            ))}
          </GroupedSection>
        ) : null}
      </SettingsPage>
    </>
  );
}
