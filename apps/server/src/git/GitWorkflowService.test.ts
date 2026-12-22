import { ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import { WorktreeActivity } from "./releaseQueue.ts";
import { layerWorktreeActivity } from "./worktreeActivity.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

const testLayer = GitWorkflowService.layerGitOnly.pipe(
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("sees any thread at work in a worktree, not only the one that staged it", () => {
    const shell = (id: string, activeRunId: string | null) =>
      ({
        id,
        activeRunId,
        status: activeRunId ? "running" : "completed",
        pendingRuntimeRequest: null,
        latestUserMessageAt: null,
      }) as unknown as OrchestrationV2ThreadShell;
    const shells = new Map([
      ["owner", shell("owner", null)],
      ["helper", shell("helper", "run")],
      ["quiet", shell("quiet", null)],
      ["adopted", shell("adopted", "run")],
    ]);
    const projections = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
      getThreadWorktreePaths: () =>
        Effect.succeed([
          { threadId: ThreadId.make("owner"), worktreePath: "/work/a" },
          { threadId: ThreadId.make("helper"), worktreePath: "/work/a/nested" },
          { threadId: ThreadId.make("quiet"), worktreePath: "/work/b" },
        ]),
      getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);
    return Effect.gen(function* () {
      const { isWorking } = yield* WorktreeActivity;
      assert.isTrue(yield* isWorking("/work/a", ThreadId.make("owner")));
      assert.isFalse(yield* isWorking("/work/b", ThreadId.make("quiet")));
      assert.isFalse(yield* isWorking("/work/ab", ThreadId.make("quiet")));
      assert.isTrue(yield* isWorking("/attached/repo", ThreadId.make("helper")));
      assert.isTrue(yield* isWorking("/work/c", ThreadId.make("adopted")));
    }).pipe(Effect.provide(layerWorktreeActivity.pipe(Layer.provide(projections))));
  });

  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
