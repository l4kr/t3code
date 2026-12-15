import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type StorageEntry,
  type StorageFolderRule,
  type StorageVolume,
} from "@t3tools/contracts";
import {
  opensInStorageMap,
  pathCrumbs,
  removeStorageRule,
  storageCategory,
  storageChildren,
  storageTone,
  upsertStorageRule,
  type StorageCategory,
} from "@t3tools/client-runtime/state/storageMap";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ListIcon, MapIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { storageMapEnvironment } from "~/state/storageMap";
import { useAtomCommand } from "~/state/use-atom-command";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Button } from "../ui/button";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { RefreshIcon } from "../ui/refresh-icon";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { STORAGE_CATEGORY_LABEL, STORAGE_CATEGORY_SWATCH_CLASS } from "./storageCategories";
import { StorageDetails, StorageRuleSummary } from "./StorageDetails";
import { StorageTreemap } from "./StorageTreemap";

export interface StorageSearch {
  readonly environment?: string;
  readonly path?: string;
}

export function storageSearchFromUrl(search: Record<string, unknown>): StorageSearch {
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  const environment = text(search.environment);
  const path = text(search.path);
  return {
    ...(environment === undefined ? {} : { environment }),
    ...(path === undefined ? {} : { path }),
  };
}

const TONE_TEXT = { error: "text-destructive", warning: "text-warning" } as const;
const TONE_BAR = { error: "bg-destructive", warning: "bg-warning" } as const;

function VolumeChip(props: {
  readonly volume: StorageVolume;
  readonly lowSpacePercent: number;
  readonly active: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const { volume } = props;
  const tone = storageTone(volume, props.lowSpacePercent);
  const used = volume.totalBytes <= 0 ? 0 : 1 - volume.freeBytes / volume.totalBytes;
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onSelect}
      className={cn(
        "flex min-w-40 cursor-pointer flex-col gap-1 rounded-md border px-2.5 py-1.5 text-left text-xs outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        props.active ? "border-primary/50 bg-accent/60" : "border-border",
      )}
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className="truncate font-medium">{volume.mountPath}</span>
        <span className={cn("shrink-0 tabular-nums", tone !== null && TONE_TEXT[tone])}>
          {gt`${{ free: formatBytes(volume.freeBytes) }} free`}
        </span>
      </span>
      <span className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <span
          className={cn(
            "block h-full rounded-full bg-foreground/50",
            tone !== null && TONE_BAR[tone],
          )}
          style={{ width: `${Math.round(used * 100)}%` }}
        />
      </span>
    </button>
  );
}

function Legend({ categories }: { readonly categories: ReadonlyArray<StorageCategory> }) {
  const m = useMessages();
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-muted-foreground">
      {categories.map((category) => (
        <span key={category} className="flex items-center gap-1">
          <span
            aria-hidden
            className={cn("size-2 rounded-xs", STORAGE_CATEGORY_SWATCH_CLASS[category])}
          />
          {m(STORAGE_CATEGORY_LABEL[category])}
        </span>
      ))}
    </div>
  );
}

function LowSpaceField(props: {
  readonly value: number;
  readonly disabled: boolean;
  readonly onCommit: (value: number) => void;
}) {
  const gt = useGT();
  const label = gt`Low space below (%)`;
  return (
    <label className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted-foreground">
        <T>Low space below (%)</T>
      </span>
      <NumberField
        key={props.value}
        defaultValue={props.value}
        min={1}
        max={50}
        step={1}
        size="sm"
        className="w-auto"
        disabled={props.disabled}
        onValueCommitted={(next) => {
          if (next !== null && next !== props.value) props.onCommit(next);
        }}
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={gt`Decrease ${{ label }}`} />
          <NumberFieldInput aria-label={label} size={3} className="w-auto grow-0 text-right" />
          <NumberFieldIncrement aria-label={gt`Increase ${{ label }}`} />
        </NumberFieldGroup>
      </NumberField>
    </label>
  );
}

function RulesList(props: {
  readonly rules: ReadonlyArray<StorageFolderRule>;
  readonly lowSpacePercent: number;
  readonly trimWhenLow: boolean | null;
  readonly canWrite: boolean;
  readonly saving: boolean;
  readonly onShow: (path: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onLowSpace: (value: number) => void;
  readonly onTrimWhenLow: (value: boolean) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-col gap-3">
      {props.rules.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No folder rules</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {props.rules.map((rule) => (
            <li key={rule.id} className="flex min-w-0 flex-col gap-0.5 text-xs">
              <button
                type="button"
                className="min-w-0 cursor-pointer truncate text-left font-medium outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => props.onShow(rule.path)}
              >
                {rule.path}
              </button>
              <span className="flex items-center justify-between gap-2 text-muted-foreground">
                <span className="min-w-0 truncate">
                  <StorageRuleSummary rule={rule} />
                </span>
                {props.canWrite ? (
                  <Button
                    size="micro"
                    variant="ghost-destructive"
                    disabled={props.saving}
                    onClick={() => props.onRemove(rule.id)}
                  >
                    <T>Remove</T>
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 border-t pt-3">
        <LowSpaceField
          value={props.lowSpacePercent}
          disabled={!props.canWrite || props.saving}
          onCommit={props.onLowSpace}
        />
        {props.trimWhenLow !== null && (
          <label className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">
              <T>Trim idle build output when space is low</T>
            </span>
            <Switch
              size="sm"
              aria-label={gt`Trim idle build output when space is low`}
              checked={props.trimWhenLow}
              disabled={!props.canWrite || props.saving}
              onCheckedChange={props.onTrimWhenLow}
            />
          </label>
        )}
      </div>
    </div>
  );
}

function StorageMapView(props: {
  readonly environmentId: EnvironmentId;
  readonly path: string | null;
  readonly view: "map" | "rules";
  readonly onNavigatePath: (path: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const rules = settings?.storageCleanup.folderRules ?? [];
  const lowSpacePercent = settings?.storageCleanup.lowSpacePercent ?? 10;
  const windowsHost =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.platform.os ===
    "windows";
  const trimWhenLow = windowsHost ? null : (settings?.storageCleanup.trimWhenLow ?? true);
  const overview = useEnvironmentQuery(
    storageMapEnvironment.overview({ environmentId, input: {} }),
  );
  const mapQuery = useEnvironmentQuery(
    canRead ? storageMapEnvironment.map({ environmentId, input: { path: props.path } }) : null,
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [hovered, setHovered] = useState<StorageEntry | null>(null);
  const map = mapQuery.data;
  const entries = map?.entries ?? [];
  const childrenByParent = storageChildren(entries);
  const root = entries.find((entry) => entry.path === map?.rootPath) ?? null;
  const tiles = root === null ? [] : (childrenByParent.get(root.path) ?? []);
  const selected =
    (selectedPath === null ? null : entries.find((entry) => entry.path === selectedPath)) ?? root;
  const volumes = overview.data?.volumes ?? [];
  const volume = map?.volume ?? null;
  const atVolumeRoot = root !== null && volume !== null && root.path === volume.mountPath;
  const usedRoot =
    root === null
      ? null
      : {
          ...root,
          bytes: Math.max(
            0,
            root.bytes -
              tiles.reduce((sum, tile) => sum + (tile.kind === "free" ? tile.bytes : 0), 0),
          ),
        };
  const categories = [
    ...new Set(
      tiles.flatMap((tile) => [
        storageCategory(tile),
        ...(childrenByParent.get(tile.path) ?? []).map(storageCategory),
      ]),
    ),
  ];

  const writeRules = async (patch: {
    readonly folderRules?: ReadonlyArray<StorageFolderRule>;
    readonly lowSpacePercent?: number;
    readonly trimWhenLow?: boolean;
  }) => {
    setSaving(true);
    const result = await updateSettings({
      environmentId,
      input: { patch: { storageCleanup: patch } },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not save storage settings` });
      return;
    }
    mapQuery.refresh();
  };

  const saveRule = (path: string, rule: StorageFolderRule | null) => {
    const existing = rules.find((entry) => entry.path === path);
    const next =
      rule === null
        ? existing === undefined
          ? rules
          : removeStorageRule(rules, existing.id)
        : upsertStorageRule(rules, rule);
    void writeRules({ folderRules: next });
  };

  const open = (entry: StorageEntry) => {
    if (!opensInStorageMap(entry)) return;
    setSelectedPath(null);
    props.onNavigatePath(entry.path);
  };

  if (!canRead) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        <T>This connection cannot read files on this machine.</T>
      </p>
    );
  }

  const crumbs = map === null || volume === null ? [] : pathCrumbs(map.rootPath, volume.mountPath);
  const scanning = map?.scanPhase === "scanning";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {volumes.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {volumes.map((entry) => (
            <VolumeChip
              key={entry.mountPath}
              volume={entry}
              lowSpacePercent={lowSpacePercent}
              active={volume?.mountPath === entry.mountPath}
              onSelect={() => {
                setSelectedPath(null);
                props.onNavigatePath(entry.roles.includes("home") ? null : entry.mountPath);
              }}
            />
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
        {crumbs.map((crumb, index) => (
          <span key={crumb.path} className="flex min-w-0 items-center gap-1">
            {index > 0 ? <span className="text-muted-foreground">/</span> : null}
            <button
              type="button"
              disabled={index === crumbs.length - 1}
              className="cursor-pointer truncate rounded px-1 outline-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:font-medium disabled:hover:bg-transparent"
              onClick={() => {
                setSelectedPath(null);
                props.onNavigatePath(
                  index === 0 && volume?.roles.includes("home") ? null : crumb.path,
                );
              }}
            >
              {crumb.name}
            </button>
          </span>
        ))}
        {root !== null ? (
          <span className="ms-auto text-muted-foreground tabular-nums">
            {formatBytes(usedRoot?.bytes ?? root.bytes)}
          </span>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
          {map === null || (scanning && tiles.length === 0) ? (
            <div className="flex h-[min(62vh,560px)] items-center justify-center gap-2 rounded-md border text-sm text-muted-foreground">
              {mapQuery.error !== null ? (
                <span className="text-destructive">{mapQuery.error}</span>
              ) : (
                <>
                  <Spinner className="size-4" />
                  <T>Scanning</T>
                </>
              )}
            </div>
          ) : (
            <StorageTreemap
              className="h-[min(62vh,560px)] rounded-md border bg-background"
              entries={tiles}
              childrenByParent={childrenByParent}
              selectedPath={selected?.path ?? null}
              onSelect={(entry) => setSelectedPath(entry.path)}
              onOpen={open}
              onHover={setHovered}
            />
          )}
          <div className="flex min-h-5 min-w-0 items-center justify-between gap-3 text-2xs text-muted-foreground">
            <span className="min-w-0 truncate">
              {hovered === null
                ? null
                : `${hovered.kind === "directory" || hovered.kind === "file" ? hovered.path : m(STORAGE_CATEGORY_LABEL[storageCategory(hovered)])} · ${formatBytes(hovered.bytes)}`}
            </span>
            {scanning && tiles.length > 0 ? (
              <span className="flex shrink-0 items-center gap-1">
                <Spinner className="size-3" />
                <T>Scanning</T>
              </span>
            ) : null}
          </div>
          <Legend categories={categories} />
        </div>
        <aside className="w-full shrink-0 rounded-md border p-3 lg:w-72">
          {props.view === "rules" ? (
            <RulesList
              rules={rules}
              lowSpacePercent={lowSpacePercent}
              trimWhenLow={trimWhenLow}
              canWrite={canWrite}
              saving={saving}
              onShow={(path) => {
                setSelectedPath(null);
                props.onNavigatePath(path);
              }}
              onRemove={(id) => void writeRules({ folderRules: removeStorageRule(rules, id) })}
              onLowSpace={(value) => void writeRules({ lowSpacePercent: value })}
              onTrimWhenLow={(value) => void writeRules({ trimWhenLow: value })}
            />
          ) : selected !== null ? (
            <StorageDetails
              key={selected.path}
              environmentId={environmentId}
              entry={selected.path === root?.path && usedRoot !== null ? usedRoot : selected}
              isRoot={selected.path === root?.path}
              volumeRoot={atVolumeRoot && selected.path === root?.path}
              rules={rules}
              canWrite={canWrite}
              saving={saving}
              onSaveRule={saveRule}
              onOpen={open}
              onShowPath={(path) => {
                setSelectedPath(null);
                props.onNavigatePath(path);
              }}
            />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

export function StoragePage() {
  const gt = useGT();
  const navigate = useNavigate();
  const search = useSearch({ from: "/_chat/storage" });
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const environmentId =
    connected.find((environment) => environment.environmentId === search.environment)
      ?.environmentId ??
    connected.find((environment) => environment.environmentId === primaryEnvironmentId)
      ?.environmentId ??
    connected[0]?.environmentId ??
    null;
  const [view, setView] = useState<"map" | "rules">("map");
  const rescan = useAtomCommand(storageMapEnvironment.rescan, { reportFailure: false });
  const mapRefresh = useEnvironmentQueryRefresh(
    environmentId === null
      ? null
      : storageMapEnvironment.map({ environmentId, input: { path: search.path ?? null } }),
  );
  const [rescanning, setRescanning] = useState(false);
  const label = connected.find((environment) => environment.environmentId === environmentId)?.label;

  const go = (next: StorageSearch) => {
    void navigate({ to: "/storage", search: next, replace: false });
  };

  return (
    <AppRouteModal label={gt`Storage`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-1 border-b ps-5 pe-2">
          <WorkspaceBreadcrumb ariaLabel={gt`Storage breadcrumb`} className="min-w-0">
            <WorkspaceBreadcrumbItem>
              <h1>
                <T>Storage</T>
              </h1>
            </WorkspaceBreadcrumbItem>
            {environmentId !== null ? (
              <>
                <WorkspaceBreadcrumbSeparator />
                <WorkspaceBreadcrumbItem current className="min-w-10 shrink">
                  {connected.length > 1 ? (
                    <Select
                      value={environmentId}
                      onValueChange={(value) => {
                        if (value !== null) go({ environment: value });
                      }}
                    >
                      <SelectTrigger
                        aria-label={gt`Machine`}
                        size="compact"
                        variant="ghost"
                        className="w-auto min-w-0"
                      >
                        <SelectValue>{label}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup alignItemWithTrigger={false}>
                        {connected.map((environment) => (
                          <SelectItem
                            key={environment.environmentId}
                            value={environment.environmentId}
                          >
                            {environment.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : (
                    <WorkspaceBreadcrumbText>{label}</WorkspaceBreadcrumbText>
                  )}
                </WorkspaceBreadcrumbItem>
              </>
            ) : null}
          </WorkspaceBreadcrumb>
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <ToggleGroup
              aria-label={gt`Storage view`}
              variant="segmented"
              value={[view]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "map" || value === "rules") setView(value);
              }}
            >
              <Toggle value="map" aria-label={gt`Map`}>
                <MapIcon />
              </Toggle>
              <Toggle value="rules" aria-label={gt`Folder rules`}>
                <ListIcon />
              </Toggle>
            </ToggleGroup>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Rescan`}
              aria-busy={rescanning}
              disabled={environmentId === null || rescanning}
              onClick={async () => {
                if (environmentId === null) return;
                setRescanning(true);
                const result = await rescan({
                  environmentId,
                  input: { path: search.path ?? null },
                });
                setRescanning(false);
                if (result._tag === "Success") mapRefresh.refresh();
              }}
            >
              <RefreshIcon size="sm" refreshing={rescanning} />
            </Button>
          </div>
          <AppRouteModalClose />
        </header>
        <ScrollArea className="min-h-0 flex-1" observeContent>
          <div className="flex min-h-full flex-col p-4 sm:p-5">
            {environmentId === null ? (
              <p className="py-12 text-center text-sm text-muted-foreground">
                <T>Connect a machine to see its storage.</T>
              </p>
            ) : (
              <StorageMapView
                key={`${environmentId}:${search.path ?? ""}`}
                environmentId={environmentId}
                path={search.path ?? null}
                view={view}
                onNavigatePath={(path) =>
                  go({
                    ...(search.environment === undefined
                      ? {}
                      : { environment: search.environment }),
                    ...(path === null ? {} : { path }),
                  })
                }
              />
            )}
          </div>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}
