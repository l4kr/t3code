import {
  formatWorkingDurationLabel,
  resolveThreadWorkingStartedAt,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/shell";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import {
  isResultUnread,
  isThreadAwaitingPullRequest,
  isThreadWorking,
  sortReadyResults,
} from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadRequest } from "@t3tools/client-runtime/state/thread-status";
import { Atom, type AtomRegistry } from "effect/reactivity";

export const dailyViews = ["ready", "idle", "running", "input", "waiting", "ask"] as const;
export type DailyView = (typeof dailyViews)[number];
export function isDailyView(view: string): view is DailyView {
  return dailyViews.some((key) => key === view);
}

export const deferredReviewsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
);

export function reviewKey(thread: Thread) {
  return JSON.stringify([thread.environmentId, thread.id, thread.latestRun?.runId]);
}

export function reviewDeferred(thread: Thread, deferred?: ReadonlySet<string>) {
  return thread.source.deferredRunId === undefined
    ? deferred?.has(reviewKey(thread)) === true
    : !!thread.latestRun && thread.latestRun.runId === thread.source.deferredRunId;
}

export function needsDecision(thread: Thread) {
  return (
    resolveThreadRequest(thread) !== null ||
    thread.hasActionableProposedPlan ||
    thread.latestRun?.status === "failed" ||
    thread.runtime?.status === "failed"
  );
}

export function workspaceQueues(input: {
  readonly threads: readonly Thread[];
  readonly askHistory?: readonly Thread[] | undefined;
  readonly now: string;
  readonly environmentId?: Thread["environmentId"] | null | undefined;
  readonly projectRefs?: readonly Pick<Thread, "environmentId" | "projectId">[] | null | undefined;
  readonly deferred?: ReadonlySet<string>;
  readonly isWorking?: (thread: Thread) => boolean;
  readonly keep?: (thread: Thread) => boolean;
}) {
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const queues: Record<DailyView, Thread[]> = {
    ready: [],
    input: [],
    idle: [],
    running: [],
    waiting: [],
    ask: (input.askHistory ?? [])
      .filter((t) => !input.environmentId || t.environmentId === input.environmentId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  };
  const visible = filterVisibleThreadListThreads(input.threads, {
    environmentId: input.environmentId,
    scopedProjectKeys,
  });
  const working = input.isWorking ?? isThreadWorking;
  const unread = (thread: Thread) =>
    !thread.latestRun?.completedAt || isResultUnread(thread) || input.keep?.(thread) === true;
  for (const thread of visible) {
    if (thread.deletedAt !== null || effectiveSnoozed(thread, { now: input.now })) continue;
    if (thread.settledOverride === "settled") continue;
    if (resolveThreadRequest(thread)) queues.input.push(thread);
    else if (
      thread.hasActionableProposedPlan ||
      (needsDecision(thread) && !reviewDeferred(thread, input.deferred) && unread(thread))
    )
      queues.ready.push(thread);
    else if (working(thread)) {
      const waiting =
        thread.blockedOnThreadWait ||
        thread.runtime?.status === "idle" ||
        thread.runtime?.status === "waiting";
      queues[waiting ? "waiting" : "running"].push(thread);
    } else if (isThreadAwaitingPullRequest(thread)) queues.waiting.push(thread);
    else if (
      thread.latestRun?.status === "completed" &&
      thread.latestRun.completedAt &&
      (!thread.unsettledAt || thread.unsettledAt < thread.latestRun.completedAt) &&
      !thread.source.latestRunQuiet &&
      !reviewDeferred(thread, input.deferred) &&
      unread(thread)
    )
      queues.ready.push(thread);
    else queues.idle.push(thread);
  }
  const byIdentity = (a: Thread, b: Thread) =>
    a.environmentId.localeCompare(b.environmentId) || a.id.localeCompare(b.id);
  const readyAt = (thread: Thread) =>
    thread.pendingUserInputAt ?? thread.latestRun?.completedAt ?? thread.updatedAt;
  const startedAt = (thread: Thread) => thread.latestRun?.requestedAt ?? thread.createdAt;
  queues.input.sort((a, b) => readyAt(a).localeCompare(readyAt(b)) || byIdentity(a, b));
  queues.ready = sortReadyResults(queues.ready);
  queues.running.sort((a, b) => startedAt(a).localeCompare(startedAt(b)) || byIdentity(a, b));
  queues.idle.sort(
    (a, b) =>
      Number(b.pinnedAt != null) - Number(a.pinnedAt != null) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      byIdentity(a, b),
  );
  return queues;
}

export function dailyRows(threads: readonly Thread[], view: DailyView) {
  return threads.map((thread, index) => ({
    thread,
    variant: view === "running" || needsDecision(thread) ? ("card" as const) : ("folder" as const),
    pinned: thread.pinnedAt != null,
    snoozed: false,
    wokeAt: null,
    isLast: index === threads.length - 1,
    projectIcon: true,
  }));
}

export function nextReadyThread(ready: readonly Thread[], current: Thread) {
  const index = ready.findIndex((thread) => reviewKey(thread) === reviewKey(current));
  return index < 0 || ready.length < 2 ? null : (ready[(index + 1) % ready.length] ?? null);
}

export type ReviewScope = Pick<
  Parameters<typeof workspaceQueues>[0],
  "environmentId" | "projectRefs"
>;
export const reviewScopeAtom = Atom.make<ReviewScope>({}).pipe(Atom.keepAlive);

export async function advanceReview(
  actions: {
    current: Thread;
    lock: { current: boolean };
    ready: () => readonly Thread[];
    focused: () => boolean;
    open: (target: Thread) => void;
  },
  save: () => Promise<boolean>,
) {
  if (actions.lock.current || !actions.focused()) return;
  const ready = actions.ready();
  if (!ready.some((thread) => reviewKey(thread) === reviewKey(actions.current))) return;
  const target = nextReadyThread(ready, actions.current);
  actions.lock.current = true;
  try {
    if (!(await save()) || !actions.focused() || target === null) return;
    const live = actions.ready().find((thread) => reviewKey(thread) === reviewKey(target));
    if (live) actions.open(live);
  } finally {
    actions.lock.current = false;
  }
}

export function workspaceReview(input: {
  current: Thread;
  lock: { current: boolean };
  registry: AtomRegistry.AtomRegistry;
  saveDisposition: (later: boolean) => Promise<boolean>;
  shells: Atom.Atom<readonly Thread[]>;
  focused: () => boolean;
  open: (target: Thread) => void;
}) {
  const { registry, current } = input;
  const key = reviewKey(current);
  const selected = registry.get(reviewScopeAtom);
  const scope =
    (selected.environmentId && selected.environmentId !== current.environmentId) ||
    (selected.projectRefs &&
      !selected.projectRefs.some(
        (ref) => ref.environmentId === current.environmentId && ref.projectId === current.projectId,
      ))
      ? { environmentId: current.environmentId }
      : selected;
  const ready = () =>
    workspaceQueues({
      ...scope,
      threads: registry.get(input.shells),
      deferred: registry.get(deferredReviewsAtom),
      now: new Date().toISOString(),
      keep: (thread) => reviewKey(thread) === key,
    }).ready;
  const advance = (save: () => Promise<boolean>) => advanceReview({ ...input, ready }, save);
  const defer = async (later: boolean) => {
    if (current.source.deferredRunId !== undefined) return input.saveDisposition(later);
    const next = new Set(registry.get(deferredReviewsAtom));
    if (later) next.add(key);
    else next.delete(key);
    registry.set(deferredReviewsAtom, next);
    return true;
  };
  return {
    skip: () => advance(async () => true),
    later: () =>
      advance(async () => {
        return defer(true);
      }),
    stage: (save: () => Promise<"all" | "some" | null>, settle: () => Promise<boolean>) =>
      advance(async () => {
        const staged = await save();
        if (!staged) return false;
        const latest = registry
          .get(input.shells)
          .find(
            (thread) => thread.environmentId === current.environmentId && thread.id === current.id,
          );
        return staged === "all" && latest && reviewKey(latest) === key ? settle() : defer(true);
      }),
    undo: () => defer(false),
    advance,
  };
}

export function reviewAvailable(thread: Thread) {
  return (
    thread.latestRun?.completedAt != null &&
    (thread.latestRun.status === "completed" || thread.latestRun.status === "failed") &&
    (!thread.unsettledAt || thread.unsettledAt < thread.latestRun.completedAt) &&
    thread.settledOverride !== "settled" &&
    !effectiveSnoozed(thread, { now: new Date().toISOString() }) &&
    !thread.source.latestRunQuiet &&
    !resolveThreadRequest(thread) &&
    !thread.hasActionableProposedPlan &&
    !isThreadWorking(thread) &&
    !isThreadAwaitingPullRequest(thread)
  );
}

export function runningRailWidth(available: number, collapsed: boolean, requested = 252) {
  if (available < 920) return 0;
  if (collapsed) return 48;
  return Math.min(432, available - 620, Math.max(216, Math.round(requested)));
}

export function runningDetails(
  thread: Thread,
  machine: string | undefined,
  now: string,
  m: Parameters<typeof formatWorkingDurationLabel>[1],
) {
  const started = resolveThreadWorkingStartedAt(thread);
  const elapsed = started ? Math.max(0, Date.parse(now) - Date.parse(started)) : null;
  const last = thread.source.latestVisibleMessage;
  const detail =
    thread.runtime?.lastError ||
    thread.goal?.lastCheck ||
    (last?.role === "assistant" ? last.text : null) ||
    thread.goal?.objective ||
    thread.branch ||
    thread.modelSelection.model;
  const label = machine ?? thread.environmentId;
  return {
    subtitle: [
      elapsed !== null && elapsed >= 60000 ? formatWorkingDurationLabel(elapsed, m) : null,
      label,
      detail,
    ]
      .filter(Boolean)
      .join(" · "),
    brief: [label, thread.modelSelection.model, thread.worktreePath, thread.goal?.objective, detail]
      .filter(Boolean)
      .join("\n\n"),
  };
}
