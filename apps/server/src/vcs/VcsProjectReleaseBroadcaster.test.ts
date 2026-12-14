import type { VcsProjectReleaseStatusResult } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { expect } from "vite-plus/test";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsDriverRegistry from "./VcsDriverRegistry.ts";
import * as VcsProcess from "./VcsProcess.ts";
import * as VcsStatusBroadcaster from "./VcsStatusBroadcaster.ts";

const runGit = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const command = ChildProcess.make("git", [...args], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test User",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test User",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      extendEnv: false,
    });
    const code = yield* spawner.exitCode(command);
    if (code !== 0) {
      return yield* Effect.die(`git ${args.join(" ")} failed with exit code ${code}`);
    }
  });

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-release-broadcaster-cfg-",
});

const layerServerSettings = ServerSettings.layerTest();

const layerGitDriver = Layer.mergeAll(GitVcsDriver.layerVcs, GitVcsDriver.layer).pipe(
  Layer.provide(layerServerConfig),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerVcsRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(layerGitDriver));

const layerGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provide(layerGitDriver),
  Layer.provide(layerVcsRegistry),
  Layer.provide(Layer.mock(GitManager.GitManager)({})),
  Layer.provideMerge(NodeServices.layer),
);

const layerBroadcaster = VcsStatusBroadcaster.layer.pipe(
  Layer.provide(layerGitWorkflow),
  Layer.provide(
    Layer.succeed(VcsStatusBroadcaster.VcsAutoPullPolicy, {
      isEnabled: () => Effect.succeed(false),
    }),
  ),
  Layer.provide(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
  Layer.provide(layerServerSettings),
  Layer.provideMerge(NodeServices.layer),
);

const waitForQueueMatch = <A>(queue: Queue.Queue<A>, predicate: (value: A) => boolean) => {
  let last: A | undefined;
  return Effect.gen(function* () {
    while (true) {
      const value = yield* Queue.take(queue);
      last = value;
      if (predicate(value)) return value;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(10),
      orElse: () =>
        Effect.die(`Timed out waiting for project release event; last=${JSON.stringify(last)}`),
    }),
  );
};

it.layer(layerBroadcaster, { excludeTestServices: true })(
  "VcsStatusBroadcaster projectReleases",
  (it) => {
    const withRepos = <A, E>(
      fn: (dirs: {
        readonly root: string;
        readonly bare: string;
        readonly repo: string;
        readonly worktree: string;
      }) => Effect.Effect<
        A,
        E,
        | VcsStatusBroadcaster.VcsStatusBroadcaster
        | FileSystem.FileSystem
        | Path.Path
        | ChildProcessSpawner.ChildProcessSpawner
        | Scope.Scope
      >,
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-release-live-" });
          const bare = path.join(root, "origin.git");
          const repo = path.join(root, "repo");
          const worktree = path.join(root, "wt-a");
          yield* fs.makeDirectory(bare, { recursive: true });
          yield* fs.makeDirectory(repo, { recursive: true });
          yield* runGit(bare, ["init", "--bare", "--initial-branch=main"]);
          yield* runGit(repo, ["init", "--initial-branch=main"]);
          yield* runGit(repo, ["remote", "add", "origin", bare]);
          yield* fs.writeFileString(path.join(repo, "init.txt"), "init\n");
          yield* fs.writeFileString(path.join(repo, "release.sh"), "#!/bin/sh\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "release: v0.1.0"]);
          yield* runGit(repo, ["tag", "v0.1.0"]);
          yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);
          yield* runGit(repo, ["worktree", "add", "-b", "feat/one", worktree, "origin/main"]);
          return yield* fn({ root, bare, repo, worktree });
        }),
      );

    it.effect(
      "streams live updates across worktrees when commits land and when a release tag is created",
      () =>
        withRepos(({ repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

            const repoEvents = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();
            const wtEvents = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();

            const repoFiber = yield* broadcaster.streamProjectReleases({ cwd: repo }).pipe(
              Stream.runForEach((event) => Queue.offer(repoEvents, event).pipe(Effect.asVoid)),
              Effect.forkScoped,
            );
            const wtFiber = yield* broadcaster.streamProjectReleases({ cwd: worktree }).pipe(
              Stream.runForEach((event) => Queue.offer(wtEvents, event).pipe(Effect.asVoid)),
              Effect.forkScoped,
            );

            const initialRepo = yield* waitForQueueMatch(
              repoEvents,
              (e) => e.isRepo && e.latestReleaseTag === "v0.1.0" && e.unshippedCount === 0,
            );
            const initialWt = yield* waitForQueueMatch(
              wtEvents,
              (e) => e.isRepo && e.latestReleaseTag === "v0.1.0" && e.unshippedCount === 0,
            );
            expect(initialRepo.commits).toEqual([]);
            expect(initialWt.commits).toEqual([]);

            yield* fs.writeFileString(path.join(worktree, "m1.txt"), "m1\n");
            yield* runGit(worktree, ["add", "."]);
            yield* runGit(worktree, ["commit", "-m", "First solo merge"]);
            yield* runGit(worktree, ["push", "origin", "HEAD:main"]);

            const afterMergeRepo = yield* waitForQueueMatch(
              repoEvents,
              (e) => e.unshippedCount === 1,
            );
            const afterMergeWt = yield* waitForQueueMatch(wtEvents, (e) => e.unshippedCount === 1);
            expect(afterMergeRepo.commits.map((c) => c.subject)).toEqual(["First solo merge"]);
            expect(afterMergeWt.commits.map((c) => c.subject)).toEqual(["First solo merge"]);

            yield* runGit(repo, ["merge", "--ff-only", "origin/main"]);
            yield* runGit(repo, ["tag", "v0.1.1"]);
            yield* runGit(repo, ["push", "origin", "--tags"]);

            const afterShipWt = yield* waitForQueueMatch(
              wtEvents,
              (e) => e.latestReleaseTag === "v0.1.1" && e.unshippedCount === 0,
            );
            expect(afterShipWt.commits).toEqual([]);

            yield* Fiber.interrupt(repoFiber);
            yield* Fiber.interrupt(wtFiber);
          }),
        ),
    );

    it.effect(
      "fetches remote merges and tags on explicit fetchProjectReleases and propagates fetch errors",
      () =>
        withRepos(({ root, bare, repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

            const events = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();
            const fiber = yield* broadcaster.streamProjectReleases({ cwd: worktree }).pipe(
              Stream.runForEach((event) => Queue.offer(events, event).pipe(Effect.asVoid)),
              Effect.forkScoped,
            );

            yield* waitForQueueMatch(events, (e) => e.unshippedCount === 0);

            const peerClone = path.join(root, "peer");
            yield* runGit(root, ["clone", bare, peerClone]);
            yield* fs.writeFileString(path.join(peerClone, "peer.txt"), "peer\n");
            yield* runGit(peerClone, ["add", "."]);
            yield* runGit(peerClone, ["commit", "-m", "Merged from Kirari"]);
            yield* runGit(peerClone, ["push", "origin", "main"]);

            const refreshed = yield* broadcaster.fetchProjectReleases({
              cwd: worktree,
            });
            expect(refreshed.unshippedCount).toBe(1);
            expect(refreshed.commits.map((c) => c.subject)).toEqual(["Merged from Kirari"]);

            const streamed = yield* waitForQueueMatch(events, (e) => e.unshippedCount === 1);
            expect(streamed.commits.map((c) => c.subject)).toEqual(["Merged from Kirari"]);

            yield* runGit(repo, ["remote", "set-url", "origin", path.join(root, "missing.git")]);
            const failedFetch = yield* Effect.exit(
              broadcaster.fetchProjectReleases({ cwd: worktree }),
            );
            expect(failedFetch._tag).toBe("Failure");

            const retained = yield* broadcaster.refreshProjectReleases({ cwd: worktree });
            expect(retained.unshippedCount).toBe(1);

            yield* Fiber.interrupt(fiber);
          }),
        ),
    );

    it.effect(
      "keeps streaming live updates to remaining worktrees after the first subscriber worktree is removed",
      () =>
        withRepos(({ root, repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;

            const secondWorktree = path.join(root, "wt-b");
            yield* runGit(repo, [
              "worktree",
              "add",
              "-b",
              "feat/two",
              secondWorktree,
              "origin/main",
            ]);

            const firstEvents = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();
            const secondEvents = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();

            const firstFiber = yield* broadcaster.streamProjectReleases({ cwd: worktree }).pipe(
              Stream.runForEach((event) => Queue.offer(firstEvents, event).pipe(Effect.asVoid)),
              Effect.forkScoped,
            );
            yield* waitForQueueMatch(firstEvents, (e) => e.unshippedCount === 0);

            const secondFiber = yield* broadcaster
              .streamProjectReleases({ cwd: secondWorktree })
              .pipe(
                Stream.runForEach((event) => Queue.offer(secondEvents, event).pipe(Effect.asVoid)),
                Effect.forkScoped,
              );
            yield* waitForQueueMatch(secondEvents, (e) => e.unshippedCount === 0);

            yield* Fiber.interrupt(firstFiber);
            yield* runGit(repo, ["worktree", "remove", "--force", worktree]);

            yield* fs.writeFileString(path.join(secondWorktree, "survive.txt"), "ok\n");
            yield* runGit(secondWorktree, ["add", "."]);
            yield* runGit(secondWorktree, ["commit", "-m", "Merged after worktree removal"]);
            yield* runGit(secondWorktree, ["push", "origin", "HEAD:main"]);

            const updated = yield* waitForQueueMatch(secondEvents, (e) => e.unshippedCount === 1);
            expect(updated.commits.map((c) => c.subject)).toEqual([
              "Merged after worktree removal",
            ]);

            yield* Fiber.interrupt(secondFiber);
          }),
        ),
    );

    it.effect("returns isRepo false cleanly for non-git folders", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const plain = yield* fs.makeTempDirectoryScoped({ prefix: "t3-release-non-git-" });

          const result = yield* broadcaster.refreshProjectReleases({ cwd: plain });
          expect(result.isRepo).toBe(false);
          expect(result.unshippedCount).toBe(0);
          expect(result.commits).toEqual([]);
        }),
      ),
    );

    it.effect("updates subscribers when a bare repository switches its symbolic HEAD", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bare-head-switch-" });
          const bare = path.join(root, "repo.git");
          const wtTrunk = path.join(root, "wt-trunk");
          const wtRelease = path.join(root, "wt-release");
          yield* fs.makeDirectory(bare, { recursive: true });
          yield* runGit(bare, ["init", "--bare", "--initial-branch=trunk"]);
          yield* runGit(bare, ["worktree", "add", "--orphan", "-b", "trunk", wtTrunk]);
          yield* fs.writeFileString(path.join(wtTrunk, "release.sh"), "#!/bin/sh\n");
          yield* runGit(wtTrunk, ["add", "."]);
          yield* runGit(wtTrunk, ["commit", "-m", "release: v0.1.0"]);
          yield* runGit(wtTrunk, ["tag", "v0.1.0"]);
          yield* fs.writeFileString(path.join(wtTrunk, "a.txt"), "1\n");
          yield* runGit(wtTrunk, ["add", "."]);
          yield* runGit(wtTrunk, ["commit", "-m", "Trunk merge 1"]);

          yield* runGit(bare, ["worktree", "add", "-b", "release", wtRelease, "trunk"]);
          yield* fs.writeFileString(path.join(wtRelease, "b.txt"), "2\n");
          yield* runGit(wtRelease, ["add", "."]);
          yield* runGit(wtRelease, ["commit", "-m", "Release merge 2"]);

          const events = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();
          const fiber = yield* broadcaster.streamProjectReleases({ cwd: wtTrunk }).pipe(
            Stream.runForEach((event) => Queue.offer(events, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );

          const initial = yield* waitForQueueMatch(
            events,
            (e) => e.branch === "trunk" && e.unshippedCount === 1,
          );
          expect(initial.commits.map((c) => c.subject)).toEqual(["Trunk merge 1"]);

          yield* runGit(bare, ["symbolic-ref", "HEAD", "refs/heads/release"]);

          const switched = yield* waitForQueueMatch(
            events,
            (e) => e.branch === "release" && e.unshippedCount === 2,
          );
          expect(switched.commits[0]?.subject).toBe("Release merge 2");

          yield* Fiber.interrupt(fiber);
        }),
      ),
    );

    it.effect("supports stream, refresh, and fetch directly on a bare repository root", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const broadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bare-root-direct-" });
          const upstream = path.join(root, "upstream.git");
          const seed = path.join(root, "seed");
          const bareClone = path.join(root, "repo.git");
          yield* fs.makeDirectory(upstream, { recursive: true });
          yield* fs.makeDirectory(seed, { recursive: true });
          yield* runGit(upstream, ["init", "--bare", "--initial-branch=main"]);
          yield* runGit(seed, ["init", "--initial-branch=main"]);
          yield* runGit(seed, ["remote", "add", "origin", upstream]);
          yield* fs.writeFileString(path.join(seed, "a.txt"), "1\n");
          yield* fs.writeFileString(path.join(seed, "release.sh"), "#!/bin/sh\n");
          yield* runGit(seed, ["add", "."]);
          yield* runGit(seed, ["commit", "-m", "release: v0.1.0"]);
          yield* runGit(seed, ["tag", "v0.1.0"]);
          yield* runGit(seed, ["push", "-u", "origin", "main", "--tags"]);

          yield* runGit(root, ["clone", "--bare", upstream, bareClone]);

          const events = yield* Queue.unbounded<VcsProjectReleaseStatusResult>();
          const fiber = yield* broadcaster.streamProjectReleases({ cwd: bareClone }).pipe(
            Stream.runForEach((event) => Queue.offer(events, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );

          const initial = yield* waitForQueueMatch(
            events,
            (e) => e.isRepo && e.latestReleaseTag === "v0.1.0" && e.unshippedCount === 0,
          );
          expect(initial.targetRef).toBe("main");

          const refreshed = yield* broadcaster.refreshProjectReleases({ cwd: bareClone });
          expect(refreshed.isRepo).toBe(true);
          expect(refreshed.unshippedCount).toBe(0);

          yield* fs.writeFileString(path.join(seed, "b.txt"), "2\n");
          yield* runGit(seed, ["add", "."]);
          yield* runGit(seed, ["commit", "-m", "Direct bare fetch merge"]);
          yield* runGit(seed, ["push", "origin", "main"]);

          const fetched = yield* broadcaster.fetchProjectReleases({ cwd: bareClone });
          expect(fetched.targetRef).toBe("origin/main");
          expect(fetched.unshippedCount).toBe(1);
          expect(fetched.commits.map((c) => c.subject)).toEqual(["Direct bare fetch merge"]);

          const streamed = yield* waitForQueueMatch(events, (e) => e.unshippedCount === 1);
          expect(streamed.commits.map((c) => c.subject)).toEqual(["Direct bare fetch merge"]);

          yield* Fiber.interrupt(fiber);
        }),
      ),
    );
  },
);
