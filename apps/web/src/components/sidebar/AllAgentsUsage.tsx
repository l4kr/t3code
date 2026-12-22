import { useAtomValue } from "@effect/atom-react";
import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { Link } from "@tanstack/react-router";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { GaugeIcon, TrendingUpIcon } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useShelfDockStore } from "../../shelfDockStore";
import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  LimitRow,
  limitReading,
  limitValueColor,
  openUsageLimits,
  type UsageTone,
} from "../chat/ThreadDetailsUsage";
import { providerClients } from "../settings/providerDriverMeta";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

type ReadingItem = {
  readonly key: string;
  readonly reading: ReturnType<typeof limitReading>;
};

type AgentUsageEntry = {
  readonly key: string;
  readonly driver: ServerProvider["driver"] | null;
  readonly label: string;
  readonly accentColor: string | undefined;
  readonly accountCount: number;
  readonly accountLabel: string | undefined;
  readonly readings: readonly ReadingItem[];
};

function summaryReadings(
  driver: ServerProvider["driver"] | null,
  readings: readonly ReadingItem[],
) {
  const session = readings.find(({ reading }) => reading.window.kind === "session");
  const weekly = readings.find(
    ({ reading }) =>
      reading.window.kind === "weekly" &&
      (driver !== "claudeAgent" || reading.window.id === "seven_day"),
  );
  if (session && weekly) return [session, weekly];
  return readings.slice(0, 2);
}

function worstTone(readings: readonly ReadingItem[]): UsageTone {
  if (readings.some(({ reading }) => reading.tone === "error")) return "error";
  if (readings.some(({ reading }) => reading.tone === "warning")) return "warning";
  return null;
}

function shortWindowTag(
  window: Pick<ServerProviderUsageWindow, "kind" | "label">,
  gt: ReturnType<typeof useGT>,
): string | null {
  const normalized = window.label.trim().toLowerCase();
  if (
    window.kind === "session" &&
    (normalized === "session" ||
      normalized === "5h" ||
      normalized === "5-hour" ||
      normalized === "5 hours")
  ) {
    return gt({ context: "short label for session usage window" })`5h`;
  }
  if (
    window.kind === "weekly" &&
    (normalized === "weekly" ||
      normalized === "7d" ||
      normalized === "7-day" ||
      normalized === "7 days")
  ) {
    return gt({ context: "short label for weekly usage window" })`7d`;
  }
  const trimmed = window.label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function UsageMeter({
  reading,
  showUsed,
}: {
  readonly reading: ReturnType<typeof limitReading>;
  readonly showUsed: boolean;
}) {
  const gt = useGT();
  const { window, displayed, timeLeft, ahead, tone } = reading;
  const tick = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const tag = shortWindowTag(window, gt);
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex items-baseline justify-between gap-1 text-3xs leading-none tabular-nums">
        {tag ? <span className="min-w-0 truncate text-muted-foreground/75">{tag}</span> : <span />}
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium",
            tone ? cn(limitValueColor(tone), "light:brightness-85") : "text-foreground/85",
          )}
        >
          {ahead ? <TrendingUpIcon className="size-2.5" aria-hidden /> : null}
          {displayed}%
        </span>
      </span>
      <span className="relative h-[2.5px] w-full rounded-full bg-foreground/[0.08] dark:bg-foreground/[0.1]">
        {displayed > 0 ? (
          <span
            aria-hidden
            className={cn(
              "absolute inset-y-0 start-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/55",
            )}
            style={{ width: `max(${displayed}%, 3px)` }}
          />
        ) : null}
        {tick !== null ? (
          <span
            aria-hidden
            className="pointer-events-none absolute -top-[1.5px] h-[5.5px] w-px -translate-x-1/2 rounded-full bg-foreground/50"
            style={{ insetInlineStart: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
          />
        ) : null}
      </span>
    </span>
  );
}

function usageRowGridClass(columnCount: number, hasAnyOverflow: boolean) {
  if (columnCount <= 1) {
    return hasAnyOverflow
      ? "grid-cols-[auto_minmax(0,1fr)_minmax(4rem,5.5rem)_1.125rem]"
      : "grid-cols-[auto_minmax(0,1fr)_minmax(4rem,5.5rem)]";
  }
  return hasAnyOverflow
    ? "grid-cols-[auto_minmax(0,1fr)_minmax(3.25rem,4.25rem)_minmax(3.25rem,4.25rem)_1.125rem]"
    : "grid-cols-[auto_minmax(0,1fr)_minmax(3.5rem,4.5rem)_minmax(3.5rem,4.5rem)]";
}

function AgentUsageRow({
  entry,
  summary,
  hidden,
  columnCount,
  hasAnyOverflow,
  now,
  showUsed,
  docked,
}: {
  readonly entry: AgentUsageEntry;
  readonly summary: readonly ReadingItem[];
  readonly hidden: readonly ReadingItem[];
  readonly columnCount: number;
  readonly hasAnyOverflow: boolean;
  readonly now: number;
  readonly showUsed: boolean;
  readonly docked: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const overflow = hidden.length;
  const overflowTone = worstTone(hidden);
  const summaryLabel = summary
    .map(({ reading }) =>
      showUsed
        ? gt`${{ label: reading.window.label }}: ${{ used: reading.displayed }}% used`
        : gt`${{ label: reading.window.label }}: ${{ left: reading.left }}% left`,
    )
    .join(", ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`${entry.label}: ${summaryLabel}`}
            className={cn(
              "grid w-full cursor-pointer items-center gap-x-2.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset data-popup-open:bg-sidebar-row-hover",
              usageRowGridClass(columnCount, hasAnyOverflow),
            )}
          />
        }
      >
        {entry.driver ? (
          <ProviderInstanceIcon
            driverKind={entry.driver}
            displayName={entry.label}
            accentColor={entry.accentColor}
            iconClassName="size-3.5"
          />
        ) : (
          <GaugeIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="min-w-0 truncate text-start font-medium text-foreground/90">
          {entry.label}
        </span>
        {columnCount > 1 && summary.length === 1 ? <span aria-hidden /> : null}
        {summary.map(({ key, reading }) => (
          <UsageMeter key={key} reading={reading} showUsed={showUsed} />
        ))}
        {hasAnyOverflow ? (
          overflow > 0 ? (
            <span
              className={cn(
                "text-end text-3xs font-medium tabular-nums",
                overflowTone === "error"
                  ? "text-error-foreground"
                  : overflowTone === "warning"
                    ? "text-warning-foreground"
                    : "text-muted-foreground/75",
              )}
            >
              +{overflow}
            </span>
          ) : (
            <span aria-hidden />
          )
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        side={docked ? "left" : "top"}
        align={docked ? "end" : "start"}
        padding="compact"
        width="sm"
      >
        <div ref={listRef} className="flex flex-col gap-2 text-xs">
          <div className="flex items-center gap-2 px-0.5">
            {entry.driver ? (
              <ProviderInstanceIcon
                driverKind={entry.driver}
                displayName={entry.label}
                accentColor={entry.accentColor}
                iconClassName="size-4"
              />
            ) : (
              <GaugeIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 truncate text-sm font-medium text-foreground">
              {entry.label}
            </span>
            {entry.accountCount > 1 ? (
              <span className="shrink-0 text-muted-foreground">
                {m(
                  msg`${plural(
                    { count: entry.accountCount },
                    {
                      one: part`${{ count: entry.accountCount }} account`,
                      other: part`${{ count: entry.accountCount }} accounts`,
                    },
                  )}`,
                )}
              </span>
            ) : null}
            <Link
              to="/usage"
              onClick={() => {
                openUsageLimits();
                setOpen(false);
              }}
              className="ms-auto shrink-0 rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {gt`Usage`}
            </Link>
          </div>
          <div className="flex flex-wrap gap-x-2 gap-y-1">
            {entry.readings.flatMap(({ key, reading }) => {
              const { weeklyMembers } = reading;
              const props = {
                anchor: listRef,
                now,
                showUsed,
                accountLabel: entry.accountLabel,
                onNavigate: () => setOpen(false),
              };
              if (!weeklyMembers) {
                return <LimitRow key={key} {...props} reading={reading} />;
              }
              return weeklyMembers.map((member) => (
                <LimitRow
                  key={JSON.stringify([key, member.account.key])}
                  {...props}
                  member={member}
                  reading={limitReading(member.window, now, showUsed)}
                />
              ));
            })}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function AllAgentsUsage() {
  const gt = useGT();
  const dock = useShelfDockStore((state) => state.host);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);

  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);

  const entries: AgentUsageEntry[] = [
    ...pools.flatMap((pool): AgentUsageEntry[] => {
      const windows = displayLimitWindows(pool);
      if (windows.length === 0) return [];
      const customNames = [
        ...new Set(
          pool.accounts
            .map((account) => account.displayName?.trim())
            .filter((name): name is string => Boolean(name)),
        ),
      ];
      const label =
        customNames.length === 1
          ? customNames[0]!
          : (providerClients.get(pool.driver)?.label ?? String(pool.driver));
      return [
        {
          key: `pool:${pool.driver}`,
          driver: pool.driver,
          label,
          accentColor: pool.accounts.length === 1 ? pool.accounts[0]?.accentColor : undefined,
          accountCount: pool.accounts.length,
          accountLabel: undefined,
          readings: windows.map((window) => ({
            key: `${window.kind}:${window.id}`,
            reading: limitReading(window, now, showUsed),
          })),
        },
      ];
    }),
    ...quotaSources.flatMap((source) =>
      (source.quotaAccounts ?? []).flatMap((account): AgentUsageEntry[] => {
        if (account.windows.length === 0) return [];
        return [
          {
            key: `quota:${source.key}:${account.id}`,
            driver: null,
            label: account.label,
            accentColor: undefined,
            accountCount: 1,
            accountLabel: account.label,
            readings: account.windows.map((window) => ({
              key: `${window.kind}:${window.id}`,
              reading: limitReading(window, now, showUsed),
            })),
          },
        ];
      }),
    ),
  ];

  if (entries.length === 0) return null;

  const rows = entries.map((entry) => {
    const summary = summaryReadings(entry.driver, entry.readings);
    const hidden = entry.readings.filter((item) => !summary.includes(item));
    return { entry, summary, hidden };
  });
  const columnCount = Math.max(...rows.map((row) => row.summary.length));
  const hasAnyOverflow = rows.some((row) => row.hidden.length > 0);

  const content = (
    <section
      aria-label={gt`Usage limits`}
      data-all-agents-usage=""
      className={cn(
        "flex min-w-0 flex-col gap-0.5 overflow-y-auto empty:hidden",
        dock
          ? "order-3 max-h-[min(24%,11rem)] shrink-0 rounded-xl border border-border/60 bg-sidebar p-1"
          : "max-h-36",
      )}
    >
      {rows.map(({ entry, summary, hidden }) => (
        <AgentUsageRow
          key={entry.key}
          entry={entry}
          summary={summary}
          hidden={hidden}
          columnCount={columnCount}
          hasAnyOverflow={hasAnyOverflow}
          now={now}
          showUsed={showUsed}
          docked={dock !== null}
        />
      ))}
    </section>
  );

  return dock ? createPortal(content, dock) : content;
}
