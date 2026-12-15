import {
  AuthSettingsWriteScope,
  EnvironmentId,
  MAX_SIMULATORS,
  type MachineActivity,
  type MachineQueueEntry,
  type MachineQueueSnapshot,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { Gamepad2, ListOrdered, Minus, Plus, Smartphone, SmartphoneCharging } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { machineActivityEnvironment } from "~/state/machineActivity";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button, InlineButton } from "../ui/button";

function simulatorCount(activity: MachineActivity) {
  const devices = new Set(activity.devices.map((device) => device.id));
  for (const entry of activity.queue?.active ?? []) {
    if (entry.deviceId) devices.add(entry.deviceId);
  }
  return devices.size;
}

interface RealDeviceRow {
  readonly key: string;
  readonly name: string;
  readonly entry: MachineQueueEntry | undefined;
}

function realDeviceRows(
  activity: MachineActivity,
  queue: MachineQueueSnapshot,
): ReadonlyArray<RealDeviceRow> {
  const users = queue.devices ?? [];
  const known = activity.realDevices ?? [];
  return [
    ...known.flatMap((device): ReadonlyArray<RealDeviceRow> => {
      const using = users.filter((entry) => entry.deviceId === device.id);
      return using.length
        ? using.map((entry) => ({ key: entry.id, name: device.name, entry }))
        : [{ key: device.id, name: device.name, entry: undefined }];
    }),
    ...users
      .filter((entry) => !known.some((device) => device.id === entry.deviceId))
      .map((entry) => ({ key: entry.id, name: entry.label || entry.deviceId || "", entry })),
  ];
}

export function QueueStatus({ activity }: { readonly activity: MachineActivity }) {
  const gt = useGT();
  const queue = activity.queue;
  const game = queue?.active.some((entry) => entry.kind === "game");
  const devices = simulatorCount(activity);
  const realInUse = new Set(queue?.devices?.map((entry) => entry.deviceId)).size;
  if (!queue && !devices) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
      {realInUse > 0 ? (
        <span
          className="inline-flex items-center gap-1 text-foreground"
          aria-label={gt`Real devices in use`}
        >
          <SmartphoneCharging className="size-3" aria-hidden />
          {realInUse}
        </span>
      ) : null}
      {game ? (
        <span
          className="inline-flex items-center gap-1 text-primary"
          aria-label={gt`Exclusive game`}
        >
          <Gamepad2 className="size-3.5" aria-hidden />
          1/1
        </span>
      ) : (
        <span
          className={cn("inline-flex items-center gap-1", devices > 0 && "text-foreground")}
          aria-label={gt`Simulators`}
        >
          <Smartphone className="size-3" aria-hidden />
          {devices}
          {queue ? `/${queue.simulatorLimit}` : null}
        </span>
      )}
      {queue?.waiting.length ? (
        <span
          className="inline-flex items-center gap-1 rounded bg-warning/10 px-1 text-warning"
          aria-label={gt`Waiting`}
        >
          <ListOrdered className="size-3" aria-hidden />
          {queue.waiting.length}
        </span>
      ) : null}
    </span>
  );
}

function QueueOwner({
  entry,
  onClose,
}: {
  readonly entry: MachineQueueEntry;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { environments } = useEnvironments();
  const title = entry.title || entry.threadId;
  const source = environments.find((env) => env.environmentId === entry.environmentId);
  if (!source) return <span className="truncate">{title}</span>;
  return (
    <InlineButton
      onClick={() => {
        const target = scopeThreadRef(EnvironmentId.make(entry.environmentId), entry.threadId);
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target),
        });
        onClose();
      }}
    >
      <span className="truncate">{title}</span>
    </InlineButton>
  );
}

function Capacity({
  label,
  used,
  limit,
  blocked,
  icon: Icon,
}: {
  readonly label: string;
  readonly used: number;
  readonly limit: number;
  readonly blocked: boolean;
  readonly icon: typeof Gamepad2;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className={cn("flex items-center gap-1.5 text-2xs", blocked && "text-muted-foreground")}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
        <span className="ml-auto tabular-nums">
          {used}/{limit}
        </span>
      </div>
      <div aria-hidden className="flex gap-0.5">
        {Array.from({ length: limit }, (_, index) => (
          <div
            key={index}
            className={cn(
              "h-1 flex-1 rounded-full",
              index < used
                ? "bg-success"
                : blocked
                  ? "bg-muted-foreground/10"
                  : "bg-muted-foreground/25",
            )}
          />
        ))}
      </div>
    </div>
  );
}

export function MachineQueue({
  activity,
  queue,
  environmentId,
  refresh,
  onClose,
  device,
  stopAll,
}: {
  readonly queue: MachineQueueSnapshot;
  readonly activity: MachineActivity;
  readonly environmentId: EnvironmentId;
  readonly refresh: () => void;
  readonly onClose: () => void;
  readonly device: (deviceId: string) => ReactNode;
  readonly stopAll: ReactNode;
}) {
  const gt = useGT();
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const game = queue.active.some((entry) => entry.kind === "game");
  const simulators = simulatorCount(activity);
  const realDevices = realDeviceRows(activity, queue);
  const queuedDeviceIds = new Set(queue.active.map((entry) => entry.deviceId));
  const unqueuedDevices = activity.devices.filter((entry) => !queuedDeviceIds.has(entry.id));
  const configure = useAtomCommand(machineActivityEnvironment.configureQueue, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changeLimit = async (delta: number) => {
    setSaving(true);
    setError(null);
    const result = await configure({
      environmentId,
      input: { simulatorLimit: queue.simulatorLimit + delta },
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause));
    else refresh();
    setSaving(false);
  };
  return (
    <section className="mb-1.5 flex flex-col gap-2 border-b pb-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">
          <T>Machine queue</T>
        </h3>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">
            <T>Simulator limit</T>
          </span>
          <div className="flex items-center rounded-md border bg-background/50">
            <Button
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Decrease simulator limit`}
              disabled={!canEdit || saving || queue.simulatorLimit <= 0}
              onClick={() => void changeLimit(-1)}
            >
              <Minus />
            </Button>
            <span className="min-w-4 text-center font-medium tabular-nums">
              {queue.simulatorLimit}
            </span>
            <Button
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Increase simulator limit`}
              disabled={!canEdit || saving || queue.simulatorLimit >= MAX_SIMULATORS}
              onClick={() => void changeLimit(1)}
            >
              <Plus />
            </Button>
          </div>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 py-0.5">
        <Capacity
          icon={Gamepad2}
          label={gt`Exclusive game`}
          used={Number(game)}
          limit={1}
          blocked={simulators > 0}
        />
        <Capacity
          icon={Smartphone}
          label={gt`Simulators`}
          used={simulators}
          limit={queue.simulatorLimit}
          blocked={game}
        />
      </div>
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
      {[queue.active, queue.waiting].map((entries, group) => {
        const waiting = group === 1;
        if (!entries.length && (waiting || !unqueuedDevices.length)) return null;
        const label = waiting ? gt`Waiting` : gt`Running`;
        return (
          <div key={label} className="flex flex-col gap-1">
            <span className="text-2xs font-medium text-muted-foreground">{label}</span>
            <ol aria-label={label} className="flex flex-col gap-1">
              {entries.map((entry, index) => {
                const Icon = entry.kind === "game" ? Gamepad2 : Smartphone;
                const running = !waiting && entry.deviceId ? device(entry.deviceId) : null;
                return (
                  <li key={entry.id} className="flex min-w-0 flex-col gap-1">
                    <div className="flex h-5 min-w-0 items-center gap-1.5">
                      <span className="flex w-4 shrink-0 justify-center text-2xs text-muted-foreground tabular-nums">
                        {waiting ? (
                          index + 1
                        ) : (
                          <span className="size-1.5 rounded-full bg-success" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        <QueueOwner entry={entry} onClose={onClose} />
                      </span>
                      {running ? null : (
                        <span className="flex max-w-[46%] items-center gap-1 text-muted-foreground">
                          <Icon className="size-3.5 shrink-0" aria-hidden />
                          <span className="truncate">
                            {entry.kind === "game" ? gt`Exclusive game` : entry.label}
                          </span>
                        </span>
                      )}
                    </div>
                    {running ? (
                      <div className="flex min-w-0 items-center justify-between gap-2 pl-5.5">
                        {running}
                      </div>
                    ) : null}
                  </li>
                );
              })}
              {waiting
                ? null
                : unqueuedDevices.map((entry) => (
                    <li key={entry.pid} className="flex h-5 min-w-0 items-center gap-1.5">
                      <span className="flex w-4 shrink-0 justify-center">
                        <span className="size-1.5 rounded-full bg-success" />
                      </span>
                      <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                        {device(entry.id)}
                      </div>
                    </li>
                  ))}
            </ol>
            {waiting ? null : stopAll}
          </div>
        );
      })}
      {realDevices.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Real devices</T>
          </span>
          <ul aria-label={gt`Real devices`} className="flex flex-col gap-1">
            {realDevices.map((row) => (
              <li key={row.key} className="flex h-5 min-w-0 items-center gap-1.5">
                <span className="flex w-4 shrink-0 justify-center">
                  {row.entry && <span className="size-1.5 rounded-full bg-success" />}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {row.entry ? (
                    <QueueOwner entry={row.entry} onClose={onClose} />
                  ) : (
                    <span className="text-muted-foreground">
                      {gt({ context: "a device nobody is using" })`Free`}
                    </span>
                  )}
                </span>
                <span className="flex max-w-[46%] items-center gap-1 text-muted-foreground">
                  <SmartphoneCharging className="size-3.5 shrink-0" aria-hidden />
                  <span className="truncate">{row.name}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
