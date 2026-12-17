import {
  AuthSettingsWriteScope,
  EnvironmentId,
  MAX_SIMULATORS,
  type MachineActivity,
  type MachineQueueEntry,
  type MachineQueueSnapshot,
  type MachineReservationChange,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { LockKeyhole, Gamepad2, ListOrdered, Minus, Plus, Smartphone } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { useEnvironments } from "~/state/environments";
import { machineActivityEnvironment } from "~/state/machineActivity";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { useQuietThreadShell, useThreadShell } from "~/state/entities";
import { Input } from "../ui/input";
import { Button, InlineButton } from "../ui/button";

function simulatorCount(activity: MachineActivity) {
  const devices = new Set(activity.devices.map((device) => device.id));
  for (const entry of activity.queue?.active ?? []) {
    if (entry.deviceId) devices.add(entry.deviceId);
  }
  return devices.size;
}

export function QueueStatus({ activity }: { readonly activity: MachineActivity }) {
  const gt = useGT();
  const queue = activity.queue;
  const game = queue?.active.some((entry) => entry.kind === "game");
  const devices = simulatorCount(activity);
  const waiting = (queue?.waiting.length ?? 0) + (queue?.waitingRuns?.length ?? 0);
  const hold = queue?.reservation ?? activity.knownReservation;
  if (!game && !devices && !waiting && !hold && !activity.queueUnavailable) return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-foreground tabular-nums">
      {hold ? (
        <LockKeyhole className="size-3.5 text-warning" role="img" aria-label={gt`Reserved`} />
      ) : null}
      {activity.queueUnavailable ? (
        <span className="text-warning">{gt`Unknown`}</span>
      ) : game ? (
        <Gamepad2 className="size-3.5 text-primary" role="img" aria-label={gt`Exclusive game`} />
      ) : devices > 0 ? (
        <span className="inline-flex items-center gap-0.5" aria-label={gt`Simulators`}>
          <Smartphone className="size-3" aria-hidden />
          {devices}
          {queue ? `/${queue.simulatorLimit}` : null}
        </span>
      ) : null}
      {waiting > 0 ? (
        <span className="inline-flex items-center gap-0.5 text-warning" aria-label={gt`Waiting`}>
          <ListOrdered className="size-3" aria-hidden />
          {waiting}
        </span>
      ) : null}
    </span>
  );
}

function QueueOwner({
  entry,
  onClose,
}: {
  readonly entry: Pick<MachineQueueEntry, "threadId" | "environmentId" | "title">;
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

function WaitingRun({
  threadId,
  environmentId,
  onClose,
}: {
  threadId: ThreadId;
  environmentId: EnvironmentId;
  onClose: () => void;
}) {
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  return (
    <QueueOwner
      entry={{ threadId, environmentId, title: shell?.title ?? threadId }}
      onClose={onClose}
    />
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
  readonly queue: MachineQueueSnapshot | undefined;
  readonly activity: MachineActivity;
  readonly environmentId: EnvironmentId;
  readonly refresh: () => void;
  readonly onClose: () => void;
  readonly device: (deviceId: string) => ReactNode;
  readonly stopAll: ReactNode;
}) {
  const gt = useGT();
  const m = useMessages();
  const canEdit = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const game = queue?.active.some((entry) => entry.kind === "game") ?? false;
  const simulators = simulatorCount(activity);
  const queuedDeviceIds = new Set(queue?.active.map((entry) => entry.deviceId));
  const unqueuedDevices = activity.devices.filter((entry) => !queuedDeviceIds.has(entry.id));
  const configure = useAtomCommand(machineActivityEnvironment.configureQueue, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = useThreadRouteTarget();
  const current =
    target?.kind === "server" && target.threadRef.environmentId === environmentId
      ? target.threadRef
      : null;
  const thread = useQuietThreadShell(current);
  const [duration, setDuration] = useState("60");
  const minutes = Number(duration);
  const hold = queue?.reservation ?? activity.knownReservation;
  const unreadable = activity.unreadableReservation;
  const activeRunId = thread?.runtime?.activeRunId;
  const busy =
    hold &&
    (queue?.active.some(
      (entry) =>
        (entry.environmentId !== hold.environmentId || entry.threadId !== hold.threadId) &&
        (hold.scope === "machine" || entry.kind === "simulator"),
    ) ||
      unqueuedDevices.length > 0 ||
      (hold.scope === "machine" &&
        activity.threads?.some((worker) => worker.threadId !== hold.threadId)));
  const disabled =
    !canEdit || saving || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440;
  const change = async (
    input: { reservation: MachineReservationChange } | { simulatorLimit: number },
  ) => {
    setSaving(true);
    setError(null);
    const result = await configure({
      environmentId,
      input,
    });
    if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    else refresh();
    setSaving(false);
  };
  return (
    <section className="mb-1.5 flex flex-col gap-2 border-b pb-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">
          <T>Machine queue</T>
        </h3>
        {queue ? (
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
                onClick={() => void change({ simulatorLimit: queue.simulatorLimit - 1 })}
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
                onClick={() => void change({ simulatorLimit: queue.simulatorLimit + 1 })}
              >
                <Plus />
              </Button>
            </div>
          </div>
        ) : (
          <span className="text-warning">
            <T>Unknown</T>
          </span>
        )}
      </div>
      {queue ? (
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
      ) : null}
      {unreadable && canEdit ? (
        <Button
          size="xs"
          variant="outline"
          disabled={saving}
          onClick={() =>
            void change({ reservation: { action: "clearUnreadable", id: unreadable } })
          }
        >
          <T>End reservation</T>
        </Button>
      ) : null}
      {(queue?.supportsReservations || activity.knownReservation) && (canEdit || hold) ? (
        <div className="flex flex-col gap-1.5 border-t pt-2">
          {hold ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="max-w-full truncate font-medium">
                {hold.title || gt`Personal use`}
              </span>
              <span className="text-muted-foreground">
                {hold.scope === "machine" ? gt`Machine` : gt`Simulators`} ·{" "}
                {hold.untilRunEnds
                  ? gt`Until this run ends`
                  : new Date(hold.expiresAt).toLocaleString(undefined, {
                      weekday: "short",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
              </span>
              {busy ? (
                <span className="text-warning">
                  <T>Waiting for active work</T>
                </span>
              ) : null}
              {hold.scope === "machine" && queue && (!queue.waitingRuns || !activity.threads) ? (
                <span className="text-muted-foreground">
                  <T>Unknown</T>
                </span>
              ) : null}
            </div>
          ) : null}
          {queue?.waitingRuns?.length ? (
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">
                <T>Waiting</T>
              </span>
              {queue.waitingRuns.map((threadId) => (
                <WaitingRun
                  key={threadId}
                  threadId={threadId}
                  environmentId={environmentId}
                  onClose={onClose}
                />
              ))}
            </div>
          ) : null}
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {hold?.untilRunEnds ? null : (
                <label className="flex items-center gap-1">
                  <div className="w-16">
                    <Input
                      size="compact"
                      type="number"
                      min={1}
                      max={1440}
                      step={1}
                      aria-label={gt`Minutes`}
                      value={duration}
                      onChange={(event) => setDuration(event.target.value)}
                    />
                  </div>
                  <T>Minutes</T>
                </label>
              )}
              {hold ? (
                <>
                  {hold.untilRunEnds ? null : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        void change({ reservation: { action: "extend", id: hold.id, minutes } })
                      }
                    >
                      <T>Extend</T>
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={() => void change({ reservation: { action: "end", id: hold.id } })}
                  >
                    <T>End reservation</T>
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      void change({
                        reservation: { action: "reserve", scope: "machine", minutes },
                      })
                    }
                  >
                    <T>Reserve for me</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      void change({
                        reservation: { action: "reserve", scope: "simulators", minutes },
                      })
                    }
                  >
                    <T>Hold simulators</T>
                  </Button>
                  {current && activeRunId ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={saving}
                      onClick={() =>
                        void change({
                          reservation: {
                            action: "reserveRun",
                            scope: "machine",
                            runId: activeRunId,
                            threadId: current.threadId,
                          },
                        })
                      }
                    >
                      <T>Reserve for this run</T>
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          <span className="text-2xs text-muted-foreground">
            <T>Applies to new managed work. Existing jobs and external shells can still run.</T>
          </span>
        </div>
      ) : null}
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
      {(queue ? [queue.active, queue.waiting] : []).map((entries, group) => {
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
    </section>
  );
}
