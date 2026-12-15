import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  storageCategory,
  storageFolder,
  storageFolderRules,
  storageTone,
  opensInStorageMap,
} from "@t3tools/client-runtime/state/storageMap";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  DEFAULT_STORAGE_LOW_SPACE_PERCENT,
  type EnvironmentId,
  type StorageEntry,
  type StorageVolume,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useResolveClassNames } from "uniwind";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { relativeTime } from "../../lib/time";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { storageMapEnvironment } from "../../state/storageMap";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { storagePathName, storageShare, storageVolumePath } from "./storage-model";
import {
  isTaggedStorageCategory,
  STORAGE_CATEGORY_LABEL,
  STORAGE_CATEGORY_SWATCH_CLASS,
} from "./storageCategories";
import { useStorageRuleSummary } from "./storageRuleText";

export type StorageRouteParams = {
  readonly environmentId: EnvironmentId;
  readonly path: string | null;
};

const TONE_TEXT = { error: "text-danger-foreground", warning: "text-warning-foreground" } as const;
const TONE_BAR = { error: "bg-danger-foreground", warning: "bg-warning-foreground" } as const;
const TABULAR = { fontVariant: ["tabular-nums" as const] };

export function StorageRouteScreen({ route }: StaticScreenProps<StorageRouteParams>) {
  return (
    <StoragePage
      key={`${route.params.environmentId}:${route.params.path ?? ""}`}
      environmentId={route.params.environmentId}
      path={route.params.path ?? null}
    />
  );
}

function StoragePage({ environmentId, path }: StorageRouteParams) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const summary = useStorageRuleSummary();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const environment = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment;
  const machine = environment?.label;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const rules = settings?.storageCleanup.folderRules ?? [];
  const overview = useEnvironmentQuery(
    storageMapEnvironment.overview({ environmentId, input: {} }),
  );
  const mapQuery = useEnvironmentQuery(
    canRead ? storageMapEnvironment.map({ environmentId, input: { path } }) : null,
  );
  const rescan = useAtomCommand(storageMapEnvironment.rescan, { reportFailure: false });
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [rescanning, setRescanning] = useState(false);
  const [savingTrim, setSavingTrim] = useState(false);
  const trimWhenLow = settings?.storageCleanup.trimWhenLow ?? true;
  const map = mapQuery.data;
  const folder = storageFolder(map);
  const scanning = map?.scanPhase === "scanning";
  const volume = map?.volume ?? null;
  const lowSpacePercent =
    overview.data?.lowSpacePercent ??
    settings?.storageCleanup.lowSpacePercent ??
    DEFAULT_STORAGE_LOW_SPACE_PERCENT;
  const otherVolumes =
    folder?.atVolumeRoot === true
      ? (overview.data?.volumes ?? []).filter((entry) => entry.mountPath !== volume?.mountPath)
      : [];
  const rule =
    folder !== null && folder.root.kind === "directory" && !folder.atVolumeRoot
      ? storageFolderRules(folder.root, rules)
      : null;

  const open = (nextPath: string | null) =>
    navigation.dispatch(StackActions.push("SettingsStorage", { environmentId, path: nextPath }));

  const saveTrimWhenLow = async (value: boolean) => {
    setSavingTrim(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { storageCleanup: { trimWhenLow: value } } },
    });
    setSavingTrim(false);
    if (result._tag === "Failure") Dialog.alert(gt`Could not save storage settings`);
  };

  const runRescan = async () => {
    setRescanning(true);
    const result = await rescan({ environmentId, input: { path } });
    setRescanning(false);
    if (result._tag === "Success") mapQuery.refresh();
  };

  return (
    <SettingsScreen
      title={path === null ? gt`Storage` : (folder?.root.name ?? storagePathName(path))}
      subtitle={path === null ? machine : path}
      actions={
        canRead
          ? [
              {
                accessibilityLabel: gt`Rescan`,
                icon: "arrow.clockwise",
                loading: rescanning,
                disabled: rescanning,
                onPress: () => void runRescan(),
              },
            ]
          : undefined
      }
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!canRead ? (
          <Text className="px-2 text-base text-foreground-muted">
            <T>This connection cannot read files on this machine.</T>
          </Text>
        ) : folder === null || map === null ? (
          mapQuery.error !== null ? (
            <Text selectable className="px-2 text-sm text-danger-foreground">
              {mapQuery.error}
            </Text>
          ) : (
            <ScanningLabel />
          )
        ) : (
          <>
            <View className="gap-2 px-2">
              <View className="flex-row items-center gap-3">
                <Text
                  textRole="largeTitle"
                  className="font-t3-semibold text-foreground"
                  style={TABULAR}
                >
                  {formatBytes(folder.usedBytes)}
                </Text>
                {scanning ? <ScanningLabel /> : null}
              </View>
              {folder.atVolumeRoot && volume !== null ? (
                <VolumeMeter volume={volume} lowSpacePercent={lowSpacePercent} />
              ) : null}
            </View>
            {rule !== null ? (
              <ListSection>
                <ListRow
                  icon="slider.horizontal.3"
                  label={gt`Folder rule`}
                  description={
                    rule.own !== null
                      ? summary(rule.own)
                      : rule.inherited !== null
                        ? gt`${{ rule: summary(rule.inherited) }} · from ${{ folder: storagePathName(rule.inherited.path) }}`
                        : gt({ context: "storage folder rule" })`No rule`
                  }
                  onPress={() => navigation.navigate("StorageRule", { environmentId, path })}
                />
              </ListSection>
            ) : null}
            {folder.children.length > 0 ? (
              <ListSection>
                {folder.children.map((entry, index) => (
                  <StorageEntryRow
                    key={entry.path}
                    entry={entry}
                    share={storageShare(entry.bytes, folder.usedBytes)}
                    separated={index > 0}
                    onOpen={() => open(entry.path)}
                  />
                ))}
              </ListSection>
            ) : null}
            {folder.atVolumeRoot && environment?.platform.os !== "windows" ? (
              <ListSection>
                <ListToggleRow
                  label={gt`Trim idle build output when space is low`}
                  value={trimWhenLow}
                  disabled={!canWrite || savingTrim}
                  onValueChange={(value) => void saveTrimWhenLow(value)}
                />
              </ListSection>
            ) : null}
            {otherVolumes.length > 0 ? (
              <ListSection title={gt`Other disks`}>
                {otherVolumes.map((entry, index) => (
                  <VolumeRow
                    key={entry.mountPath}
                    volume={entry}
                    lowSpacePercent={lowSpacePercent}
                    separated={index > 0}
                    onOpen={() => open(storageVolumePath(entry))}
                  />
                ))}
              </ListSection>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function ScanningLabel() {
  return (
    <View className="flex-row items-center gap-2 px-2">
      <AppActivityIndicator colorClassName="accent-foreground-muted" />
      <Text textRole="footnote" className="text-foreground-muted">
        <T>Scanning</T>
      </Text>
    </View>
  );
}

function Meter(props: { readonly share: number; readonly className: string }) {
  return (
    <View className="h-1 overflow-hidden rounded-full bg-subtle">
      <View
        className={cn("h-full rounded-full", props.className)}
        style={{ width: `${Math.round(props.share * 1000) / 10}%` }}
      />
    </View>
  );
}

function VolumeMeter(props: { readonly volume: StorageVolume; readonly lowSpacePercent: number }) {
  const gt = useGT();
  const { volume } = props;
  const tone = storageTone(volume, props.lowSpacePercent);
  return (
    <View className="gap-1.5">
      <Meter
        share={storageShare(volume.totalBytes - volume.freeBytes, volume.totalBytes)}
        className={tone === null ? "bg-foreground-muted" : TONE_BAR[tone]}
      />
      <Text
        textRole="footnote"
        className={tone === null ? "text-foreground-muted" : TONE_TEXT[tone]}
        style={TABULAR}
      >
        {gt`${{ free: formatBytes(volume.freeBytes) }} free of ${{ total: formatBytes(volume.totalBytes) }}`}
      </Text>
    </View>
  );
}

function Chevron(props: { readonly visible: boolean }) {
  return (
    <View className="w-4 items-center">
      {props.visible ? (
        <SymbolView
          name="chevron.right"
          size={16}
          tintColorClassName="accent-chevron"
          type="monochrome"
          weight="semibold"
        />
      ) : null}
    </View>
  );
}

function StorageEntryRow(props: {
  readonly entry: StorageEntry;
  readonly share: number;
  readonly separated: boolean;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const nowMs = useNowMinuteMs();
  const ripple = useResolveClassNames("bg-subtle-strong");
  const { entry } = props;
  const category = storageCategory(entry);
  const named = entry.kind === "directory" || entry.kind === "file";
  const name = named ? entry.name : m(STORAGE_CATEGORY_LABEL[category]);
  const opens = opensInStorageMap(entry);
  const meta = [
    named && isTaggedStorageCategory(category) ? m(STORAGE_CATEGORY_LABEL[category]) : null,
    entry.tag?.title ?? null,
    named && entry.modifiedAt !== null
      ? gt`Changed ${{ age: relativeTime(new Date(entry.modifiedAt).toISOString(), nowMs, m) }} ago`
      : null,
  ].filter((part) => part !== null);
  const size = formatBytes(entry.bytes);
  return (
    <RowPressable
      accessibilityRole={opens ? "button" : undefined}
      accessibilityLabel={[name, size, ...meta].join(", ")}
      disabled={!opens}
      onPress={props.onOpen}
      android_ripple={{ color: ripple.backgroundColor }}
      unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
      className={cn("bg-grouped-card", props.separated && "border-t border-border-subtle")}
    >
      <View className="flex-row items-center gap-3 px-4 py-3">
        <View className="min-w-0 flex-1 gap-1.5">
          <View className="flex-row items-baseline gap-3">
            <Text textRole="body" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
              {name}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted" style={TABULAR}>
              {size}
            </Text>
          </View>
          <Meter share={props.share} className={STORAGE_CATEGORY_SWATCH_CLASS[category]} />
          {meta.length > 0 ? (
            <Text textRole="caption" numberOfLines={1} className="text-foreground-muted">
              {meta.join(" · ")}
            </Text>
          ) : null}
        </View>
        <Chevron visible={opens} />
      </View>
    </RowPressable>
  );
}

function VolumeRow(props: {
  readonly volume: StorageVolume;
  readonly lowSpacePercent: number;
  readonly separated: boolean;
  readonly onOpen: () => void;
}) {
  const ripple = useResolveClassNames("bg-subtle-strong");
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={props.volume.mountPath}
      onPress={props.onOpen}
      android_ripple={{ color: ripple.backgroundColor }}
      unstable_pressDelay={Platform.OS === "android" ? 50 : undefined}
      className={cn("bg-grouped-card", props.separated && "border-t border-border-subtle")}
    >
      <View className="flex-row items-center gap-3 px-4 py-3">
        <View className="min-w-0 flex-1 gap-1.5">
          <Text textRole="body" numberOfLines={1} className="text-foreground">
            {props.volume.mountPath}
          </Text>
          <VolumeMeter volume={props.volume} lowSpacePercent={props.lowSpacePercent} />
        </View>
        <Chevron visible />
      </View>
    </RowPressable>
  );
}
