import {
  type ThreadId,
  type RunId,
  type ProjectId,
  ThreadWork,
  type ThreadWorkKey,
  type ThreadWorkOutcome,
  type ThreadWorkReport,
  TaskFolderError,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const stored = Schema.fromJsonString(
  Schema.Struct({
    work: ThreadWork,
    ranges: Schema.Array(Schema.Tuple([Schema.Int, Schema.Int])),
  }),
);
const decode = Schema.decodeUnknownEffect(stored);
const encode = Schema.encodeEffect(stored);
const workKey = (key: ThreadWorkKey) =>
  JSON.stringify([key.task, key.revision, key.target, key.kind]);
const refused = (detail: string) => new TaskFolderError({ operation: "read", detail });
const isTaskFolderError = Schema.is(TaskFolderError);
const failure = (cause: unknown) =>
  isTaskFolderError(cause)
    ? cause
    : new TaskFolderError({ operation: "read", detail: "Could not load worker progress.", cause });

const byteLimit = 8192;
const timeLimit = 30_000;
const callLimit = 3;
const checks = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeChecks = Schema.decodeUnknownEffect(checks);
const encodeChecks = Schema.encodeEffect(checks);
const stop = (reason: string) =>
  `${reason}. Agent reports only. Stop investigating. Do not retry or delegate. Surface the unresolved decision.`;
const exhausted = (reason: string) => ({ outcomes: [], next: stop(reason) });
const timeReason = "Investigation limit reached (30 seconds)";
const callReason = "Investigation limit reached (3 lookups)";
const sizeReason = "Investigation limit reached (8 KiB)";
const replyBytes = (outcomes: ReadonlyArray<ThreadWorkOutcome>, next: string) =>
  Buffer.byteLength(JSON.stringify({ outcomes, next }), "utf8") + 2;

function mergeRanges(existing: (typeof stored.Type)["ranges"], start: number, end: number) {
  const ranges: [number, number][] = [];
  for (const [a, b] of [...existing, [start, end] as const].sort(([x], [y]) => x - y)) {
    const last = ranges.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else ranges.push([a, b]);
  }
  return ranges;
}

export const makeThreadWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reportWork = Effect.fn("ThreadWork.report")(
    function* (projectId: ProjectId, threadId: ThreadId, input: ThreadWorkReport) {
      const { task, revision, target, kind, total, attachmentId, ...worker } = input;
      if (
        worker.start >= worker.end ||
        worker.end > total ||
        worker.dependsOn?.includes(worker.worker)
      )
        return yield* refused("Check the range and dependencies.");
      const key = workKey(input);
      const rows = yield* sql<{
        state: string;
      }>`SELECT state_json AS state FROM thread_work WHERE thread_id=${threadId} AND project_id=${projectId} AND work_key=${key}`;
      const previous = rows[0] ? yield* decode(rows[0].state) : null;
      if (previous && previous.work.total !== total)
        return yield* refused("Choose another task name when the dataset changes.");
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      const workers = [
        ...(previous?.work.workers ?? []).filter((entry) => entry.worker !== worker.worker),
        { ...worker, updatedAt },
      ];
      const prior = previous?.ranges ?? [];
      const ranges =
        worker.status === "completed" ? mergeRanges(prior, worker.start, worker.end) : prior;
      if (workers.length > 32 || ranges.length > 256)
        return yield* refused("Report larger contiguous batches with at most 32 named workers.");
      const completed = ranges.reduce((n, [a, b]) => n + b - a, 0);
      const work = {
        projectId,
        attachmentId,
        threadId,
        task,
        revision,
        target,
        kind,
        total,
        completed,
        workers,
      };
      const state = yield* encode({ work, ranges });
      yield* sql`INSERT INTO thread_work (thread_id,project_id,work_key,state_json,updated_at)
      VALUES (${threadId},${projectId},${key},${state},${updatedAt})
      ON CONFLICT(thread_id,project_id,work_key) DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at`;
      if (!previous)
        yield* sql`DELETE FROM thread_work WHERE rowid IN (SELECT rowid FROM thread_work WHERE thread_id=${threadId} ORDER BY updated_at DESC,rowid DESC LIMIT -1 OFFSET 16)`;
      return { completed, total };
    },
    sql.withTransaction,
    Effect.mapError(failure),
  );
  const threadWork = Effect.fn("ThreadWork.list")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      state: string;
    }>`SELECT state_json AS state FROM thread_work WHERE thread_id=${threadId} ORDER BY updated_at DESC,rowid DESC LIMIT 16`;
    return yield* Effect.forEach(rows, ({ state }) =>
      decode(state).pipe(Effect.map(({ work }) => work)),
    );
  }, Effect.mapError(failure));
  const lookupWork = Effect.fn("ThreadWork.lookup")(function* (
    projectId: ProjectId,
    input: ThreadWorkKey,
  ) {
    const rows = yield* sql<{
      state: string;
    }>`SELECT state_json AS state FROM thread_work WHERE project_id=${projectId} AND work_key=${workKey(input)} ORDER BY updated_at DESC LIMIT 6`;
    const outcomes: ThreadWorkOutcome[] = [];
    for (const row of rows) {
      const { work } = yield* decode(row.state);
      for (const worker of work.workers.toReversed())
        outcomes.push({
          projectId: work.projectId,
          threadId: work.threadId,
          completed: work.completed,
          total: work.total,
          ...worker,
        });
    }
    const needsAttention = (row: ThreadWorkOutcome) =>
      Number(row.status === "blocked" || row.status === "failed");
    return outcomes.sort((a, b) => needsAttention(b) - needsAttention(a));
  }, Effect.mapError(failure));
  const budget = (threadId: ThreadId, runId: RunId) =>
    sql<{
      started_ms: number;
      checks_json: string;
      bytes_used: number;
    }>`SELECT started_ms, checks_json, bytes_used FROM thread_work_investigations WHERE thread_id=${threadId} AND run_id=${runId}`;
  const investigate = Effect.fn("ThreadWork.investigate")(function* (
    threadId: ThreadId,
    runId: RunId,
    projectId: ProjectId,
    input: ThreadWorkKey,
    inspect: Effect.Effect<ReadonlyArray<ThreadWorkOutcome>, TaskFolderError>,
  ) {
    const key = yield* encodeChecks([projectId, workKey(input)]);
    const claim = yield* sql.withTransaction(
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const [current] = yield* budget(threadId, runId);
        const start = current?.started_ms ?? now;
        const used = current?.bytes_used ?? 0;
        const seen = current ? yield* decodeChecks(current.checks_json) : [];
        if (now < start || now - start >= timeLimit) return { reason: timeReason };
        if (used >= byteLimit) return { reason: sizeReason };
        if (seen.length >= callLimit) return { reason: callReason };
        if (!current)
          yield* sql`DELETE FROM thread_work_investigations WHERE thread_id=${threadId} AND run_id<>${runId} AND started_ms<=${now - timeLimit}`;
        const next = [...seen, key];
        const encoded = yield* encodeChecks(next);
        yield* sql`INSERT INTO thread_work_investigations(thread_id,run_id,started_ms,checks_json,bytes_used)
           VALUES(${threadId},${runId},${start},${encoded},${used})
           ON CONFLICT(thread_id,run_id) DO UPDATE SET checks_json=excluded.checks_json`;
        if (seen.includes(key))
          return {
            reason: "Already checked this task, revision, target and check kind in this run",
          };
        return { start, last: next.length === callLimit };
      }),
    );
    if (claim.reason !== undefined) return exhausted(claim.reason);
    const matches = yield* inspect;
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const [current] = yield* budget(threadId, runId);
        if (!current) return exhausted("The run changed");
        const now = yield* Clock.currentTimeMillis;
        if (now < claim.start || now - claim.start >= timeLimit) return exhausted(timeReason);
        const outcomes: ThreadWorkOutcome[] = [];
        let next = claim.last
          ? stop(callReason)
          : matches.length
            ? "Agent reports only. Verify provenance and applicability before reuse. Surface any unresolved decision."
            : "No matching reports. Run the required check if authorized or surface the unresolved decision.";
        const remaining = byteLimit - current.bytes_used;
        const truncated = stop(sizeReason);
        const longest = truncated.length > next.length ? truncated : next;
        for (const row of matches) {
          if (replyBytes([...outcomes, row], longest) > remaining) {
            next = truncated;
            break;
          }
          outcomes.push(row);
        }
        const used =
          next === truncated
            ? byteLimit
            : Math.min(byteLimit, current.bytes_used + replyBytes(outcomes, next));
        yield* sql`UPDATE thread_work_investigations SET bytes_used=${used} WHERE thread_id=${threadId} AND run_id=${runId}`;
        return { outcomes, next };
      }),
    );
  }, Effect.mapError(failure));
  return { reportWork, threadWork, lookupWork, investigate };
});
