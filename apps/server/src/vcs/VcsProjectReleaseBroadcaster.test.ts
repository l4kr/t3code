import { ThreadId, type VcsProjectReleaseStatusResult } from "@t3tools/contracts";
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
import { WorktreeActivity } from "../git/releaseQueue.ts";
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

const workingFolders = new Set<string>();
const layerGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provide(
    Layer.succeed(WorktreeActivity, {
      isWorking: (worktree) =>
        Effect.sync(() => workingFolders.has(worktree.split(/[\\/]/).at(-1) ?? "")),
      homeOf: () => Effect.succeed(null),
    }),
  ),
  Layer.provide(layerGitDriver),
  Layer.provide(layerVcsRegistry),
  Layer.provide(Layer.mock(GitManager.GitManager)({})),
  Layer.provideMerge(NodeServices.layer),
);

const layerBroadcaster = VcsStatusBroadcaster.layer.pipe(
  Layer.provideMerge(layerGitWorkflow),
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
        | GitWorkflowService.GitWorkflowService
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
      "pins only inspected files across worktrees and rejects stale or duplicate requests",
      () =>
        withRepos(({ repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
            const threadId = ThreadId.make("fix-1");
            const file = path.join(worktree, "init.txt");
            yield* fs.writeFileString(file, "partially staged");
            yield* runGit(worktree, ["add", "init.txt"]);
            yield* fs.writeFileString(file, "final");
            yield* fs.writeFileString(path.join(worktree, "other.txt"), "unrelated");
            const inspect = service.releaseQueue({ cwd: worktree, action: { kind: "inspect" } });
            const { inspection } = yield* inspect;
            if (!inspection) return yield* Effect.die("Missing inspection");
            expect(inspection.files).toEqual(["init.txt", "other.txt"]);
            const stage = service.releaseQueue({
              cwd: worktree,
              action: {
                kind: "stage",
                threadId,
                title: "Test change",
                files: ["init.txt"],
                expected: null,
                tree: inspection.tree,
                head: inspection.head,
                base: inspection.base,
              },
            });
            yield* fs.writeFileString(file, "changed");
            expect(yield* Effect.isFailure(stage)).toBe(true);
            yield* fs.writeFileString(file, "final");
            yield* stage;
            expect(yield* Effect.isFailure(stage)).toBe(true);
            const status = yield* service.refreshProjectReleases({ cwd: repo });
            const item = status.releaseQueue?.staged[0];
            if (!item) return yield* Effect.die("Missing staged change");
            expect(item.threadId).toBe(threadId);
            yield* runGit(repo, ["diff", "--quiet", item.revision, "HEAD", "--", "other.txt"]);
            yield* runGit(worktree, ["diff", "--quiet", item.revision, "--", "init.txt"]);
            yield* fs.writeFileString(file, "partially staged");
            yield* runGit(worktree, ["diff", "--quiet", "--", "init.txt"]);
            yield* runGit(repo, ["worktree", "remove", "--force", worktree]);
            const prepare = service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "preview",
                threadId: ThreadId.make("preview-1"),
                target: "simulator",
                revisions: [item.revision],
              },
            });
            const batch = yield* prepare;
            expect(batch.queue.current?.revisions).toEqual([item.revision]);
            expect(yield* Effect.isFailure(prepare)).toBe(true);
            const ref = batch.queue.current?.revision;
            if (!ref) return yield* Effect.die("Missing run");
            yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + ref, item.base]);
            const wrong = yield* service.refreshProjectReleases({ cwd: repo });
            expect(wrong.releaseQueue?.current?.revision).toBe(ref);
            yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + ref, item.revision]);
            const unverified = yield* service.refreshProjectReleases({ cwd: repo });
            expect(unverified.releaseQueue?.current?.revision).toBe(ref);
            const proof = {
              checks: "Review and integrated tests passed",
              delivery: "Simulator installed",
              open: "Start App",
              stop: "Close App",
            };
            yield* runGit(repo, [
              "notes",
              "--ref=l4code/releases",
              "add",
              "-m",
              JSON.stringify({ ...proof, result: item.revision }),
              ref,
            ]);
            yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + ref, item.revision]);
            const previewed = yield* service.refreshProjectReleases({ cwd: repo });
            expect(previewed.releaseQueue?.history[0]?.result).toBe(item.revision);
            expect(previewed.releaseQueue?.history[0]?.proof).toEqual({
              ...proof,
              result: item.revision,
            });
            expect(previewed.releaseQueue?.staged[0]).toEqual(item);
            const next = yield* service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                threadId: ThreadId.make("ship-1"),
                preview: ref,
                revisions: [item.revision],
              },
            });
            const lock = next.queue.current?.revision;
            if (!lock) return yield* Effect.die("Missing lock");
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({ cwd: repo, action: { kind: "release", revision: ref } }),
              ),
            ).toBe(true);
            yield* runGit(repo, ["switch", "-c", "mismatched"]);
            yield* fs.writeFileString(path.join(repo, "other.txt"), "not what I previewed");
            yield* runGit(repo, ["add", "other.txt"]);
            yield* runGit(repo, ["commit", "-m", "unrelated"]);
            const unrelated = (yield* fs.readFileString(
              path.join(repo, ".git", "refs", "heads", "mismatched"),
            )).trim();
            yield* runGit(repo, [
              "notes",
              "--ref=l4code/releases",
              "add",
              "-m",
              JSON.stringify({ ...proof, result: unrelated }),
              lock,
            ]);
            yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + lock, unrelated]);
            yield* runGit(repo, ["push", "origin", "mismatched:main"]);
            const mismatch = yield* service.refreshProjectReleases({ cwd: repo });
            expect(mismatch.releaseQueue?.current?.revision).toBe(lock);
            expect(mismatch.releaseQueue?.staged).toEqual([item]);
            expect(mismatch.releaseQueue?.targetHead).toBe(unrelated);
            yield* service.releaseQueue({ cwd: repo, action: { kind: "release", revision: lock } });
            yield* runGit(repo, ["switch", "main"]);
            yield* runGit(repo, ["merge", "--ff-only", "origin/main"]);
            yield* runGit(repo, ["commit", "--allow-empty", "-m", "later change"]);
            yield* runGit(repo, ["push", "origin", "main"]);
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({
                  cwd: repo,
                  action: {
                    kind: "prepare",
                    mode: "ship",
                    threadId: ThreadId.make("ship-2"),
                    preview: ref,
                    revisions: [item.revision],
                  },
                }),
              ),
            ).toBe(true);
            const undo = yield* service.releaseQueue({
              cwd: repo,
              action: { kind: "unstage", revision: item.revision },
            });
            expect(undo.queue.staged).toEqual([]);
            yield* runGit(repo, ["cat-file", "-e", item.revision]);
          }),
        ),
    );

    it.effect("captures the checkout on disk whatever its own index holds", () =>
      withRepos(({ worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const write = (name: string, text: string) =>
            fs.writeFileString(path.join(worktree, name), text);
          yield* write("same.txt", "one");
          yield* write(".gitignore", "*.local\n");
          yield* runGit(worktree, ["add", "."]);
          yield* runGit(worktree, ["commit", "-m", "base"]);
          yield* write("same.txt", "two");
          yield* runGit(worktree, ["add", "same.txt"]);
          yield* write("same.txt", "six");
          yield* write("private.local", "secret");
          yield* runGit(worktree, ["add", "-f", "private.local"]);
          yield* runGit(worktree, ["rm", "--cached", "init.txt"]);
          yield* fs.remove(path.join(worktree, "release.sh"));
          const { inspection } = yield* service.releaseQueue({
            cwd: worktree,
            action: { kind: "inspect" },
          });
          if (!inspection) return yield* Effect.die("Missing inspection");
          expect(inspection.files).toEqual([".gitignore", "release.sh", "same.txt"]);
          yield* runGit(worktree, ["diff", "--quiet", inspection.tree, "--", "same.txt"]);
        }),
      ),
    );

    it.effect("stages a worktree as a mark and takes its work only when it is merged", () =>
      withRepos(({ repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const workflow = yield* GitWorkflowService.GitWorkflowService;
          const threadId = ThreadId.make("done");
          const file = path.join(worktree, "init.txt");
          const mark = service
            .releaseQueue({ cwd: worktree, action: { kind: "mark", threadId, title: "Done" } })
            .pipe(Effect.map(({ queue }) => queue.staged));
          const prepare = (revision: string) =>
            service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                mergeOnly: true,
                threadId: ThreadId.make("merger"),
                revisions: [revision],
              },
            });
          expect(
            yield* Effect.isFailure(
              service.releaseQueue({
                cwd: repo,
                action: { kind: "mark", threadId, title: "Main" },
              }),
            ),
          ).toBe(true);
          const [first] = yield* mark;
          if (!first?.worktree) return yield* Effect.die("Missing mark");
          expect(yield* mark).toEqual([first]);
          const empty = yield* Effect.flip(prepare(first.revision));
          expect(empty.message).toContain("Done: No changes to merge.");
          const remove = workflow.removeWorktree({ cwd: repo, path: worktree, force: true });
          expect((yield* Effect.flip(remove)).message).toContain("Unstage it first");
          expect(yield* fs.exists(file)).toBe(true);

          yield* service.releaseQueue({
            cwd: repo,
            action: { kind: "unstage", revision: first.revision },
          });
          yield* fs.writeFileString(file, "finished");
          yield* fs.writeFileString(path.join(worktree, "new.txt"), "untracked");
          const [again] = yield* mark;
          if (!again) return yield* Effect.die("Missing second mark");
          workingFolders.add(path.basename(worktree));
          expect((yield* Effect.flip(prepare(again.revision))).message).toContain("still working");
          workingFolders.clear();
          const claimed = (yield* prepare(again.revision)).queue;
          const [captured] = claimed.staged;
          if (!captured || !claimed.current) return yield* Effect.die("Missing claim");
          expect(claimed.current.revisions).toEqual([captured.revision]);
          expect(captured).toMatchObject({ threadId, mark: again.mark, count: 2 });
          expect(captured.revision).not.toBe(again.revision);
          yield* runGit(repo, ["cat-file", "-e", captured.revision + ":new.txt"]);
          yield* runGit(worktree, ["diff", "--quiet", captured.revision, "--", "init.txt"]);

          yield* service.releaseQueue({
            cwd: repo,
            action: { kind: "release", revision: claimed.current.revision },
          });
          const retried = (yield* prepare(again.revision)).queue;
          expect(retried.current?.revisions).toEqual([captured.revision]);
          yield* service.releaseQueue({
            cwd: repo,
            action: { kind: "release", revision: retried.current!.revision },
          });
          yield* service.releaseQueue({
            cwd: repo,
            action: { kind: "unstage", revision: captured.revision },
          });
          yield* remove;
          expect(yield* fs.exists(file)).toBe(false);
        }),
      ),
    );

    it.effect("clears a staged thread only when its own commit reached the branch", () =>
      withRepos(({ root, repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const second = path.join(root, "wt-b");
          yield* runGit(repo, ["worktree", "add", "-b", "feat/b", second, "origin/main"]);
          for (const [cwd, id] of [
            [worktree, "a"],
            [second, "b"],
          ] as const) {
            yield* fs.writeFileString(path.join(cwd, "init.txt"), "work of " + id + "\n");
            yield* service.releaseQueue({
              cwd,
              action: { kind: "mark", threadId: ThreadId.make(id), title: id },
            });
          }
          const inspected = yield* service.releaseQueue({
            cwd: worktree,
            action: { kind: "inspect" },
          });
          const { queue } = yield* service.releaseQueue({
            cwd: repo,
            action: {
              kind: "prepare",
              mode: "ship",
              threadId: ThreadId.make("merger"),
              revisions: inspected.queue.staged.map((fix) => fix.revision),
            },
          });
          const claim = queue.current;
          const [first, other] = claim?.revisions ?? [];
          if (!claim || !first || !other) return yield* Effect.die("Missing claim");
          const land = Effect.fn("land")(function* (contents: string) {
            yield* fs.writeFileString(path.join(repo, "init.txt"), contents);
            yield* runGit(repo, ["add", "."]);
            yield* runGit(repo, ["commit", "-m", "rewritten"]);
            yield* runGit(repo, ["push", "origin", "main"]);
            return (yield* spawner.string(
              ChildProcess.make("git", ["rev-parse", "HEAD"], { cwd: repo }),
            )).trim();
          });
          const record = Effect.fn("record")(function* (
            result: string,
            landed?: Record<string, string>,
          ) {
            yield* runGit(repo, [
              "notes",
              "--ref=l4code/releases",
              "add",
              "-f",
              "-m",
              JSON.stringify({
                result,
                checks: "tests",
                delivery: "main",
                ...(landed ? { landed } : {}),
              }),
              claim.revision,
            ]);
            yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + claim.revision, result]);
            const read = (yield* service.refreshProjectReleases({ cwd: repo })).releaseQueue;
            return {
              staged: read?.staged.map((fix) => fix.threadId),
              running: read?.current != null,
            };
          });
          const unrelated = yield* land("unrelated\n");
          const untouched = { staged: ["a", "b"], running: true };
          expect(yield* record(unrelated)).toEqual(untouched);
          expect(yield* record(unrelated, { [first]: unrelated, [other]: claim.base })).toEqual(
            untouched,
          );
          yield* fs.writeFileString(path.join(repo, "large.txt"), "large\n".repeat(200_000));
          const landed = yield* land("unrelated\nwork of a\n");
          expect(yield* record(landed, { [first]: landed, [other]: landed })).toEqual({
            staged: ["b"],
            running: false,
          });
        }),
      ),
    );

    it.effect("refuses a staged worktree that is no longer the one that was staged", () =>
      withRepos(({ root, repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const workflow = yield* GitWorkflowService.GitWorkflowService;
          const threadId = ThreadId.make("moved");
          const mark = Effect.fn("mark")(function* (cwd: string) {
            const { queue } = yield* service.releaseQueue({
              cwd,
              action: { kind: "mark", threadId, title: "Moved" },
            });
            const [fix] = queue.staged;
            if (!fix || queue.staged.length !== 1) return yield* Effect.die("Missing mark");
            return fix;
          });
          const prepare = (revision: string) =>
            service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                threadId: ThreadId.make("merger"),
                revisions: [revision],
              },
            });
          yield* fs.writeFileString(path.join(worktree, "init.txt"), "finished");
          const first = yield* mark(worktree);
          yield* runGit(worktree, ["switch", "-c", "other"]);
          expect((yield* Effect.flip(prepare(first.revision))).message).toContain(
            "changed since it was staged",
          );
          expect((yield* mark(worktree)).branch).toBe("other");

          const twice = service.releaseQueue({
            cwd: worktree,
            action: { kind: "mark", threadId: ThreadId.make("guest"), title: "Guest" },
          });
          expect((yield* Effect.flip(twice)).message).toContain("already staged from: Moved");

          const second = path.join(root, "wt-b");
          yield* runGit(repo, ["worktree", "add", "-b", "feat/b", second, "origin/main"]);
          yield* fs.writeFileString(path.join(second, "init.txt"), "elsewhere");
          const moved = yield* mark(second);
          const { queue } = yield* prepare(moved.revision);
          yield* runGit(second, [
            "diff",
            "--quiet",
            queue.current?.revisions[0] ?? "",
            "--",
            "init.txt",
          ]);

          yield* runGit(repo, ["update-ref", "refs/l4code/release-queue", "HEAD"]);
          expect(
            (yield* Effect.flip(workflow.removeWorktree({ cwd: repo, path: second, force: true })))
              .message,
          ).toContain("Could not check whether this worktree is staged");
          expect(yield* fs.exists(second)).toBe(true);
        }),
      ),
    );

    it.effect("orders a staged worktree built on another one after it", () =>
      withRepos(({ root, repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const child = path.join(root, "wt-b");
          yield* fs.writeFileString(path.join(worktree, "init.txt"), "base");
          yield* runGit(worktree, ["commit", "-am", "base work"]);
          yield* runGit(repo, ["worktree", "add", "-b", "feat/child", child, "feat/one"]);
          yield* fs.writeFileString(path.join(child, "init.txt"), "base and more");
          yield* runGit(child, ["commit", "-am", "child work"]);
          for (const [cwd, id] of [
            [child, "child"],
            [worktree, "parent"],
          ] as const)
            yield* service.releaseQueue({
              cwd,
              action: { kind: "mark", threadId: ThreadId.make(id), title: id },
            });
          const staged = (yield* service.releaseQueue({ cwd: child, action: { kind: "inspect" } }))
            .queue.staged;
          const prepare = (revisions: string[]) =>
            service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                threadId: ThreadId.make("merger"),
                revisions,
              },
            });
          const alone = staged.find((fix) => fix.threadId === "child");
          if (!alone) return yield* Effect.die("Missing child");
          expect((yield* Effect.flip(prepare([alone.revision]))).message).toContain(
            "prerequisites first: child",
          );
          const { queue } = yield* prepare(staged.map((fix) => fix.revision));
          expect(queue.staged.map((fix) => fix.threadId)).toEqual(["parent", "child"]);
          expect(queue.current?.revisions).toEqual(queue.staged.map((fix) => fix.revision));
          expect(queue.staged[1]?.dependencies).toEqual([queue.staged[0]?.revision]);
        }),
      ),
    );

    it.effect(
      "stages the dependent branch first without tying unrelated partial fixes to its shared head",
      () =>
        withRepos(({ repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
            const save = Effect.fn("save")(function* (id: string, selected?: string[]) {
              const { inspection } = yield* service.releaseQueue({
                cwd: worktree,
                action: { kind: "inspect" },
              });
              if (!inspection) return yield* Effect.die("Missing inspection");
              const { queue } = yield* service.releaseQueue({
                cwd: worktree,
                action: {
                  ...inspection,
                  kind: "stage",
                  threadId: ThreadId.make(id),
                  title: id,
                  files: selected ?? inspection.files,
                  expected: null,
                },
              });
              return queue.staged;
            });
            yield* fs.writeFileString(path.join(worktree, "init.txt"), "A");
            yield* runGit(worktree, ["commit", "-am", "base fix"]);
            yield* runGit(worktree, ["switch", "-c", "feat/two"]);
            yield* fs.writeFileString(path.join(worktree, "init.txt"), "A and B");
            yield* runGit(worktree, ["commit", "-am", "depends on A"]);
            const first = (yield* save("B"))[0];
            if (!first) return yield* Effect.die("Missing B");
            const running = (yield* service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                threadId: ThreadId.make("coordinator"),
                revisions: [first.revision],
              },
            })).queue.current;
            if (!running) return yield* Effect.die("Missing claim");
            yield* fs.writeFileString(path.join(worktree, "independent.txt"), "B-side edit");
            yield* save("independent", ["independent.txt"]);
            yield* runGit(worktree, ["switch", "feat/one"]);
            yield* fs.writeFileString(path.join(worktree, "other.txt"), "separate");
            yield* save("separate", ["other.txt"]);
            expect(yield* Effect.isFailure(save("A", ["init.txt"]))).toBe(true);
            yield* service.releaseQueue({
              cwd: repo,
              action: { kind: "release", revision: running.revision },
            });
            const fixes = yield* save("A", ["init.txt"]);
            const a = fixes.find((item) => item.threadId === "A");
            const b = fixes.find((item) => item.threadId === "B");
            const other = fixes.find((item) => item.threadId === "separate");
            if (!a || !b || !other) return yield* Effect.die("Missing staged change");
            expect(b.dependencies).toEqual([a.revision]);
            expect(a.dependencies).toEqual([]);
            expect(other.dependencies).toEqual([]);
            expect(fixes.find((item) => item.threadId === "independent")?.dependencies).toEqual([]);
            expect(fixes.indexOf(a)).toBeLessThan(fixes.indexOf(b));
            yield* runGit(worktree, ["switch", "feat/two"]);
            const later = yield* save("also-independent", ["independent.txt"]);
            expect(
              later.find((item) => item.threadId === "also-independent")?.dependencies,
            ).toEqual([]);
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({
                  cwd: repo,
                  action: { kind: "unstage", revision: a.revision },
                }),
              ),
            ).toBe(true);
          }),
        ),
    );

    it.effect(
      "keeps release history available when queue storage cannot be decoded and refuses mutations",
      () =>
        withRepos(({ repo }) =>
          Effect.gen(function* () {
            const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
            yield* runGit(repo, ["update-ref", "refs/l4code/release-queue", "HEAD"]);
            const status = yield* service.refreshProjectReleases({ cwd: repo });
            expect(status.latestReleaseTag).toBe("v0.1.0");
            expect(status.releaseQueue).toBeUndefined();
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({ cwd: repo, action: { kind: "inspect" } }),
              ),
            ).toBe(true);
          }),
        ),
    );

    it.effect(
      "keeps every conflicting config change and checks dependency boundaries before starting an agent",
      () =>
        withRepos(({ repo, worktree }) =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const path = yield* Path.Path;
            const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
            const initial = "limit=10\napi=1\n\n\n\n\n\nworker=1\n";
            const file = path.join(worktree, "config.ini");
            yield* fs.writeFileString(path.join(repo, "config.ini"), initial);
            yield* runGit(repo, ["add", "config.ini"]);
            yield* runGit(repo, ["commit", "-m", "base limits"]);
            yield* runGit(repo, ["push", "origin", "main"]);
            yield* runGit(worktree, ["merge", "--ff-only", "origin/main"]);
            const save = Effect.fn("save")(function* (id: string, config: string) {
              yield* fs.writeFileString(file, config);
              const { inspection } = yield* service.releaseQueue({
                cwd: worktree,
                action: { kind: "inspect" },
              });
              if (!inspection) return yield* Effect.die("Missing inspection");
              const result = yield* service.releaseQueue({
                cwd: worktree,
                action: {
                  kind: "stage",
                  ...inspection,
                  threadId: ThreadId.make(id),
                  title: id,
                  expected: null,
                },
              });
              const item = result.queue.staged.at(-1);
              if (!item) return yield* Effect.die("Missing saved change");
              return item;
            });
            const first = yield* save("api", initial.replace("api=1", "api=6"));
            const second = yield* save("workers", initial.replace("worker=1", "worker=7"));
            const third = yield* save("api-override", initial.replace("api=1", "api=5"));
            yield* runGit(worktree, ["restore", "config.ini"]);
            yield* runGit(worktree, ["merge", "--ff-only", first.revision]);
            yield* runGit(worktree, ["merge", "--no-edit", second.revision]);
            const text = yield* fs.readFileString(file);
            const values = text
              .trim()
              .split(/\n+/)
              .map((line) => Number(line.split("=")[1]));
            expect(values).toEqual([10, 6, 7]);
            expect((values[1] ?? 0) + (values[2] ?? 0)).toBeGreaterThan(values[0] ?? 0);
            const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
            const code = yield* spawner.exitCode(
              ChildProcess.make("git", ["merge", "--no-commit", third.revision], {
                cwd: worktree,
                env: { GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
              }),
            );
            expect(code).toBe(1);
            expect(yield* fs.readFileString(file)).toContain("<<<<<<<");
            yield* runGit(worktree, ["merge", "--abort"]);
            const dependent = yield* save("combined", text + "test=1\n");
            expect(dependent.dependencies).toEqual([first.revision, second.revision]);
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({
                  cwd: repo,
                  action: { kind: "unstage", revision: first.revision },
                }),
              ),
            ).toBe(true);
            expect(
              yield* Effect.isFailure(
                service.releaseQueue({
                  cwd: repo,
                  action: {
                    kind: "prepare",
                    mode: "ship",
                    threadId: ThreadId.make("coordinator"),
                    revisions: [dependent.revision],
                  },
                }),
              ),
            ).toBe(true);
            const ready = yield* service.releaseQueue({
              cwd: repo,
              action: {
                kind: "prepare",
                mode: "ship",
                threadId: ThreadId.make("coordinator"),
                revisions: [first.revision, second.revision, third.revision, dependent.revision],
              },
            });
            const claim = ready.queue.current;
            if (!claim) return yield* Effect.die("Missing combined claim");
            expect(claim.revisions.length).toBe(4);
            yield* runGit(worktree, ["restore", "config.ini"]);
            yield* runGit(worktree, ["merge", "--no-edit", "-X", "theirs", dependent.revision]);
            expect(yield* fs.readFileString(file)).toEqual(text + "test=1\n");
            const conflict = yield* spawner.exitCode(
              ChildProcess.make("git", ["merge", "--no-commit", third.revision], {
                cwd: worktree,
                env: { GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" },
              }),
            );
            expect(conflict).toBe(1);
            const integrated = "limit=12\napi=5\n\n\n\n\n\nworker=7\ntest=1\n";
            yield* fs.writeFileString(file, integrated);
            yield* runGit(worktree, ["commit", "-am", "respect overrides and combined capacity"]);
            for (const id of claim.revisions)
              yield* runGit(worktree, ["merge-base", "--is-ancestor", id, "HEAD"]);
            const result = (yield* fs.readFileString(
              path.join(repo, ".git", "refs", "heads", "feat", "one"),
            )).trim();
            const receipt = "refs/l4code/receipts/" + claim.revision;
            const report = Effect.fn("report")(function* (revision: string) {
              yield* runGit(repo, [
                "notes",
                "--ref=l4code/releases",
                "add",
                "-f",
                "-m",
                JSON.stringify({
                  result: revision,
                  checks: "config totals",
                  delivery: "published",
                  deployed: "test host",
                  running: "health probe 200",
                }),
                claim.revision,
              ]);
              yield* runGit(repo, ["update-ref", receipt, revision]);
              return (yield* service.refreshProjectReleases({ cwd: repo })).releaseQueue;
            });
            expect((yield* report(result))?.current?.revision).toBe(claim.revision);
            expect((yield* report(first.revision))?.staged).toHaveLength(4);
            yield* runGit(worktree, ["push", "origin", "HEAD:main"]);
            expect((yield* report(first.revision))?.staged).toHaveLength(4);
            const landed = yield* report(result);
            expect(landed?.current).toBeNull();
            expect(landed?.history[0]?.proof).toEqual({
              result,
              checks: "config totals",
              delivery: "published",
              deployed: "test host",
              running: "health probe 200",
            });
            expect(landed?.staged).toEqual([]);
            expect(
              (yield* service.refreshProjectReleases({ cwd: repo })).releaseQueue?.history,
            ).toHaveLength(1);
            yield* runGit(repo, ["merge", "--ff-only", "origin/main"]);
            expect(yield* fs.readFileString(path.join(repo, "config.ini"))).toBe(integrated);
            yield* runGit(repo, ["diff", "--quiet", "main", "origin/main"]);
          }),
        ),
    );

    it.effect("clears merged fixes and keeps one the agent holds back", () =>
      withRepos(({ repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const save = Effect.fn("save")(function* (id: string) {
            yield* fs.writeFileString(path.join(worktree, id + ".txt"), id + "\n");
            const { inspection } = yield* service.releaseQueue({
              cwd: worktree,
              action: { kind: "inspect" },
            });
            if (!inspection) return yield* Effect.die("Missing inspection");
            const result = yield* service.releaseQueue({
              cwd: worktree,
              action: {
                kind: "stage",
                ...inspection,
                threadId: ThreadId.make(id),
                title: id,
                expected: null,
              },
            });
            const item = result.queue.staged.at(-1);
            if (!item) return yield* Effect.die("Missing saved change");
            yield* runGit(worktree, ["clean", "-fdq"]);
            return item;
          });
          const kept = yield* save("alerts");
          const held = yield* save("polls");
          const ready = yield* service.releaseQueue({
            cwd: repo,
            action: {
              kind: "prepare",
              mode: "ship",
              mergeOnly: true,
              threadId: ThreadId.make("coordinator"),
              revisions: [kept.revision, held.revision],
            },
          });
          const claim = ready.queue.current;
          if (!claim) return yield* Effect.die("Missing claim");
          yield* runGit(worktree, ["merge", "--ff-only", kept.revision]);
          yield* runGit(worktree, ["push", "origin", "HEAD:main"]);
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const result = (yield* spawner.string(
            ChildProcess.make("git", ["rev-parse", "HEAD"], { cwd: worktree }),
          )).trim();
          yield* runGit(repo, [
            "notes",
            "--ref=l4code/releases",
            "add",
            "-m",
            JSON.stringify({
              result,
              checks: "tests",
              delivery: "pushed",
              held: [held.revision],
            }),
            claim.revision,
          ]);
          yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + claim.revision, result]);
          const queue = (yield* service.refreshProjectReleases({ cwd: repo })).releaseQueue;
          expect(queue?.current).toBeNull();
          expect(queue?.staged.map((fix) => fix.revision)).toEqual([held.revision]);
          expect(queue?.history[0]).toMatchObject({ revisions: [kept.revision], mergeOnly: true });
        }),
      ),
    );

    it.effect("ships a preview that held a fix back", () =>
      withRepos(({ repo, worktree }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const service = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
          const save = Effect.fn("save")(function* (id: string) {
            yield* fs.writeFileString(path.join(worktree, id + ".txt"), id + "\n");
            const { inspection } = yield* service.releaseQueue({
              cwd: worktree,
              action: { kind: "inspect" },
            });
            if (!inspection) return yield* Effect.die("Missing inspection");
            const result = yield* service.releaseQueue({
              cwd: worktree,
              action: {
                kind: "stage",
                ...inspection,
                threadId: ThreadId.make(id),
                title: id,
                expected: null,
              },
            });
            const item = result.queue.staged.at(-1);
            if (!item) return yield* Effect.die("Missing saved change");
            yield* runGit(worktree, ["clean", "-fdq"]);
            return item;
          });
          const kept = yield* save("alerts");
          const held = yield* save("polls");
          const ready = yield* service.releaseQueue({
            cwd: repo,
            action: {
              kind: "prepare",
              mode: "preview",
              target: "local",
              threadId: ThreadId.make("coordinator"),
              revisions: [kept.revision, held.revision],
            },
          });
          const claim = ready.queue.current;
          if (!claim) return yield* Effect.die("Missing claim");
          yield* runGit(worktree, ["merge", "--ff-only", kept.revision]);
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const result = (yield* spawner.string(
            ChildProcess.make("git", ["rev-parse", "HEAD"], { cwd: worktree }),
          )).trim();
          yield* runGit(repo, [
            "notes",
            "--ref=l4code/releases",
            "add",
            "-m",
            JSON.stringify({ result, checks: "tests", delivery: "local", held: [held.revision] }),
            claim.revision,
          ]);
          yield* runGit(repo, ["update-ref", "refs/l4code/receipts/" + claim.revision, result]);
          const previewed = (yield* service.refreshProjectReleases({ cwd: repo })).releaseQueue;
          expect(previewed?.history[0]?.revisions).toEqual([kept.revision]);
          const shipping = yield* service.releaseQueue({
            cwd: repo,
            action: {
              kind: "prepare",
              mode: "ship",
              threadId: ThreadId.make("shipper"),
              revisions: [kept.revision],
              preview: claim.revision,
            },
          });
          expect(shipping.queue.current?.preview).toBe(claim.revision);
        }),
      ),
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
