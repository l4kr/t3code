import type { EnvironmentId, StorageVolume } from "@t3tools/contracts";
import { primaryVolume, storageTone } from "@t3tools/client-runtime/state/storageMap";
import { useNavigate } from "@tanstack/react-router";
import { HardDriveIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { formatBytes } from "~/lib/formatBytes";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { storageMapEnvironment } from "~/state/storageMap";
import { Button } from "../ui/button";
import { MachineMeter } from "./MachineMeter";

const TONE_TEXT = { error: "text-destructive", warning: "text-warning" } as const;
const TONE_BAR = { error: "bg-destructive", warning: "bg-warning" } as const;

function useStorageOverview(environmentId: EnvironmentId) {
  return useEnvironmentQuery(storageMapEnvironment.overview({ environmentId, input: {} })).data;
}

function usedPercent(volume: StorageVolume) {
  if (volume.totalBytes <= 0) return 0;
  return Math.round((1 - volume.freeBytes / volume.totalBytes) * 100);
}

export function MachineStorageIndicator({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const overview = useStorageOverview(environmentId);
  const volume = overview === null ? null : primaryVolume(overview.volumes);
  if (overview === null || volume === null) return null;
  return (
    <MachineMeter
      icon={HardDriveIcon}
      label={gt({ context: "machine load row label" })`Disk`}
      percent={usedPercent(volume)}
      value={gt`${{ free: formatBytes(volume.freeBytes) }} free of ${{ total: formatBytes(volume.totalBytes) }}`}
      tone={storageTone(volume, overview.lowSpacePercent)}
    />
  );
}

export function MachineStorageSection(props: {
  readonly environmentId: EnvironmentId;
  readonly onNavigated: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const overview = useStorageOverview(props.environmentId);
  if (overview === null || overview.volumes.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 border-t pt-1.5">
      {overview.volumes.map((volume) => {
        const tone = storageTone(volume, overview.lowSpacePercent);
        return (
          <div key={volume.mountPath} className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex min-w-0 items-center gap-1.5">
                <HardDriveIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{volume.mountPath}</span>
              </span>
              <span
                className={cn(
                  "shrink-0 tabular-nums",
                  tone !== null ? TONE_TEXT[tone] : "text-muted-foreground",
                )}
              >
                {gt`${{ free: formatBytes(volume.freeBytes) }} free of ${{ total: formatBytes(volume.totalBytes) }}`}
              </span>
            </div>
            <span className="ms-4.5 h-1 overflow-hidden rounded-full bg-foreground/10">
              <span
                className={cn(
                  "block h-full rounded-full bg-foreground/45",
                  tone !== null && TONE_BAR[tone],
                )}
                style={{ width: `${usedPercent(volume)}%` }}
              />
            </span>
          </div>
        );
      })}
      <div className="flex justify-end">
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            void navigate({ to: "/storage", search: { environment: props.environmentId } });
            props.onNavigated();
          }}
        >
          <T>Storage map</T>
        </Button>
      </div>
    </div>
  );
}
