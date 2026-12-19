import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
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

  it.effect("publishes one edited file to the default branch without touching other work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-publish-file-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (cwd: string, ...args: string[]) =>
        driver
          .execute({ operation: "test.publishFile", cwd, args })
          .pipe(Effect.map((result) => result.stdout.trim()));
      const remote = root + "/remote.git";
      const onRemote = (...args: string[]) => git(root, "--git-dir", remote, ...args);
      const cwd = root + "/local";
      const other = root + "/other";
      const path = "skills/ship/SKILL.md";
      const local = cwd + "/" + path;
      yield* git(root, "init", "--bare", "-b", "main", remote);
      const clone = Effect.fnUntraced(function* (to: string) {
        yield* git(root, "clone", remote, to);
        yield* git(to, "config", "user.email", "t@t");
        yield* git(to, "config", "user.name", "t");
      });
      yield* clone(other);
      yield* git(other, "checkout", "-B", "main");
      yield* fs.makeDirectory(other + "/skills/ship", { recursive: true });
      yield* fs.writeFileString(other + "/" + path, "one\n");
      yield* fs.writeFileString(other + "/notes.md", "notes\n");
      yield* git(other, "add", "-A");
      yield* git(other, "commit", "-m", "init");
      yield* git(other, "push", "origin", "main");
      yield* clone(cwd);
      const publish = (original: string, contents: string) =>
        workflow.publishFile({ cwd, relativePath: path, original, contents });

      yield* fs.writeFileString(cwd + "/notes.md", "unfinished\n");
      yield* fs.writeFileString(cwd + "/staged.md", "staged\n");
      yield* git(cwd, "add", "staged.md");
      const first = yield* publish("one\n", "two\n");
      assert.deepInclude(first, { status: "published", branch: "main", checkoutUpdated: true });
      assert.equal(yield* onRemote("show", "main:" + path), "two");
      assert.equal(yield* onRemote("diff", "--name-only", "main~1", "main"), path);
      assert.equal(yield* git(cwd, "rev-parse", "HEAD"), yield* onRemote("rev-parse", "main"));
      assert.equal(yield* fs.readFileString(cwd + "/notes.md"), "unfinished\n");
      assert.equal(yield* git(cwd, "diff", "--cached", "--name-only"), "staged.md");
      assert.equal(yield* git(cwd, "diff", "--name-only"), "notes.md");

      yield* fs.writeFileString(local, "edited on disk\n");
      assert.deepInclude(yield* publish("edited on disk\n", "three\n"), {
        status: "published",
        checkoutUpdated: true,
      });
      assert.equal(yield* git(cwd, "diff", "HEAD", "--name-only", "--", path), "");

      yield* git(other, "pull");
      yield* fs.writeFileString(other + "/" + path, "someone else\n");
      yield* git(other, "commit", "-am", "theirs");
      yield* git(other, "push", "origin", "main");
      const theirs = yield* onRemote("rev-parse", "main");
      assert.deepEqual(yield* publish("three\n", "four\n"), { status: "source-changed" });
      assert.equal(yield* onRemote("rev-parse", "main"), theirs);
      assert.equal((yield* fs.readFileString(local)).trim(), "someone else");

      yield* git(cwd, "checkout", "-b", "topic");
      assert.deepInclude(yield* publish("someone else\n", "five\n"), {
        status: "published",
        checkoutUpdated: false,
      });
      assert.equal(yield* onRemote("show", "main:" + path), "five");
      assert.equal((yield* fs.readFileString(local)).trim(), "someone else");
      assert.equal(yield* git(cwd, "rev-parse", "HEAD"), theirs);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
