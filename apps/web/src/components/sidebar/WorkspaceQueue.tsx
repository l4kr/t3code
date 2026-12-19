import type { MessageId, OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { useDiffPanelStore } from "../../diffPanelStore";
import { useRightPanelStore } from "../../rightPanelStore";
import { V2ItemInspector } from "../chat/V2ItemInspector";
import {
  WorkspaceDetail,
  WorkspaceIdentity,
  workspaceDetail,
  type WorkspaceProject,
} from "./WorkspaceIdentity";
import { RelativeTimeLabel } from "./SidebarThreadRow";
import { useViewportSize } from "../../hooks/useViewportSize";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuCheckboxItem,
  MenuRadioItem,
  MenuRadioGroup,
  MenuSeparator,
} from "../ui/menu";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { DateTime, Schema } from "effect";
import { useState } from "react";
import { ThreadWorkReports } from "../chat/ThreadWorkReports";
import { openThreadFindOnQuery } from "../chat/threadFindStore";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import {
  type LucideIcon,
  ClipboardCheckIcon,
  CircleHelpIcon,
  CircleAlertIcon,
  ListChecksIcon,
  FileDiffIcon,
  MessageSquareIcon,
  TerminalIcon,
  TargetIcon,
  ArrowUpRightIcon,
  ArrowDownWideNarrowIcon,
  ActivityIcon,
  CircleCheckIcon,
  InboxIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  InfoIcon,
  PinIcon,
  GroupIcon,
} from "lucide-react";
import { attachReviewRow } from "../../shelfDockStore";
import { ProjectReleaseOverview } from "../chat/ProjectReleaseOverview";
import { ReleaseQueueButton } from "../chat/ReleaseQueue";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadProjection, useThreadShell } from "../../state/entities";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogPopup,
} from "../ui/dialog";
import { cn } from "../../lib/utils";

function workKey(thread: Thread) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function isReadyResult(thread: Thread, deferred: Readonly<Record<string, string>>) {
  const run = thread.latestRun;
  return Boolean(
    run?.completedAt &&
    (run.status === "completed" || run.status === "failed") &&
    !thread.source.latestRunQuiet &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput &&
    !thread.pendingSubagentRequest &&
    (!thread.unsettledAt || thread.unsettledAt < run.completedAt) &&
    (thread.source.deferredRunId === undefined
      ? deferred[workKey(thread)]
      : thread.source.deferredRunId) !== run.runId,
  );
}

type Actions = {
  selected: string | null;
  projectInfo: (thread: Thread) => WorkspaceProject | undefined;
  project: (thread: Thread) => string | null;
  inspect: (thread: Thread) => void;
  open: (thread: Thread) => void;
};

function RowAction({
  name,
  action,
  icon,
}: {
  name: string;
  action: () => void;
  icon: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={name}
      render={<Button size="icon-xs" variant="ghost-muted" aria-label={name} onClick={action} />}
    >
      {icon}
    </SharedTooltipTrigger>
  );
}

type Density = { compact: boolean; setCompact: (compact: boolean) => void };
function ProjectOrder({ compact, setCompact }: Density) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const grouped = useClientSettings((s) => s.boringSidebarEnabled);
  const order = useClientSettings((s) => s.sidebarProjectSortOrder);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            title={gt`Project order`}
            aria-label={gt`Project order`}
          />
        }
      >
        <ArrowDownWideNarrowIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuCheckboxItem
          closeOnClick
          checked={compact}
          onCheckedChange={(checked) => {
            setOpen(false);
            setCompact(checked);
          }}
        >{gt({
          context: "thread title stays on one line",
        })`One line`}</MenuCheckboxItem>
        <MenuSeparator />
        <MenuCheckboxItem
          closeOnClick
          checked={grouped}
          onCheckedChange={(value) => {
            setOpen(false);
            void updateClientSettings({ boringSidebarEnabled: value });
          }}
        >{gt`Group by project`}</MenuCheckboxItem>
        <MenuSeparator />
        <MenuRadioGroup
          value={grouped ? order : null}
          onValueChange={(value) => {
            setOpen(false);
            if (value === "manual" || value === "created_at" || value === "updated_at")
              void updateClientSettings({
                sidebarProjectSortOrder: value,
                boringSidebarEnabled: true,
              });
          }}
        >
          <MenuRadioItem closeOnClick value="updated_at">{gt`Last user message`}</MenuRadioItem>
          <MenuRadioItem closeOnClick value="created_at">{gt`Created at`}</MenuRadioItem>
          <MenuRadioItem closeOnClick value="manual">{gt`Manual`}</MenuRadioItem>
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function ReadyQueue({
  threads,
  idleCount,
  compact,
  setCompact,
  sections,
  review,
  defer,
  settle,
  undo,
  ...actions
}: Actions &
  Density & {
    threads: readonly Thread[];
    idleCount: number;
    sections: React.ReactNode;
    review: { thread: Thread; cwd: string } | undefined;
    defer: (thread: Thread) => void;
    settle: (thread: Thread) => void;
    undo: (() => void) | null;
  }) {
  const gt = useGT();
  const [height, resize] = useLocalStorage("l4code:ready-rows", 0, Schema.Finite);
  const viewport = useViewportSize();
  const [expanded, setExpanded] = useLocalStorage("l4code:ready-expanded", true, Schema.Boolean);
  const rowHeight = compact ? 2 : 3;
  const cap = Math.min(
    20,
    Math.max(1, Math.round(height || (viewport.height * 0.4) / (rowHeight * 16))),
  );
  const fit = Math.min(cap, threads.length);
  const [pointerInside, setPointerInside] = useState(false);
  const [rows, setRows] = useState(fit);
  if (!pointerInside && rows !== fit) setRows(fit);
  const setCap = (next: number) => {
    resize(next);
    setRows(Math.min(next || cap, threads.length));
  };
  const watchSidebar = (section: HTMLElement | null) => {
    const sidebar =
      section?.closest<HTMLElement>('[data-sidebar="sidebar"]') ?? section?.parentElement;
    if (!sidebar) return;
    const enter = () => setPointerInside(true);
    const leave = () => setPointerInside(false);
    sidebar.addEventListener("pointerenter", enter);
    sidebar.addEventListener("pointerleave", leave);
    return () => {
      sidebar.removeEventListener("pointerenter", enter);
      sidebar.removeEventListener("pointerleave", leave);
    };
  };
  return (
    <>
      <section
        ref={watchSidebar}
        aria-label={gt`Ready`}
        className={cn("mt-1 border-sidebar-border", rows > 0 && "border-b pb-1")}
      >
        <div className="flex h-8 items-center gap-2 px-2 text-sm font-medium">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="flex cursor-pointer items-center gap-2 rounded-md hover:text-success"
          >
            <CircleCheckIcon className="size-4 text-success" />
            {gt`Ready`}
            <span className="rounded-md bg-success/10 px-1.5 text-xs text-success tabular-nums">
              {threads.length}
            </span>
            <ChevronDownIcon
              className={cn("size-3.5 text-muted-foreground", !expanded && "-rotate-90")}
            />
          </button>
          {review ? (
            <ReleaseQueueButton
              key={workKey(review.thread) + review.thread.latestRun?.runId}
              environmentId={review.thread.environmentId}
              cwd={review.cwd}
              threadId={review.thread.id}
              title={review.thread.title}
              onStaged={(complete) => (complete ? settle : defer)(review.thread)}
            />
          ) : null}
          {undo ? (
            <div className="ms-auto">
              <Button size="xs" variant="ghost" onClick={undo}>{gt`Undo`}</Button>
            </div>
          ) : null}
        </div>
        <ul
          hidden={!expanded || rows === 0}
          style={{ height: rows * rowHeight + "rem" }}
          className="max-h-[60vh] overflow-y-auto overscroll-contain"
        >
          {threads.map((thread, index) => {
            const key = workKey(thread);
            const firstAfterFailures =
              index > 0 &&
              threads[index - 1]!.latestRun?.status === "failed" &&
              thread.latestRun?.status !== "failed";
            const active = key === actions.selected;
            const title = [actions.project(thread), thread.group?.name, thread.title]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                ref={active ? attachReviewRow : undefined}
                data-thread-item={key}
                key={key}
                className={cn(
                  "group/ready relative flex items-center rounded-lg px-1 hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
                  compact ? "h-8" : "h-12",
                  active && "bg-sidebar-row-active",
                  firstAfterFailures && "rounded-t-none border-t border-sidebar-border",
                )}
              >
                <SharedTooltipTrigger
                  label={[title, workspaceDetail(thread).text].join("\n")}
                  render={
                    <button
                      type="button"
                      className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 text-start text-sm"
                      data-sidebar-row={key}
                      aria-label={title}
                      aria-current={active ? "page" : undefined}
                      onClick={() => actions.open(thread)}
                    />
                  }
                >
                  <span className="self-start pt-1.5">
                    <WorkspaceIdentity info={actions.projectInfo(thread)} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex h-5 items-center gap-1.5">
                      {thread.pinnedAt ? (
                        <PinIcon className="size-3 shrink-0 text-muted-foreground" />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate font-medium">{thread.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-secondary-label group-focus-within/ready:invisible group-hover/ready:invisible [@media(hover:none)]:visible">
                        <RelativeTimeLabel timestamp={thread.latestRun?.completedAt ?? null} />
                      </span>
                    </span>
                    {compact ? null : (
                      <WorkspaceDetail
                        thread={thread}
                        project={thread.group?.name ?? actions.project(thread)}
                      />
                    )}
                  </span>
                </SharedTooltipTrigger>
                <div className="absolute end-0 hidden rounded-md bg-sidebar group-focus-within/ready:flex group-hover/ready:flex [@media(hover:none)]:static [@media(hover:none)]:flex">
                  <div className="flex items-center rounded-md bg-sidebar-row-active px-0.5">
                    <RowAction
                      name={gt`Brief`}
                      action={() => actions.inspect(thread)}
                      icon={<InfoIcon />}
                    />
                    <RowAction name={gt`Later`} action={() => defer(thread)} icon={<ClockIcon />} />
                    <SharedTooltipTrigger
                      label={gt`Settle & next`}
                      render={
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={gt`Settle & next`}
                          onClick={() => settle(thread)}
                        />
                      }
                    >
                      <CheckIcon className="size-5" />
                    </SharedTooltipTrigger>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        <div
          hidden={!expanded || rows === 0}
          role="separator"
          aria-orientation="horizontal"
          aria-label={gt`Resize Ready`}
          aria-valuenow={rows}
          aria-valuemin={1}
          aria-valuemax={20}
          tabIndex={0}
          className="-mb-2 h-2 cursor-row-resize touch-none rounded-full hover:bg-ring/25 focus-visible:bg-ring/30"
          onDoubleClick={() => setCap(0)}
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={(event) => {
            const list = event.currentTarget.previousElementSibling;
            if (!list || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const size =
              parseFloat(
                getComputedStyle(event.currentTarget.ownerDocument.documentElement).fontSize,
              ) * rowHeight;
            const next = Math.max(
              1,
              Math.min(20, Math.round((event.clientY - list.getBoundingClientRect().top) / size)),
            );
            if (next !== rows) setCap(next);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            event.stopPropagation();
            setCap(Math.max(1, Math.min(20, rows + (event.key === "ArrowUp" ? -1 : 1))));
          }}
        />
      </section>
      <div className="flex h-9 items-center gap-2 px-2 text-sm font-medium">
        <InboxIcon className="size-4 text-secondary-label" />
        <span>{gt`Idle`}</span>
        <span className="rounded-md bg-foreground/5 px-1.5 text-xs text-secondary-label tabular-nums">
          {idleCount}
        </span>
        {sections}
        <div className="ms-auto flex items-center">
          <ProjectReleaseOverview />
          <ProjectOrder compact={compact} setCompact={setCompact} />
        </div>
      </div>
    </>
  );
}

function RunRow({
  thread,
  project,
  projectInfo,
  open,
  inspect,
  selected,
  machine,
  heading,
  grouped,
}: Actions & { thread: Thread; machine: string | undefined; heading: boolean; grouped: boolean }) {
  const gt = useGT();
  const live = useThreadShell(scopeThreadRef(thread.environmentId, thread.id)) ?? thread;
  const minute = useNowMinute();
  const start = live.latestRun?.startedAt ?? live.latestRun?.requestedAt ?? live.createdAt;
  const minutes = Math.max(
    0,
    Math.floor((Date.parse(minute + ":00Z") - Date.parse(start)) / 60000),
  );
  const elapsed =
    minutes >= 60 ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m" : minutes + "m";
  const message = live.source.latestVisibleMessage;
  const milestone = live.goal?.status !== "complete" && live.goal?.lastCheck?.trim();
  const age =
    message && !milestone
      ? Math.max(
          0,
          Math.floor(
            (Date.parse(minute + ":00Z") - DateTime.toEpochMillis(message.updatedAt)) / 60000,
          ),
        )
      : 0;
  const detail = live.runtime?.lastError || milestone || workspaceDetail(live).text;
  const key = workKey(thread);
  const context = [project(thread), thread.group?.name, machine, live.modelSelection.model]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {heading ? (
        <li className="flex items-center gap-2.5 px-2 py-1 text-sm font-medium">
          <WorkspaceIdentity info={projectInfo(thread)} />
          <span className="truncate">{project(thread)}</span>
        </li>
      ) : null}
      <li
        data-workspace-run=""
        data-thread-item={key}
        className={cn(
          "group/run flex min-w-0 items-center rounded-lg px-1 hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
          key === selected && "bg-sidebar-row-active",
        )}
      >
        <SharedTooltipTrigger
          label={[context, thread.title, detail].join("\n")}
          render={
            <button
              type="button"
              data-sidebar-row={key}
              data-sidebar-parent="shelf:working"
              aria-current={key === selected ? "page" : undefined}
              aria-label={context + "\n" + thread.title + "\n" + detail}
              className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-1 py-1 text-start [@media(min-height:1050px)]:py-1.5 [@media(min-height:1210px)]:py-2"
              onClick={() => open(thread)}
            />
          }
        >
          <span className="relative mt-0.5">
            <WorkspaceIdentity info={projectInfo(thread)} />
            <span
              className={cn(
                "absolute -end-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar",
                live.runtime?.lastError
                  ? "bg-destructive"
                  : live.blockedOnThreadWait
                    ? "bg-warning"
                    : "bg-info",
              )}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2 text-sm leading-4 [@media(min-height:1050px)]:leading-5">
              {thread.pinnedAt ? (
                <PinIcon className="size-3 shrink-0 text-muted-foreground" />
              ) : null}
              <span className="min-w-0 flex-1 truncate font-medium">{thread.title}</span>
              <span className="max-w-[27%] truncate text-xs text-secondary-label">
                {thread.group?.name ?? (grouped ? machine : project(thread))}
              </span>
              <span className="shrink-0 text-xs text-secondary-label tabular-nums">{elapsed}</span>
            </span>
            <span className="flex items-center gap-2 text-xs leading-4 text-secondary-label">
              <span
                dir="auto"
                className={cn("min-w-0 flex-1 truncate", live.runtime?.lastError && "text-error")}
              >
                {detail}
              </span>
              {age > 1 && !live.runtime?.lastError ? (
                <span className="shrink-0 tabular-nums">{age}m</span>
              ) : null}
            </span>
          </span>
        </SharedTooltipTrigger>
        <div className="hidden group-focus-within/run:flex group-hover/run:flex [@media(hover:none)]:flex">
          <RowAction name={gt`Brief`} action={() => inspect(thread)} icon={<InfoIcon />} />
        </div>
      </li>
    </>
  );
}

export function RunningList({
  threads,
  expanded,
  grouped,
  group,
  toggle,
  machine,
  ...actions
}: Actions & {
  threads: readonly Thread[];
  expanded: boolean;
  grouped: boolean;
  group: () => void;
  toggle: () => void;
  machine: (thread: Thread) => string | undefined;
}) {
  const gt = useGT();
  const Icon = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className="min-h-9 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-10 flex items-center bg-sidebar pe-1">
        <button
          type="button"
          data-sidebar-row="shelf:working"
          data-testid="sidebar-working-shelf-toggle"
          aria-expanded={expanded}
          onClick={toggle}
          className="flex h-9 flex-1 items-center gap-2 bg-sidebar px-2 text-sm font-medium"
        >
          <ActivityIcon className="size-4 text-info" />
          {gt`Running`}
          <span className="rounded-md bg-info/10 px-1.5 text-xs text-info tabular-nums">
            {threads.length}
          </span>
          <Icon className="size-3.5 text-muted-foreground" />
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-pressed={grouped}
          aria-label={gt`Group by project`}
          onClick={group}
        >
          <GroupIcon />
        </Button>
      </div>
      {expanded ? (
        <ul>
          {threads.map((thread, index) => (
            <RunRow
              key={workKey(thread)}
              {...actions}
              thread={thread}
              machine={machine(thread)}
              grouped={grouped}
              heading={
                grouped &&
                (index === 0 || actions.project(threads[index - 1]!) !== actions.project(thread))
              }
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

type BriefEntry = {
  label: string;
  value: string | null | undefined;
  messageId?: MessageId | undefined;
  evidence?: OrchestrationV2ProjectedTurnItem | undefined;
  source?: string | null | undefined;
  icon: LucideIcon;
};

function BriefLine({
  entry,
  thread,
  open,
}: {
  entry: BriefEntry;
  thread: Thread;
  open: () => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { label, value, messageId, evidence, source, icon: Icon } = entry;
  if (!value) return null;
  const query = value.trim().split("\n")[0]?.trim().slice(0, 100);
  const time = evidence && new Date(DateTime.toEpochMillis(evidence.item.updatedAt));
  return (
    <section className="min-w-0">
      <div className="mb-1 flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" />
        <h3 className="min-w-0 flex-1 font-medium">{label}</h3>
        {time ? (
          <time dateTime={time.toISOString()}>
            {time.toLocaleString([], {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        ) : null}
        {messageId && query ? (
          <RowAction
            name={gt`Show in conversation`}
            icon={<ArrowUpRightIcon />}
            action={() => {
              open();
              openThreadFindOnQuery(workKey(thread), {
                query,
                start: { entryId: messageId, occurrence: 0 },
              });
            }}
          />
        ) : null}
        {evidence || source ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Show details`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
          </Button>
        ) : null}
      </div>
      <div
        className="max-h-44 overflow-y-auto ps-5.5 text-sm wrap-anywhere whitespace-pre-wrap"
        dir="auto"
      >
        {value.slice(0, 3200)}
      </div>
      {expanded ? (
        <div className="mt-2 max-h-80 overflow-auto rounded-lg border border-border/60 bg-muted/20 p-3">
          {evidence ? (
            <V2ItemInspector projectedItem={evidence} environmentId={thread.environmentId} />
          ) : (
            <div className="text-xs wrap-anywhere whitespace-pre-wrap">{source}</div>
          )}
        </div>
      ) : null}
    </section>
  );
}

export function WorkBrief({
  thread,
  context,
  open,
  close,
  children,
}: {
  thread: Thread;
  context: string;
  open: () => void;
  close: () => void;
  children?: React.ReactNode;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const [lastVisit] = useState(thread.lastVisitedAt);
  const projection = useThreadProjection(ref)?.projection;
  const rows = projection?.visibleTurnItems.slice(-160).filter((row) => row.visibility === "local");
  const current = rows?.filter((row) => row.item.runId === thread.latestRun?.runId);
  const check = current?.findLast(
    ({ item }) => item.type === "command_execution" && item.exitCode !== undefined,
  );
  const decision = rows?.findLast(
    ({ item }) => item.type === "user_input_request" && item.questionAnswer !== undefined,
  );
  const operation = current?.findLast(
    ({ item }) =>
      item.type === "command_execution" && !item.completedAt && item.exitCode === undefined,
  );
  const error = current?.findLast(
    ({ item }) => item.type === "error" && item.failure.message === thread.runtime?.lastError,
  );
  const request = thread.source.pendingRuntimeRequest;
  const pending =
    request && !request.userOnly
      ? rows?.findLast(
          ({ item }) =>
            (item.type === "user_input_request" || item.type === "approval_request") &&
            item.requestId === request.id,
        )
      : undefined;
  const latestPrompt = projection?.visibleTurnItems.findLast(
    ({ visibility, item }) =>
      visibility === "local" && item.type === "user_message" && item.createdBy === "user",
  )?.item;
  const prompt =
    latestPrompt ??
    projection?.visibleTurnItems.findLast(
      ({ visibility, item }) =>
        visibility === "local" && item.type === "user_message" && item.createdBy === "agent",
    )?.item;
  const reply = rows?.findLast(
    ({ item }) => item.type === "assistant_message" && item.text.trim(),
  )?.item;
  const checkpoint = projection?.checkpoints.findLast(
    (entry) => entry.runId === thread.latestRun?.runId && !entry.conversationOnly,
  );
  const source = thread.source.latestVisibleMessage;
  const objective = thread.goal?.objective;
  const goalSource =
    thread.goal &&
    [thread.goal.objective, thread.goal.status, thread.goal.lastCheck].filter(Boolean).join("\n");
  const report =
    reply?.type === "assistant_message"
      ? { text: reply.text, id: reply.messageId, updatedAt: reply.updatedAt }
      : source?.role === "assistant"
        ? source
        : null;
  const decisionItem = decision?.item;
  const lines: BriefEntry[] = [
    {
      label: gt`Goal`,
      icon: TargetIcon,
      value:
        objective ||
        (prompt?.type === "user_message"
          ? prompt.text
          : source?.role === "user"
            ? source.text
            : null),
      messageId: objective
        ? undefined
        : prompt?.type === "user_message"
          ? prompt.messageId
          : source?.role === "user"
            ? source.id
            : undefined,
      source: goalSource,
    },
    {
      label: gt`Awaiting Input`,
      icon: CircleHelpIcon,
      value:
        pending?.item.type === "user_input_request"
          ? pending.item.questions.map((q) => q.question).join("\n")
          : pending?.item.title,
      evidence: pending,
    },
    {
      label: gt`Error`,
      icon: CircleAlertIcon,
      value: thread.runtime?.lastError,
      evidence: error,
      source: thread.runtime
        ? [
            thread.runtime.providerName,
            thread.runtime.lastErrorCode,
            thread.runtime.lastError,
            new Date(thread.runtime.updatedAt).toLocaleString(),
          ]
            .filter(Boolean)
            .join("\n")
        : undefined,
    },
    {
      label: gt`Running`,
      icon: ActivityIcon,
      value:
        operation?.item.title ||
        (operation?.item.type === "command_execution" ? operation.item.input : null),
      evidence: operation,
    },
    {
      label:
        report && lastVisit && DateTime.toEpochMillis(report.updatedAt) > Date.parse(lastVisit)
          ? gt`Since your last visit`
          : gt`Agent report`,
      icon: MessageSquareIcon,
      value: report?.text,
      messageId: report?.id,
    },
    {
      label: gt`Last decision`,
      icon: ListChecksIcon,
      evidence: decision,
      value:
        decisionItem?.type === "user_input_request"
          ? decisionItem.questions
              .map((q) => {
                const answer = decisionItem.questionAnswer?.answers[q.id];
                const values = Array.isArray(answer) ? answer : [answer];
                const labels = values
                  .filter((value): value is string => typeof value === "string" && !!value.trim())
                  .map(
                    (value) =>
                      q.options.find((option) => (option.value ?? option.label) === value)?.label ??
                      value,
                  );
                return labels.length ? q.question + " → " + labels.join(", ") : q.question;
              })
              .join("\n")
          : null,
    },
    {
      label: gt`Checks`,
      icon: ClipboardCheckIcon,
      value: thread.goal?.lastCheck,
      source: goalSource,
    },
    {
      label: gt`Observed exit code`,
      icon: TerminalIcon,
      evidence: check,
      value:
        check?.item.type === "command_execution"
          ? [check.item.title || check.item.input, check.item.exitCode].join(" · ")
          : null,
    },
  ];
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{thread.title}</DialogTitle>
          <div className="wrap-anywhere text-xs text-muted-foreground">{context}</div>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {lines.map((entry) => (
              <BriefLine
                key={JSON.stringify([entry.label, entry.evidence?.sourceItemId ?? entry.messageId])}
                entry={entry}
                thread={thread}
                open={open}
              />
            ))}
            <ThreadWorkReports threadRef={ref} />
            {thread.pullRequests.map((pr) => (
              <a
                key={pr.url}
                href={pr.url}
                className="block truncate text-xs underline"
                target="_blank"
                rel="noreferrer"
              >
                {pr.url}
              </a>
            ))}
            {checkpoint?.files.length ? (
              <div className="max-h-52 overflow-auto">
                {checkpoint.files.map((file) => (
                  <button
                    type="button"
                    key={file.path}
                    className="flex w-full items-center gap-2 rounded-md p-1 text-start text-xs hover:bg-muted disabled:opacity-60"

                    disabled={checkpoint.status !== "ready" || !checkpoint.runId}
                    onClick={() => {
                      if (!checkpoint.runId) return;
                      open();
                      useDiffPanelStore.getState().selectTurn(ref, checkpoint.runId, file.path);
                      useRightPanelStore.getState().open(ref, "diff");
                    }}
                  >
                    <FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 wrap-anywhere">{file.path}</span>
                    <span className="text-success">+{file.additions}</span>
                    <span className="text-destructive">−{file.deletions}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          {children}
          <Button onClick={open}>{gt`Open thread`}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
