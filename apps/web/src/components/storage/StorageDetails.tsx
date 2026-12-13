import type {
  EnvironmentId,
  StorageEntry,
  StorageFolderRule,
  StorageRulePreview,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { formatBytes } from "~/lib/formatBytes";
import { cn, randomUUID } from "~/lib/utils";
import { storageMapEnvironment } from "~/state/storageMap";
import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { STORAGE_CATEGORY_LABEL, STORAGE_CATEGORY_SWATCH_CLASS } from "./storageCategories";
import {
  opensInStorageMap,
  ruleDraft,
  ruleFromDraft,
  sameRule,
  storageCategory,
  storageFolderRules,
  type RuleDraft,
  type RuleDraftAction,
} from "@t3tools/client-runtime/state/storageMap";

const RULE_ACTIONS: ReadonlyArray<RuleDraftAction> = ["none", "keep", "expire", "cap", "trim"];

function useActionLabel() {
  const gt = useGT();
  return (action: RuleDraftAction) =>
    action === "none"
      ? gt({ context: "storage folder rule" })`No rule`
      : action === "keep"
        ? gt({ context: "storage folder rule, never clean this folder" })`Keep`
        : action === "expire"
          ? gt({ context: "storage folder rule" })`Delete old items`
          : action === "cap"
            ? gt({ context: "storage folder rule" })`Size cap`
            : gt({ context: "storage folder rule" })`Trim build output`;
}

function useRuleSummary() {
  const gt = useGT();
  return (rule: StorageFolderRule) => {
    const base =
      rule.action === "keep"
        ? gt({ context: "storage folder rule summary" })`Never clean`
        : rule.action === "expire"
          ? gt`Delete items older than ${plural({ count: rule.days ?? 0 }, { one: part`${{ count: rule.days ?? 0 }} day`, other: part`${{ count: rule.days ?? 0 }} days` })}`
          : rule.action === "cap"
            ? gt`Keep under ${{ size: formatBytes(rule.maxBytes ?? 0) }}`
            : gt`Trim build output idle ${plural({ count: rule.days ?? 0 }, { one: part`${{ count: rule.days ?? 0 }} day`, other: part`${{ count: rule.days ?? 0 }} days` })}`;
    return rule.onlyWhenLow ? gt`${{ rule: base }} · when space is low` : base;
  };
}

export function StorageRuleSummary({ rule }: { readonly rule: StorageFolderRule }) {
  const summary = useRuleSummary();
  return <>{summary(rule)}</>;
}

function DaysField(props: {
  readonly value: number;
  readonly label: string;
  readonly min: number;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  const gt = useGT();
  return (
    <NumberField
      value={props.value}
      min={props.min}
      max={3650}
      step={1}
      size="sm"
      className="w-auto"
      disabled={props.disabled}
      onValueChange={(next) => {
        if (next !== null) props.onChange(next);
      }}
    >
      <NumberFieldGroup>
        <NumberFieldDecrement aria-label={gt`Decrease ${{ label: props.label }}`} />
        <NumberFieldInput aria-label={props.label} size={5} className="w-auto grow-0 text-right" />
        <NumberFieldIncrement aria-label={gt`Increase ${{ label: props.label }}`} />
      </NumberFieldGroup>
    </NumberField>
  );
}

function PreviewLine(props: {
  readonly environmentId: EnvironmentId;
  readonly rule: StorageFolderRule;
}) {
  const gt = useGT();
  const debounced = useDebouncedValue(props.rule, 350);
  const query = useEnvironmentQuery(
    storageMapEnvironment.previewRule({
      environmentId: props.environmentId,
      input: { rule: debounced },
    }),
  );
  const preview: StorageRulePreview | null = query.data;
  const [showSkipped, setShowSkipped] = useState(false);
  if (query.error !== null) return <p className="text-xs text-destructive">{query.error}</p>;
  if (preview === null) return <p className="text-xs text-muted-foreground">…</p>;
  if (preview.blockedReason !== null) {
    return <p className="text-xs text-destructive">{preview.blockedReason}</p>;
  }
  return (
    <div className="flex flex-col gap-1 text-xs">
      <p
        className={cn(
          "tabular-nums",
          preview.bytes > 0 ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {preview.bytes === 0
          ? gt`Nothing to free`
          : preview.wouldRunNow
            ? gt`Frees ${{ size: formatBytes(preview.bytes) }} now`
            : gt`Frees ${{ size: formatBytes(preview.bytes) }} when space is low`}
      </p>
      {preview.samples.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-muted-foreground">
          {preview.samples.map((sample) => (
            <li key={sample.path} className="flex justify-between gap-2">
              <span className="min-w-0 truncate">
                {sample.path.split(/[\\/]/).filter(Boolean).at(-1) ?? sample.path}
              </span>
              <span className="shrink-0 tabular-nums">{formatBytes(sample.bytes)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {preview.skipped.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <InlineButton
            tone="muted"
            className="self-start"
            aria-expanded={showSkipped}
            onClick={() => setShowSkipped((current) => !current)}
          >
            {gt`${plural({ count: preview.skipped.length }, { one: part`${{ count: preview.skipped.length }} protected item`, other: part`${{ count: preview.skipped.length }} protected items` })}`}
          </InlineButton>
          {showSkipped ? (
            <ul className="flex flex-col gap-0.5 text-muted-foreground">
              {preview.skipped.map((skipped) => (
                <li key={skipped.path} className="min-w-0">
                  <span className="block truncate">
                    {skipped.path.split(/[\\/]/).filter(Boolean).at(-1) ?? skipped.path}
                  </span>
                  <span className="block truncate text-2xs">{skipped.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RuleEditor(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly rule: StorageFolderRule | null;
  readonly canWrite: boolean;
  readonly saving: boolean;
  readonly onSave: (rule: StorageFolderRule | null) => void;
}) {
  const gt = useGT();
  const actionLabel = useActionLabel();
  const [draft, setDraft] = useState<RuleDraft>(() => ruleDraft(props.rule));
  const [ruleId] = useState(() => props.rule?.id ?? randomUUID());
  const next = ruleFromDraft(draft, ruleId, props.path);
  const changed = !sameRule(next, props.rule);
  const disabled = !props.canWrite || props.saving;
  const update = (patch: Partial<RuleDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const daysLabel = draft.action === "trim" ? gt`Days idle` : gt`Days old`;
  return (
    <div className="flex flex-col gap-2">
      <Select
        value={draft.action}
        disabled={disabled}
        onValueChange={(value) => {
          if (value === null) return;
          const action = value as RuleDraftAction;
          update({
            action,
            days: action === "trim" && draft.action !== "trim" ? 7 : draft.days,
          });
        }}
      >
        <SelectTrigger size="sm" aria-label={gt`Folder rule`}>
          <SelectValue>{actionLabel(draft.action)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {RULE_ACTIONS.map((action) => (
            <SelectItem key={action} value={action}>
              {actionLabel(action)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {draft.action === "expire" || draft.action === "trim" ? (
        <label className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{daysLabel}</span>
          <DaysField
            value={draft.days}
            min={draft.action === "trim" ? 1 : 0}
            label={daysLabel}
            disabled={disabled}
            onChange={(days) => update({ days })}
          />
        </label>
      ) : null}
      {draft.action === "cap" ? (
        <label className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            <T>Max size (GB)</T>
          </span>
          <DaysField
            value={draft.gigabytes}
            min={1}
            label={gt`Max size (GB)`}
            disabled={disabled}
            onChange={(gigabytes) => update({ gigabytes })}
          />
        </label>
      ) : null}
      {draft.action !== "none" && draft.action !== "keep" ? (
        <label className="flex items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            <T>Only when space is low</T>
          </span>
          <Switch
            checked={draft.onlyWhenLow}
            disabled={disabled}
            onCheckedChange={(onlyWhenLow) => update({ onlyWhenLow })}
          />
        </label>
      ) : null}
      {next !== null && next.action !== "keep" ? (
        <PreviewLine environmentId={props.environmentId} rule={next} />
      ) : null}
      {changed ? (
        <div className="flex gap-2">
          <Button size="xs" disabled={disabled} onClick={() => props.onSave(next)}>
            {next === null ? <T>Remove rule</T> : <T>Save rule</T>}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.saving}
            onClick={() => setDraft(ruleDraft(props.rule))}
          >
            <T>Cancel</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function StorageDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: StorageEntry;
  readonly isRoot: boolean;
  readonly volumeRoot: boolean;
  readonly rules: ReadonlyArray<StorageFolderRule>;
  readonly canWrite: boolean;
  readonly saving: boolean;
  readonly onSaveRule: (path: string, rule: StorageFolderRule | null) => void;
  readonly onOpen: (entry: StorageEntry) => void;
  readonly onShowPath: (path: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const nowIso = useNowMinute();
  const summary = useRuleSummary();
  const { entry } = props;
  const category = storageCategory(entry);
  const { own, inherited } = storageFolderRules(entry, props.rules);
  const named = entry.kind === "directory" || entry.kind === "file";
  const tag = entry.tag;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden
            className={cn("size-2.5 shrink-0 rounded-xs", STORAGE_CATEGORY_SWATCH_CLASS[category])}
          />
          <h2 className="min-w-0 truncate font-medium text-sm">
            {named ? entry.name : m(STORAGE_CATEGORY_LABEL[category])}
          </h2>
        </div>
        {named ? <p className="break-all text-2xs text-muted-foreground">{entry.path}</p> : null}
      </div>
      <div className="flex flex-col">
        <span className="font-semibold text-2xl tabular-nums">{formatBytes(entry.bytes)}</span>
        {named && entry.modifiedAt !== null ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt`Changed ${{ age: formatRelativeTimeLabel(new Date(entry.modifiedAt).toISOString(), Date.parse(nowIso), m) }}`}
          </span>
        ) : null}
      </div>
      {tag !== null ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <Badge variant="secondary" size="sm">
            {m(STORAGE_CATEGORY_LABEL[category])}
          </Badge>
          {tag.threadId !== null ? (
            <span className="min-w-0 truncate">
              <InlineButton
                onClick={() => {
                  const threadRef = scopeThreadRef(props.environmentId, tag.threadId!);
                  void router.navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(threadRef),
                  });
                }}
              >
                {tag.title ?? gt`Open thread`}
              </InlineButton>
            </span>
          ) : null}
        </div>
      ) : null}
      {!props.isRoot && opensInStorageMap(entry) ? (
        <Button
          size="xs"
          variant="outline"
          className="self-start"
          onClick={() => props.onOpen(entry)}
        >
          <T>Open</T>
        </Button>
      ) : null}
      {entry.kind === "directory" && !props.volumeRoot ? (
        <div className="flex flex-col gap-2 border-t pt-3">
          {inherited !== null ? (
            <div className="flex min-w-0 flex-col gap-0.5 text-xs">
              <span className="text-muted-foreground">{summary(inherited)}</span>
              <span className="min-w-0 truncate">
                <InlineButton onClick={() => props.onShowPath(inherited.path)}>
                  {inherited.path}
                </InlineButton>
              </span>
            </div>
          ) : null}
          <RuleEditor
            key={`${entry.path}:${own?.id ?? "none"}:${own === null ? "" : JSON.stringify(own)}`}
            environmentId={props.environmentId}
            path={entry.path}
            rule={own}
            canWrite={props.canWrite}
            saving={props.saving}
            onSave={(rule) => props.onSaveRule(entry.path, rule)}
          />
        </div>
      ) : null}
    </div>
  );
}
