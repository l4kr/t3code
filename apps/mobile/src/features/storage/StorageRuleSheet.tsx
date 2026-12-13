import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  ruleDraft,
  ruleFromDraft,
  storageFolder,
  storageFolderRules,
  type RuleDraft,
} from "@t3tools/client-runtime/state/storageMap";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type StorageFolderRule,
  type StorageRulePreview as StorageRulePreviewResult,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { part, plural, T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { NumberField } from "../../components/ui/NumberField";
import { RowPressable } from "../../components/ui/RowPressable";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { uuidv4 } from "../../lib/uuid";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { storageMapEnvironment } from "../../state/storageMap";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  STORAGE_RULE_ACTIONS,
  STORAGE_RULE_GIGABYTES,
  STORAGE_RULE_MAX_DAYS,
  STORAGE_RULE_PREVIEW_DELAY_MS,
  storagePathName,
  storageRuleChange,
  storageRuleFields,
  storageRulesAfter,
  storageRuleShowsPreview,
  withRuleAction,
} from "./storage-model";
import type { StorageRouteParams } from "./StorageRouteScreen";
import { useStorageRuleActionLabel, useStorageRuleSummary } from "./storageRuleText";

const TABULAR = { fontVariant: ["tabular-nums" as const] };

export function StorageRuleSheet({ route }: StaticScreenProps<StorageRouteParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId } = route.params;
  const path = route.params.path ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const rules =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.storageCleanup.folderRules ??
    null;
  const mapQuery = useEnvironmentQuery(
    canRead ? storageMapEnvironment.map({ environmentId, input: { path } }) : null,
  );
  const folder = storageFolder(mapQuery.data);
  const close = () => navigation.goBack();

  if (!canRead || folder === null || rules === null) {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader title={gt`Folder rule`} onClose={close} />
        <View className="flex-1 items-center justify-center px-6">
          {!canRead ? (
            <Text className="text-center text-base text-foreground-muted">
              <T>This connection cannot read files on this machine.</T>
            </Text>
          ) : mapQuery.error !== null ? (
            <Text selectable className="text-center text-sm text-danger-foreground">
              {mapQuery.error}
            </Text>
          ) : (
            <AppActivityIndicator colorClassName="accent-foreground-muted" />
          )}
        </View>
      </View>
    );
  }

  const { own, inherited } = storageFolderRules(folder.root, rules);
  return (
    <StorageRuleEditor
      key={`${folder.root.path}:${own === null ? "" : JSON.stringify(own)}`}
      environmentId={environmentId}
      name={folder.root.name}
      path={folder.root.path}
      rules={rules}
      own={own}
      inherited={inherited}
      canWrite={canWrite}
      onSaved={() => {
        mapQuery.refresh();
        close();
      }}
      onClose={close}
    />
  );
}

function StorageRuleEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly path: string;
  readonly rules: ReadonlyArray<StorageFolderRule>;
  readonly own: StorageFolderRule | null;
  readonly inherited: StorageFolderRule | null;
  readonly canWrite: boolean;
  readonly onSaved: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const actionLabel = useStorageRuleActionLabel();
  const summary = useStorageRuleSummary();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const [draft, setDraft] = useState<RuleDraft>(() => ruleDraft(props.own));
  const [ruleId] = useState(() => props.own?.id ?? uuidv4());
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const next = ruleFromDraft(draft, ruleId, props.path);
  const change = storageRuleChange(props.own, next);
  const fields = storageRuleFields(draft);
  const previewDraft = useDebouncedValue(draft, STORAGE_RULE_PREVIEW_DELAY_MS);
  const previewRule = ruleFromDraft(previewDraft, ruleId, props.path);
  const disabled = !props.canWrite || saving;
  const update = (patch: Partial<RuleDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const daysLabel = fields.days?.idle ? gt`Days idle` : gt`Days old`;

  const save = async () => {
    if (change === null || disabled || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    const result = await updateSettings({
      environmentId: props.environmentId,
      input: {
        patch: {
          storageCleanup: { folderRules: storageRulesAfter(props.rules, props.path, next) },
        },
      },
    });
    inFlight.current = false;
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not save storage settings`,
        error instanceof Error ? error.message : undefined,
      );
      return;
    }
    props.onSaved();
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={props.name}
        subtitle={props.path}
        onClose={props.onClose}
        confirm={
          change === null
            ? undefined
            : {
                label: change === "remove" ? gt`Remove rule` : gt`Save rule`,
                disabled,
                loading: saving,
                onPress: () => void save(),
              }
        }
      />
      <SheetScrollView contentContainerClassName="gap-6 px-5 pt-3">
        {!props.canWrite ? (
          <Text className="px-2 text-sm text-foreground-muted">
            <T>This connection cannot change settings on this machine.</T>
          </Text>
        ) : null}
        {props.own === null && props.inherited !== null ? (
          <ListSection>
            <ListRowLayout
              icon="folder"
              label={summary(props.inherited)}
              description={props.inherited.path}
            />
          </ListSection>
        ) : null}
        <ListSection>
          {STORAGE_RULE_ACTIONS.map((action, index) => (
            <ListChoiceRow
              key={action}
              label={actionLabel(action)}
              selected={draft.action === action}
              separated={index > 0}
              disabled={disabled}
              onPress={() => setDraft((current) => withRuleAction(current, action))}
            />
          ))}
        </ListSection>
        {fields.days !== null || fields.gigabytes || fields.onlyWhenLow ? (
          <ListSection>
            {fields.days !== null ? (
              <ListRowLayout
                label={daysLabel}
                disabled={disabled}
                accessory={
                  <NumberField
                    label={daysLabel}
                    min={fields.days.min}
                    max={STORAGE_RULE_MAX_DAYS}
                    value={draft.days}
                    disabled={disabled}
                    onValueChange={(days) => update({ days })}
                  />
                }
              />
            ) : null}
            {fields.gigabytes ? (
              <ListRowLayout
                label={gt`Max size (GB)`}
                disabled={disabled}
                accessory={
                  <NumberField
                    label={gt`Max size (GB)`}
                    min={STORAGE_RULE_GIGABYTES.min}
                    max={STORAGE_RULE_GIGABYTES.max}
                    step={STORAGE_RULE_GIGABYTES.step}
                    value={draft.gigabytes}
                    disabled={disabled}
                    onValueChange={(gigabytes) => update({ gigabytes })}
                  />
                }
              />
            ) : null}
            {fields.onlyWhenLow ? (
              <View
                className={
                  fields.days !== null || fields.gigabytes
                    ? "border-t border-border-subtle"
                    : undefined
                }
              >
                <ListToggleRow
                  label={gt`Only when space is low`}
                  value={draft.onlyWhenLow}
                  disabled={disabled}
                  onValueChange={(onlyWhenLow) => update({ onlyWhenLow })}
                />
              </View>
            ) : null}
          </ListSection>
        ) : null}
        {storageRuleShowsPreview(next) && previewRule !== null ? (
          <StorageRulePreview
            environmentId={props.environmentId}
            rule={previewRule}
            settling={previewDraft !== draft}
          />
        ) : null}
      </SheetScrollView>
    </View>
  );
}

function StorageRulePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: StorageFolderRule;
  readonly settling: boolean;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    storageMapEnvironment.previewRule({
      environmentId: props.environmentId,
      input: { rule: props.rule },
    }),
  );
  const [showSkipped, setShowSkipped] = useState(false);
  const [preview, setPreview] = useState<StorageRulePreviewResult | null>(query.data);
  if (query.data !== null && query.data !== preview) setPreview(query.data);
  if (query.error !== null) {
    return (
      <Text selectable className="px-2 text-sm text-danger-foreground">
        {query.error}
      </Text>
    );
  }
  if (preview === null) {
    return (
      <View className="items-start px-2">
        <AppActivityIndicator colorClassName="accent-foreground-muted" />
      </View>
    );
  }
  if (preview.blockedReason !== null) {
    return (
      <Text selectable className="px-2 text-sm text-danger-foreground">
        {preview.blockedReason}
      </Text>
    );
  }
  const skipped = preview.skipped.length;
  return (
    <View className={props.settling || query.data === null ? "gap-3 opacity-60" : "gap-3"}>
      <Text
        textRole="headline"
        className={preview.bytes > 0 ? "px-2 text-foreground" : "px-2 text-foreground-muted"}
        style={TABULAR}
      >
        {preview.bytes === 0
          ? gt`Nothing to free`
          : preview.wouldRunNow
            ? gt`Frees ${{ size: formatBytes(preview.bytes) }} now`
            : gt`Frees ${{ size: formatBytes(preview.bytes) }} when space is low`}
      </Text>
      {preview.samples.length > 0 || skipped > 0 ? (
        <ListSection>
          {preview.samples.map((sample, index) => (
            <View
              key={sample.path}
              className={
                index > 0
                  ? "flex-row items-center gap-3 border-t border-border-subtle px-4 py-3"
                  : "flex-row items-center gap-3 px-4 py-3"
              }
            >
              <Text textRole="body" numberOfLines={1} className="min-w-0 flex-1 text-foreground">
                {storagePathName(sample.path)}
              </Text>
              <Text textRole="footnote" className="text-foreground-muted" style={TABULAR}>
                {formatBytes(sample.bytes)}
              </Text>
            </View>
          ))}
          {skipped > 0 ? (
            <RowPressable
              accessibilityRole="button"
              accessibilityState={{ expanded: showSkipped }}
              onPress={() => setShowSkipped((current) => !current)}
              className={preview.samples.length > 0 ? "border-t border-border-subtle" : undefined}
            >
              <ListRowLayout
                icon="exclamationmark.shield"
                label={gt`${plural({ count: skipped }, { one: part`${{ count: skipped }} protected item`, other: part`${{ count: skipped }} protected items` })}`}
                accessory={
                  <SymbolView
                    name={showSkipped ? "chevron.up" : "chevron.down"}
                    size={16}
                    tintColorClassName="accent-chevron"
                    type="monochrome"
                    weight="semibold"
                  />
                }
              />
            </RowPressable>
          ) : null}
          {showSkipped
            ? preview.skipped.map((item) => (
                <View key={item.path} className="gap-0.5 border-t border-border-subtle px-4 py-3">
                  <Text textRole="body" numberOfLines={1} className="text-foreground">
                    {storagePathName(item.path)}
                  </Text>
                  <Text selectable textRole="footnote" className="text-foreground-muted">
                    {item.reason}
                  </Text>
                </View>
              ))
            : null}
        </ListSection>
      ) : null}
    </View>
  );
}
