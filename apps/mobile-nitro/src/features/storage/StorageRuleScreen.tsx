import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  removeStorageRule,
  ruleDraft,
  ruleFromDraft,
  type RuleDraft,
  type RuleDraftAction,
  sameRule,
  STORAGE_RULE_DAY_STEPS,
  STORAGE_RULE_GIGABYTE_STEPS,
  stepStorageRuleValue,
  upsertStorageRule,
} from "@t3tools/client-runtime/state/storageMap";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type StorageFolderRule,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg, part, plural } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { storageMapEnvironment, useStorageQuery } from "../../state/storageMap.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  ActionRow,
  ChoiceRow,
  Note,
  SettingsPage,
  TextBlock,
  ToggleRow,
} from "../settings/controls.tsx";
import { storageLastSegment, storageRuleActionLabel } from "./storageLabels.ts";

const RULE_ACTIONS: ReadonlyArray<RuleDraftAction> = ["none", "keep", "expire", "cap", "trim"];

function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(JSON.parse(key) as T), delayMs);
    return () => clearTimeout(timer);
  }, [key, delayMs]);
  return settled;
}

function StepperRow(props: {
  readonly title: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onStep: (direction: 1 | -1) => void;
}) {
  const theme = useTheme();
  const button = (direction: 1 | -1) => (
    <Pressable
      onPress={() => {
        if (!props.disabled) props.onStep(direction);
      }}
      layout={{ width: 36, height: 32, alignItems: "center", justifyContent: "center" }}
    >
      <Icon
        name={direction === 1 ? "plus" : "minus"}
        size={16}
        color={props.disabled ? theme.tertiary : theme.icon}
      />
    </Pressable>
  );
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 48,
        paddingLeft: 18,
        paddingRight: 12,
      }}
    >
      <Text fontSize={17} color={theme.foreground} layout={{ flex: 1 }}>
        {props.title}
      </Text>
      {button(-1)}
      <Text fontSize={17} color={theme.foreground} layout={{ minWidth: 56 }} textAlign="center">
        {props.value}
      </Text>
      {button(1)}
    </View>
  );
}

function RulePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: StorageFolderRule;
}) {
  const m = useMessages();
  const rule = useDebounced(props.rule, 350);
  const preview = useStorageQuery(
    storageMapEnvironment.previewRule({ environmentId: props.environmentId, input: { rule } }),
  );
  const [showSkipped, setShowSkipped] = useState(false);
  const data = preview.data;
  if (preview.error !== null) return <Note tone="danger">{preview.error}</Note>;
  if (data === null) {
    return (
      <View layout={{ alignItems: "center", paddingTop: 8, paddingBottom: 8 }}>
        <ActivityIndicator />
      </View>
    );
  }
  if (data.blockedReason !== null) return <Note tone="danger">{data.blockedReason}</Note>;
  const headline =
    data.bytes === 0
      ? m(msg("Nothing to free"))
      : data.wouldRunNow
        ? m(msg`Frees ${{ size: formatBytes(data.bytes) }} now`)
        : m(msg`Frees ${{ size: formatBytes(data.bytes) }} when space is low`);
  const count = data.skipped.length;
  return (
    <>
      <GroupedSection>
        <TextBlock
          title={headline}
          lines={data.samples.map(
            (sample) => `${storageLastSegment(sample.path)} · ${formatBytes(sample.bytes)}`,
          )}
        />
      </GroupedSection>
      {count === 0 ? null : (
        <GroupedSection>
          <ActionRow
            icon="lock.fill"
            title={m(
              msg`${plural(
                { count },
                {
                  one: part`${{ count }} protected item`,
                  other: part`${{ count }} protected items`,
                },
              )}`,
            )}
            onPress={() => setShowSkipped((current) => !current)}
          />
          {showSkipped
            ? data.skipped.map((skipped) => (
                <TextBlock
                  key={skipped.path}
                  title={storageLastSegment(skipped.path)}
                  lines={[skipped.reason]}
                />
              ))
            : null}
        </GroupedSection>
      )}
    </>
  );
}

export function StorageRuleScreen() {
  const { environmentId, path } = useRoute().params as SettingsRoutes["StorageRule"];
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  if (settings === null) {
    return (
      <>
        <NavigationBar title={{ text: storageLastSegment(path), subtitle: path }} />
        <View layout={{ flex: 1, alignItems: "center", paddingTop: 40 }}>
          <ActivityIndicator />
        </View>
      </>
    );
  }
  const rules = settings.storageCleanup.folderRules;
  const current = rules.find((rule) => rule.path === path) ?? null;
  return (
    <RuleEditor
      key={JSON.stringify(current)}
      environmentId={environmentId}
      path={path}
      rules={rules}
      current={current}
    />
  );
}

function RuleEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly rules: ReadonlyArray<StorageFolderRule>;
  readonly current: StorageFolderRule | null;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId, path, rules, current } = props;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [draft, setDraft] = useState<RuleDraft>(() => ruleDraft(current));
  const [ruleId] = useState(() => current?.id ?? randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = ruleFromDraft(draft, ruleId, path);
  const changed = !sameRule(next, current);
  const disabled = !canWrite || saving;
  const update = (patch: Partial<RuleDraft>) => setDraft((value) => ({ ...value, ...patch }));
  const daysTitle = draft.action === "trim" ? m(msg("Days idle")) : m(msg("Days old"));

  const save = () => {
    const folderRules =
      next === null
        ? current === null
          ? rules
          : removeStorageRule(rules, current.id)
        : upsertStorageRule(rules, next);
    setSaving(true);
    setError(null);
    void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch: { storageCleanup: { folderRules } } },
    }).then((result) => {
      setSaving(false);
      if (result._tag === "Failure") {
        setError(m(msg("Could not save storage settings")));
        return;
      }
      appAtomRegistry.refresh(storageMapEnvironment.map({ environmentId, input: { path } }));
      navigation.goBack();
    });
  };

  return (
    <>
      <NavigationBar title={{ text: storageLastSegment(path), subtitle: path }} />
      <SettingsPage>
        <GroupedSection>
          {RULE_ACTIONS.map((action) => (
            <ChoiceRow
              key={action}
              title={storageRuleActionLabel(m, action)}
              selected={draft.action === action}
              disabled={disabled}
              onPress={() =>
                update({
                  action,
                  days: action === "trim" && draft.action !== "trim" ? 7 : draft.days,
                })
              }
            />
          ))}
        </GroupedSection>
        {draft.action === "expire" || draft.action === "trim" || draft.action === "cap" ? (
          <GroupedSection>
            {draft.action === "cap" ? (
              <StepperRow
                title={m(msg("Max size"))}
                value={formatBytes(draft.gigabytes * 1024 ** 3)}
                disabled={disabled}
                onStep={(direction) =>
                  update({
                    gigabytes: stepStorageRuleValue(
                      draft.gigabytes,
                      STORAGE_RULE_GIGABYTE_STEPS,
                      direction,
                    ),
                  })
                }
              />
            ) : (
              <StepperRow
                title={daysTitle}
                value={String(draft.days)}
                disabled={disabled}
                onStep={(direction) =>
                  update({
                    days: Math.max(
                      draft.action === "trim" ? 1 : 0,
                      stepStorageRuleValue(draft.days, STORAGE_RULE_DAY_STEPS, direction),
                    ),
                  })
                }
              />
            )}
            <ToggleRow
              title={m(msg("Only when space is low"))}
              value={draft.onlyWhenLow}
              disabled={disabled}
              onChange={(onlyWhenLow) => update({ onlyWhenLow })}
            />
          </GroupedSection>
        ) : null}
        {next !== null && next.action !== "keep" ? (
          <RulePreview environmentId={environmentId} rule={next} />
        ) : null}
        {changed ? (
          <GroupedSection>
            <ActionRow
              icon={next === null ? "trash" : "checkmark"}
              title={next === null ? m(msg("Remove rule")) : m(msg("Save rule"))}
              busy={saving}
              disabled={!canWrite}
              onPress={save}
            />
          </GroupedSection>
        ) : null}
        {error === null ? null : <Note tone="danger">{error}</Note>}
      </SettingsPage>
    </>
  );
}
