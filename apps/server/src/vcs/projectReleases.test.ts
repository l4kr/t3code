import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import * as VcsProcess from "./VcsProcess.ts";
import {
  emptyProjectReleaseStatus,
  isRelevantProjectReleaseRefPath,
  parseProjectReleaseCommits,
  parseShipConfig,
} from "./projectReleases.ts";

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

const layer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-releases-cfg-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

describe("projectReleases pure helpers", () => {
  it("parses valid scripts/ship.json branch and remote", () => {
    expect(parseShipConfig(JSON.stringify({ branch: "trunk", remote: "upstream" }))).toEqual({
      branch: "trunk",
      remote: "upstream",
    });
  });

  it("ignores invalid or unsafe ref values in ship.json", () => {
    expect(parseShipConfig(JSON.stringify({ branch: "--exec=bad", remote: "origin" }))).toEqual({
      remote: "origin",
    });
    expect(parseShipConfig(JSON.stringify({ branch: "a..b", remote: "has space" }))).toEqual({});
    expect(parseShipConfig("{not valid json")).toBeNull();
  });

  it("parses git log records including colons and special characters", () => {
    const raw = [
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\x1faaaaaaa\x1ffeat(web): show merge count | live\x1f2026-12-06T12:00:00+01:00\x1e",
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\x1fbbbbbbb\x1ffix: handle empty tag\x1f2026-12-05T10:30:00+01:00\x1e",
    ].join("\n");

    expect(parseProjectReleaseCommits(raw)).toEqual([
      {
        sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        shortSha: "aaaaaaa",
        subject: "feat(web): show merge count | live",
        committedAt: "2026-12-06T12:00:00+01:00",
      },
      {
        sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        shortSha: "bbbbbbb",
        subject: "fix: handle empty tag",
        committedAt: "2026-12-05T10:30:00+01:00",
      },
    ]);
    expect(parseProjectReleaseCommits("")).toEqual([]);
  });

  it("creates an empty non-repo status", () => {
    expect(emptyProjectReleaseStatus(false)).toEqual({
      isRepo: false,
      branch: null,
      targetRef: null,
      latestReleaseTag: null,
      latestReleaseAt: null,
      unshippedCount: 0,
      commits: [],
      hasMoreCommits: false,
    });
  });

  it("watches branch, remote, tag and release evidence refs", () => {
    expect(isRelevantProjectReleaseRefPath("heads/main")).toBe(true);
    expect(isRelevantProjectReleaseRefPath("remotes/origin/main")).toBe(true);
    expect(isRelevantProjectReleaseRefPath("tags/v1.0.0")).toBe(true);
    expect(isRelevantProjectReleaseRefPath("heads/main.lock")).toBe(false);
    expect(isRelevantProjectReleaseRefPath("remotes/origin/main.lock")).toBe(false);
    expect(isRelevantProjectReleaseRefPath("t3/checkpoints/thread-1")).toBe(false);
    expect(isRelevantProjectReleaseRefPath("stash")).toBe(false);
    expect(isRelevantProjectReleaseRefPath("notes/commits")).toBe(false);
    expect(isRelevantProjectReleaseRefPath("notes/l4code/releases")).toBe(true);
  });
});

it.layer(layer)("GitVcsDriver projectReleaseStatus", (it) => {
  const withTempRepos = <A, E>(
    fn: (dirs: {
      readonly root: string;
      readonly bare: string;
      readonly repo: string;
    }) => Effect.Effect<
      A,
      E,
      | GitVcsDriver.GitVcsDriver
      | FileSystem.FileSystem
      | Path.Path
      | ChildProcessSpawner.ChildProcessSpawner
    >,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-project-releases-" });
        const bare = path.join(root, "origin.git");
        const repo = path.join(root, "repo");
        yield* fs.makeDirectory(bare, { recursive: true });
        yield* fs.makeDirectory(repo, { recursive: true });
        yield* runGit(bare, ["init", "--bare", "--initial-branch=main"]);
        yield* runGit(repo, ["init", "--initial-branch=main"]);
        yield* runGit(repo, ["remote", "add", "origin", bare]);
        yield* fs.writeFileString(path.join(repo, "release.sh"), "#!/bin/sh\n");
        return yield* fn({ root, bare, repo });
      }),
    );

  it.effect("lists no merges on main before its first release tag", () =>
    withTempRepos(({ repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Initial commit"]);
        yield* fs.writeFileString(path.join(repo, "b.txt"), "2\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Upstream contributor commit"]);
        yield* runGit(repo, ["push", "-u", "origin", "main"]);

        const status = yield* driver.projectReleaseStatus({ cwd: repo });

        expect(status.isRepo).toBe(true);
        expect(status.branch).toBe("main");
        expect(status.targetRef).toBe("origin/main");
        expect(status.latestReleaseTag).toBeNull();
        expect(status.latestReleaseAt).toBeNull();
        expect(status.unshippedCount).toBe(0);
        expect(status.hasMoreCommits).toBe(false);
        expect(status.commits).toEqual([]);
      }),
    ),
  );

  it.effect("lists no merges in a repository nobody set up to merge and ship", () =>
    withTempRepos(({ repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fs.remove(path.join(repo, "release.sh"));
        yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Maintainer release"]);
        yield* runGit(repo, ["tag", "v1.20.29"]);
        yield* fs.writeFileString(path.join(repo, "b.txt"), "2\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Maintainer commit"]);
        yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);
        yield* fs.writeFileString(path.join(repo, "release.sh"), "#!/bin/sh\n");

        const status = yield* driver.projectReleaseStatus({ cwd: repo });

        expect(status.targetRef).toBe("origin/main");
        expect(status.latestReleaseTag).toBeNull();
        expect(status.unshippedCount).toBe(0);
        expect(status.commits).toEqual([]);
      }),
    ),
  );

  it.effect(
    "counts only first-parent commits after the latest v* tag and ignores non-release tags",
    () =>
      withTempRepos(({ repo }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;

          yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "release: v0.5.3"]);
          yield* runGit(repo, ["tag", "-a", "v0.5.3", "-m", "v0.5.3"]);
          yield* runGit(repo, ["tag", "up-v0.9.0"]);

          yield* fs.writeFileString(path.join(repo, "b.txt"), "2\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "First feature"]);
          yield* runGit(repo, ["tag", "mobile-android-build/2.4.0/abc"]);

          yield* runGit(repo, ["checkout", "-b", "upstream-sync"]);
          yield* fs.writeFileString(path.join(repo, "u1.txt"), "u1\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Upstream commit 1"]);
          yield* fs.writeFileString(path.join(repo, "u2.txt"), "u2\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Upstream commit 2"]);

          yield* runGit(repo, ["checkout", "main"]);
          yield* runGit(repo, ["merge", "--no-ff", "upstream-sync", "-m", "Merge upstream"]);

          yield* fs.writeFileString(path.join(repo, "c.txt"), "3\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Second feature"]);
          yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);

          const status = yield* driver.projectReleaseStatus({ cwd: repo });

          expect(status.latestReleaseTag).toBe("v0.5.3");
          expect(status.latestReleaseAt).not.toBeNull();
          expect(status.unshippedCount).toBe(3);
          expect(status.commits.map((c) => c.subject)).toEqual([
            "Second feature",
            "Merge upstream",
            "First feature",
          ]);
        }),
      ),
  );

  it.effect("reads main merges accurately from a feature worktree and respects limit", () =>
    withTempRepos(({ root, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "release: v0.1.13-l4kr.10"]);
        yield* runGit(repo, ["tag", "v0.1.13-l4kr.10"]);
        yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);

        const worktree = path.join(root, "wt-feature");
        yield* runGit(repo, ["worktree", "add", "-b", "feat/work", worktree, "origin/main"]);

        for (const index of [1, 2, 3]) {
          yield* fs.writeFileString(path.join(repo, `m${index}.txt`), `${index}\n`);
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", `Landed merge ${index}`]);
        }
        yield* runGit(repo, ["push", "origin", "main"]);

        yield* fs.writeFileString(path.join(worktree, "wip.txt"), "wip\n");
        yield* runGit(worktree, ["add", "."]);
        yield* runGit(worktree, ["commit", "-m", "Unmerged branch commit"]);

        const status = yield* driver.projectReleaseStatus({ cwd: worktree, limit: 2 });

        expect(status.isRepo).toBe(true);
        expect(status.branch).toBe("main");
        expect(status.targetRef).toBe("origin/main");
        expect(status.latestReleaseTag).toBe("v0.1.13-l4kr.10");
        expect(status.unshippedCount).toBe(3);
        expect(status.hasMoreCommits).toBe(true);
        expect(status.commits.map((c) => c.subject)).toEqual(["Landed merge 3", "Landed merge 2"]);
      }),
    ),
  );

  it.effect("honors scripts/ship.json custom branch and fetches remote tags on refresh", () =>
    withTempRepos(({ root, bare, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* runGit(repo, ["checkout", "-b", "trunk"]);
        yield* fs.makeDirectory(path.join(repo, "scripts"), { recursive: true });
        yield* fs.writeFileString(
          path.join(repo, "scripts", "ship.json"),
          JSON.stringify({ branch: "trunk", remote: "origin" }),
        );
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Setup trunk"]);
        yield* runGit(repo, ["tag", "v1.0.0"]);
        yield* runGit(repo, ["push", "-u", "origin", "trunk", "--tags"]);

        const otherMachine = path.join(root, "other-machine");
        yield* runGit(root, ["clone", "--branch", "trunk", bare, otherMachine]);
        yield* fs.writeFileString(path.join(otherMachine, "remote.txt"), "from mac\n");
        yield* runGit(otherMachine, ["add", "."]);
        yield* runGit(otherMachine, ["commit", "-m", "Merged on Mac"]);
        yield* runGit(otherMachine, ["push", "origin", "trunk"]);

        const beforeFetch = yield* driver.projectReleaseStatus({ cwd: repo });
        expect(beforeFetch.branch).toBe("trunk");
        expect(beforeFetch.unshippedCount).toBe(0);

        yield* driver.fetchProjectReleaseRefs(repo);
        const afterMergeFetch = yield* driver.projectReleaseStatus({ cwd: repo });
        expect(afterMergeFetch.unshippedCount).toBe(1);
        expect(afterMergeFetch.commits.map((c) => c.subject)).toEqual(["Merged on Mac"]);

        yield* runGit(otherMachine, ["tag", "v1.0.1"]);
        yield* runGit(otherMachine, ["push", "origin", "--tags"]);

        yield* driver.fetchProjectReleaseRefs(repo);
        const afterShipFetch = yield* driver.projectReleaseStatus({ cwd: repo });
        expect(afterShipFetch.latestReleaseTag).toBe("v1.0.1");
        expect(afterShipFetch.unshippedCount).toBe(0);
        expect(afterShipFetch.commits).toEqual([]);
      }),
    ),
  );

  it.effect("returns isRepo false for non-git directories", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const plainDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-non-git-" });

        const status = yield* driver.projectReleaseStatus({ cwd: plainDir });
        expect(status).toEqual(emptyProjectReleaseStatus(false));
      }),
    ),
  );

  it.effect(
    "prefers configured ship.json local branch over origin/main when remote configured branch is missing",
    () =>
      withTempRepos(({ repo }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;

          yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Main base"]);
          yield* runGit(repo, ["tag", "v1.0.0"]);
          yield* runGit(repo, ["push", "-u", "origin", "main"]);

          yield* runGit(repo, ["checkout", "-b", "trunk"]);
          yield* fs.makeDirectory(path.join(repo, "scripts"), { recursive: true });
          yield* fs.writeFileString(
            path.join(repo, "scripts", "ship.json"),
            JSON.stringify({ branch: "trunk", remote: "origin" }),
          );
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Trunk local commit"]);

          const status = yield* driver.projectReleaseStatus({ cwd: repo });
          expect(status.branch).toBe("trunk");
          expect(status.targetRef).toBe("trunk");
          expect(status.unshippedCount).toBe(1);
          expect(status.commits[0]?.subject).toBe("Trunk local commit");
        }),
      ),
  );

  it.effect(
    "returns unavailable targetRef instead of counting a feature checkout HEAD when no main branch exists",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-no-main-" });
          const repo = path.join(root, "repo");
          yield* fs.makeDirectory(repo, { recursive: true });
          yield* runGit(repo, ["init", "--initial-branch=feat/wip"]);
          yield* fs.writeFileString(path.join(repo, "wip.txt"), "wip\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Feature work"]);

          const status = yield* driver.projectReleaseStatus({ cwd: repo });
          expect(status).toEqual(emptyProjectReleaseStatus(true));
        }),
      ),
  );

  it.effect("propagates fetch errors instead of reporting silent success", () =>
    withTempRepos(({ repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Init"]);
        yield* runGit(repo, ["remote", "set-url", "origin", "/nonexistent/origin.git"]);

        const exit = yield* Effect.exit(driver.fetchProjectReleaseRefs(repo));
        expect(exit._tag).toBe("Failure");
      }),
    ),
  );

  it.effect("fetches relative remote URLs from the primary checkout root", () =>
    withTempRepos(({ root, bare, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;

        yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "release: v0.1.0"]);
        yield* runGit(repo, ["tag", "v0.1.0"]);
        yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);
        yield* runGit(repo, ["remote", "set-url", "origin", "../origin.git"]);

        const peer = path.join(root, "peer");
        yield* runGit(root, ["clone", bare, peer]);
        yield* fs.writeFileString(path.join(peer, "rel.txt"), "rel\n");
        yield* runGit(peer, ["add", "."]);
        yield* runGit(peer, ["commit", "-m", "Relative remote merge"]);
        yield* runGit(peer, ["push", "origin", "main"]);

        yield* driver.fetchProjectReleaseRefs(repo);
        const status = yield* driver.projectReleaseStatus({ cwd: repo });
        expect(status.unshippedCount).toBe(1);
        expect(status.commits.map((c) => c.subject)).toEqual(["Relative remote merge"]);
      }),
    ),
  );

  it.effect(
    "reads scripts/ship.json from bare repo HEAD even when the bare dir is named .git",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bare-dotgit-" });
          const bare = path.join(root, ".git");
          const trunkWt = path.join(root, "wt-trunk");
          const releaseWt = path.join(root, "wt-release");
          const featureWt = path.join(root, "wt-feature");
          yield* fs.makeDirectory(bare, { recursive: true });
          yield* runGit(bare, ["init", "--bare", "--initial-branch=trunk"]);
          yield* runGit(bare, ["worktree", "add", "--orphan", "-b", "trunk", trunkWt]);
          yield* fs.makeDirectory(path.join(trunkWt, "scripts"), { recursive: true });
          yield* fs.writeFileString(
            path.join(trunkWt, "scripts", "ship.json"),
            JSON.stringify({ branch: "release" }),
          );
          yield* runGit(trunkWt, ["add", "."]);
          yield* runGit(trunkWt, ["commit", "-m", "Configure release branch on trunk"]);
          yield* runGit(bare, ["worktree", "add", "-b", "release", releaseWt, "trunk"]);
          yield* fs.writeFileString(path.join(releaseWt, "r0.txt"), "0\n");
          yield* runGit(releaseWt, ["add", "."]);
          yield* runGit(releaseWt, ["commit", "-m", "release: v2.0.0"]);
          yield* runGit(releaseWt, ["tag", "v2.0.0"]);
          yield* fs.writeFileString(path.join(releaseWt, "r1.txt"), "1\n");
          yield* runGit(releaseWt, ["add", "."]);
          yield* runGit(releaseWt, ["commit", "-m", "Bare release merge"]);
          yield* runGit(bare, ["worktree", "add", "-b", "feat/work", featureWt, "trunk"]);

          const status = yield* driver.projectReleaseStatus({ cwd: featureWt });
          expect(status.branch).toBe("release");
          expect(status.targetRef).toBe("release");
          expect(status.latestReleaseTag).toBe("v2.0.0");
          expect(status.unshippedCount).toBe(1);
          expect(status.commits.map((c) => c.subject)).toEqual(["Bare release merge"]);
        }),
      ),
  );

  it.effect("does not treat a separate-git-dir feature checkout as bare", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const driver = yield* GitVcsDriver.GitVcsDriver;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-separate-git-dir-" });
        const repo = path.join(root, "repo");
        const gitDir = path.join(root, "repo-meta");
        yield* fs.makeDirectory(repo, { recursive: true });
        yield* runGit(repo, ["init", "--initial-branch=feat/only", `--separate-git-dir=${gitDir}`]);
        yield* fs.writeFileString(path.join(repo, "wip.txt"), "wip\n");
        yield* runGit(repo, ["add", "."]);
        yield* runGit(repo, ["commit", "-m", "Feature work"]);

        const status = yield* driver.projectReleaseStatus({ cwd: repo });
        expect(status).toEqual(emptyProjectReleaseStatus(true));
      }),
    ),
  );

  it.effect(
    "counts from refs/remotes/origin/main even when a local branch is named origin/main",
    () =>
      withTempRepos(({ repo }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const driver = yield* GitVcsDriver.GitVcsDriver;

          yield* fs.writeFileString(path.join(repo, "a.txt"), "1\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "release: v0.1.0"]);
          yield* runGit(repo, ["tag", "v0.1.0"]);

          yield* fs.writeFileString(path.join(repo, "b.txt"), "2\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "First merge"]);
          yield* runGit(repo, ["branch", "origin/main"]);

          yield* fs.writeFileString(path.join(repo, "c.txt"), "3\n");
          yield* runGit(repo, ["add", "."]);
          yield* runGit(repo, ["commit", "-m", "Second merge"]);
          yield* runGit(repo, ["push", "-u", "origin", "main", "--tags"]);

          const status = yield* driver.projectReleaseStatus({ cwd: repo });
          expect(status.targetRef).toBe("origin/main");
          expect(status.unshippedCount).toBe(2);
          expect(status.commits.map((c) => c.subject)).toEqual(["Second merge", "First merge"]);
        }),
      ),
  );
});
