import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { threadHasQueuedTurnStart } from "../orchestration-v2/ThreadSettlementService.ts";
import { WorktreeActivity } from "./releaseQueue.ts";

export function threadAtRest(thread: OrchestrationV2ThreadShell, now: number): boolean {
  return (
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now)
  );
}

export const layerWorktreeActivity = Layer.effect(
  WorktreeActivity,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const canonical = (folder: string) =>
      fs.realPath(folder).pipe(Effect.orElseSucceed(() => path.resolve(folder)));
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return (
        !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)
      );
    };
    const homeOf = (threadId: ThreadId) =>
      projections.getThreadShell(threadId).pipe(Effect.map((shell) => shell?.worktreePath ?? null));
    const isWorking = Effect.fn("WorktreeActivity.isWorking")(function* (
      worktree: string,
      stagedBy: ThreadId,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const isAtWork = (threadId: ThreadId) =>
        projections
          .getThreadShell(threadId)
          .pipe(Effect.map((shell) => shell !== null && !threadAtRest(shell, now)));
      if (yield* isAtWork(stagedBy)) return true;
      const target = yield* canonical(worktree);
      const bindings = yield* projections.getThreadWorktreePaths({ includeArchived: true });
      const working = yield* Effect.forEach(
        bindings,
        Effect.fnUntraced(function* ({ threadId, worktreePath }) {
          const folder = yield* canonical(worktreePath);
          if (!contains(folder, target) && !contains(target, folder)) return false;
          return yield* isAtWork(threadId);
        }),
        { concurrency: 16 },
      );
      return working.includes(true);
    });
    return { isWorking, homeOf };
  }),
);
