import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ServerSettings,
  type StorageFolderRule,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Settings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as StorageMap from "./StorageMap.ts";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const LONG_AGO_SECONDS = Date.parse("2020-01-01T00:00:00.000Z") / 1000;

const thread = (overrides: Partial<OrchestrationV2ThreadShell>): OrchestrationV2ThreadShell => ({
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Thread",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: {
    rootThreadId: ThreadId.make("thread-1"),
    parentThreadId: null,
    relationshipToParent: null,
  },
  forkedFrom: null,
  createdBy: "user",
  creationSource: "web",
  activeRunId: null,
  latestVisibleMessage: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  lastVisitedAt: null,
  deletedAt: null,
  branch: null,
  linkedPullRequest: null,
  status: "idle",
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
  latestRunId: null,
  latestRunRequestedAt: null,
  latestRunStartedAt: null,
  latestRunCompletedAt: null,
  latestUserMessageAt: null,
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  snoozedAt: null,
  pinnedAt: null,
  ...overrides,
});

const fixture = Effect.fn("test.storageMapFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "storage-map-" }));
  const home = path.join(root, "home");
  const baseDir = path.join(home, ".t3");
  yield* fs.makeDirectory(baseDir, { recursive: true });
  const write = Effect.fnUntraced(function* (file: string, bytes: number) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFile(file, new Uint8Array(bytes).fill(7));
  });
  const age = Effect.fnUntraced(function* (target: string) {
    const info = yield* fs.stat(target);
    const nested =
      info.type === "Directory" ? yield* fs.readDirectory(target, { recursive: true }) : [];
    for (const entry of nested)
      yield* fs.utimes(path.join(target, entry), LONG_AGO_SECONDS, LONG_AGO_SECONDS);
    yield* fs.utimes(target, LONG_AGO_SECONDS, LONG_AGO_SECONDS);
  });
  let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
  let threads: OrchestrationV2ThreadShell[] = [];
  let projectRoots: string[] = [];
  let processCwds: string[] | null = [];
  let lookupsFail = false;
  let space = { totalBytes: 100 * GiB, freeBytes: 50 * GiB, usedBytes: 50 * GiB };
  const probe: StorageMap.StorageVolumeProbe = {
    locate: (target) =>
      Effect.sync(() =>
        target === root || target.startsWith(`${root}${path.sep}`)
          ? { device: "1", mountPath: root }
          : null,
      ),
    space: () => Effect.sync(() => space),
    processCwds: Effect.sync(() => processCwds),
  };
  const context = yield* Layer.build(StorageMap.layerWithProbe(probe)).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(root, baseDir)),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(Settings.ServerSettingsService, {
      getSettings: Effect.sync(() => settings),
      subscribeChanges: Effect.succeed(Stream.empty),
    } as unknown as Settings.ServerSettingsService["Service"]),
    Effect.provideService(ProjectStore.ProjectStoreV2, {
      listShells: () =>
        Effect.suspend(() =>
          lookupsFail
            ? Effect.fail(
                new ProjectStore.ProjectStoreV2Error({ operation: "listShells", cause: null }),
              )
            : Effect.succeed(
                projectRoots.map((workspaceRoot, index) => ({
                  id: ProjectId.make(`project-${index + 1}`),
                  workspaceRoot,
                })),
              ),
        ),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, {
      getShellSnapshot: () =>
        Effect.suspend(() =>
          lookupsFail
            ? Effect.fail(
                new ProjectionStore.ProjectionStoreReadError({
                  threadId: ThreadId.make("thread-unreadable"),
                }),
              )
            : Effect.succeed({ threads, archivedThreads: [] }),
        ),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
  );
  const service = Context.get(context, StorageMap.StorageMap);
  return {
    fs,
    path,
    root,
    home,
    baseDir,
    service,
    write,
    age,
    exists: (target: string) =>
      fs.lstat(target).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      ),
    git: Effect.fnUntraced(function* (cwd: string, args: string[]) {
      const git = yield* GitVcsDriver.GitVcsDriver;
      return yield* git.execute({ operation: "storage-map-test", cwd, args });
    }),
    setRules: (folderRules: ReadonlyArray<StorageFolderRule>) => {
      settings = { ...settings, storageCleanup: { ...settings.storageCleanup, folderRules } };
      return settings;
    },
    setTrimWhenLow: (trimWhenLow: boolean) => {
      settings = { ...settings, storageCleanup: { ...settings.storageCleanup, trimWhenLow } };
      return settings;
    },
    setThreads: (next: OrchestrationV2ThreadShell[]) => {
      threads = next;
    },
    setProjectRoots: (next: string[]) => {
      projectRoots = next;
    },
    setProcessCwds: (next: string[] | null) => {
      processCwds = next;
    },
    setLookupsFail: (next: boolean) => {
      lookupsFail = next;
    },
    setSpace: (next: typeof space) => {
      space = next;
    },
    mapOf: (target: string | null) =>
      service
        .getMap({ path: target })
        .pipe(Effect.andThen(service.settle), Effect.andThen(service.getMap({ path: target }))),
  };
});

const rule = (overrides: Partial<StorageFolderRule>): StorageFolderRule => ({
  id: "rule-1",
  path: "/",
  action: "expire",
  days: 7,
  maxBytes: null,
  onlyWhenLow: false,
  ...overrides,
});

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    FileSystem.FileSystem | Path.Path | Scope.Scope | GitVcsDriver.GitVcsDriver
  >,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "storage-map-git-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

describe("storage map", () => {
  it.live("maps the home volume with tags, rules, unscanned and free space", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const worktree = path.join(f.baseDir, "worktrees", "repo", "feature");
        yield* f.write(path.join(worktree, "big.bin"), 2 * MiB);
        yield* f.write(path.join(f.baseDir, "userdata", "statev2.sqlite"), 2 * MiB);
        yield* f.write(path.join(f.home, "code", "app", "src.bin"), 2 * MiB);
        yield* f.write(path.join(f.home, "code", "app", "node_modules", "dep.bin"), 2 * MiB);
        yield* f.write(path.join(f.home, ".cache", "blob.bin"), 2 * MiB);
        yield* f.write(path.join(f.home, "Downloads", "movie.bin"), 2 * MiB);
        f.setProjectRoots([path.join(f.home, "code", "app")]);
        f.setThreads([thread({ worktreePath: worktree, title: "Fix the map", branch: "feature" })]);
        f.setRules([
          rule({ id: "keep-home", path: f.home, action: "keep", days: null }),
          rule({ id: "downloads", path: path.join(f.home, "Downloads") }),
        ]);

        const volumeMap = yield* f.mapOf(null);
        expect(volumeMap.rootPath).toBe(f.root);
        expect(volumeMap.scanPhase).toBe("idle");
        const unscanned = volumeMap.entries.find((entry) => entry.kind === "unscanned")!;
        const free = volumeMap.entries.find((entry) => entry.kind === "free")!;
        expect(free.bytes).toBe(50 * GiB);
        expect(unscanned.bytes).toBeGreaterThan(49 * GiB);
        expect(volumeMap.entries[0]!.bytes).toBe(100 * GiB);

        const homeMap = yield* f.mapOf(f.home);
        const at = (...segments: string[]) =>
          homeMap.entries.find((entry) => entry.path === path.join(f.home, ...segments));
        expect(at(".t3")!.tag?.kind).toBe("t3");
        expect(at(".cache")!.tag?.kind).toBe("cache");
        expect(at("code", "app")!.tag?.kind).toBe("project");
        expect(at("Downloads")).toMatchObject({
          ruleId: "downloads",
          inheritedRuleId: "keep-home",
        });
        expect(at("Downloads", "movie.bin")).toMatchObject({
          ruleId: null,
          inheritedRuleId: "downloads",
        });

        const codeMap = yield* f.mapOf(path.join(f.home, "code"));
        expect(codeMap.entries.find((entry) => entry.name === "node_modules")!.tag?.kind).toBe(
          "build-output",
        );

        const worktreesMap = yield* f.mapOf(path.join(f.baseDir, "worktrees"));
        expect(worktreesMap.entries.find((entry) => entry.path === worktree)!.tag).toEqual({
          kind: "worktree",
          threadId: "thread-1",
          title: "Fix the map",
          settled: false,
        });
      }),
    ),
  );

  it.live(
    "previews exactly what the sweep removes, only while space is low, and updates the map",
    () =>
      run(
        Effect.gen(function* () {
          const f = yield* fixture();
          const { path } = f;
          const downloads = path.join(f.home, "Downloads");
          yield* f.write(path.join(downloads, "old.iso"), 2 * MiB);
          yield* f.write(path.join(downloads, "new.iso"), 2 * MiB);
          yield* f.write(path.join(downloads, "keepme", "main.c"), 10);
          yield* f.write(path.join(downloads, "running", "job", "out.log"), 10);
          yield* f.write(path.join(downloads, "agent", "notes.md"), 10);
          for (const name of ["old.iso", "keepme", "running", "agent"])
            yield* f.age(path.join(downloads, name));
          f.setProcessCwds([path.join(downloads, "running", "job")]);
          f.setThreads([thread({ worktreePath: path.join(downloads, "agent") })]);
          yield* f.mapOf(downloads);

          const expire = rule({ id: "downloads", path: downloads, days: 14, onlyWhenLow: true });
          const keep = rule({ id: "keep", path: path.join(downloads, "keepme"), action: "keep" });
          const settings = f.setRules([expire, keep]);
          const notLow = yield* f.service.previewRule({ rule: expire });
          expect(notLow.wouldRunNow).toBe(false);
          const idle = yield* f.service.applyFolderRules({
            settings,
            now: yield* Clock.currentTimeMillis,
            deletedThreadWorktrees: [],
          });
          expect(idle).toEqual([]);
          expect(yield* f.exists(path.join(downloads, "old.iso"))).toBe(true);

          f.setSpace({ totalBytes: 100 * GiB, freeBytes: 2 * GiB, usedBytes: 98 * GiB });
          const preview = yield* f.service.previewRule({ rule: expire });
          expect(preview.wouldRunNow).toBe(true);
          expect(preview.blockedReason).toBeNull();
          expect(preview.samples.map((sample) => sample.path)).toEqual([
            path.join(downloads, "old.iso"),
          ]);
          expect(
            Object.fromEntries(
              preview.skipped.map((skip) => [path.basename(skip.path), skip.reason]),
            ),
          ).toEqual({
            keepme: "Kept by a folder rule",
            running: "A running program is using it",
            agent: "Worktree of an active thread",
          });

          const entries = yield* f.service.applyFolderRules({
            settings,
            now: yield* Clock.currentTimeMillis,
            deletedThreadWorktrees: [],
          });
          const removed = entries.filter((entry) => entry.outcome === "removed");
          expect(removed.map((entry) => entry.path)).toEqual(
            preview.samples.map((sample) => sample.path),
          );
          expect(removed.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0)).toBe(preview.bytes);
          expect(removed[0]).toMatchObject({
            kind: "folder",
            reason: "Older than 14 days and space is low",
          });
          expect(yield* f.exists(path.join(downloads, "old.iso"))).toBe(false);
          for (const name of ["new.iso", "keepme", "running", "agent"])
            expect(yield* f.exists(path.join(downloads, name))).toBe(true);

          const after = yield* f.service.getMap({ path: downloads });
          expect(after.entries.some((entry) => entry.name === "old.iso")).toBe(false);
        }),
      ),
  );

  it.live("trims idle build output that is git-ignored, tagged as a cache, or node_modules", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const code = path.join(f.home, "code");
        const app = path.join(code, "app");
        yield* f.write(path.join(app, "node_modules", "dep", "index.js"), 4096);
        yield* f.write(path.join(app, "dist", "bundle.js"), 4096);
        yield* f.write(path.join(app, "build", "keep.txt"), 4096);
        yield* f.write(path.join(app, "fresh", "node_modules", "x.js"), 4096);
        yield* f.write(path.join(code, "tool", "target", "CACHEDIR.TAG"), 43);
        yield* f.fs.writeFileString(path.join(app, ".gitignore"), "dist/\nnode_modules/\n");
        yield* f.git(app, ["init", "-q"]);
        for (const name of ["node_modules", "dist", "build"]) yield* f.age(path.join(app, name));
        yield* f.age(path.join(code, "tool"));
        f.setProjectRoots([app]);

        const preview = yield* f.service.previewRule({
          rule: rule({ id: "trim", path: code, action: "trim", days: null }),
        });
        expect(preview.samples.map((sample) => path.relative(code, sample.path)).sort()).toEqual([
          path.join("app", "dist"),
          path.join("app", "node_modules"),
          path.join("tool", "target"),
        ]);
      }),
    ),
  );

  it.live("frees idle build output in projects and worktrees on its own once space is low", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const app = path.join(f.home, "code", "app");
        const busy = path.join(f.home, "code", "busy");
        const settled = path.join(f.baseDir, "worktrees", "app", "settled");
        const active = path.join(f.baseDir, "worktrees", "app", "active");
        const vendored = path.join(f.home, "code", "vendored");
        const lib = path.join(app, "packages", "lib");
        const busyPackage = path.join(busy, "packages", "web");
        const scratch = path.join(f.home, "code", "scratch");
        const mono = path.join(f.home, "code", "mono");
        const submodule = path.join(mono, "sub");
        for (const folder of [
          app,
          busyPackage,
          settled,
          active,
          vendored,
          lib,
          scratch,
          submodule,
        ]) {
          yield* f.write(path.join(folder, "node_modules", "dep", "index.js"), 4096);
          yield* f.write(path.join(folder, "src", "main.ts"), 10);
          yield* f.age(path.join(folder, "node_modules"));
        }
        yield* f.git(vendored, ["init", "-q", "-b", "main"]);
        yield* f.git(vendored, ["add", "-f", "."]);
        yield* f.git(vendored, [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "-q",
          "-m",
          "a",
        ]);
        yield* f.age(path.join(vendored, "node_modules"));
        yield* f.git(scratch, ["init", "-q"]);
        yield* f.fs.writeFileString(path.join(submodule, ".gitignore"), "node_modules/\n");
        yield* f.git(submodule, ["init", "-q"]);
        f.setProjectRoots([app, busy, vendored, scratch, mono]);
        f.setProcessCwds([path.join(busy, "src"), mono]);
        f.setThreads([
          thread({
            id: ThreadId.make("thread-settled"),
            worktreePath: settled,
            settledAt: DateTime.makeUnsafe("2026-01-03T00:00:00.000Z"),
          }),
          thread({ id: ThreadId.make("thread-active"), worktreePath: active }),
        ]);
        const sweep = (settings: ServerSettings) =>
          Effect.gen(function* () {
            return yield* f.service.applyFolderRules({
              settings,
              now: yield* Clock.currentTimeMillis,
              deletedThreadWorktrees: [],
            });
          });
        const modules = (folder: string) => f.exists(path.join(folder, "node_modules"));

        expect(yield* sweep(f.setRules([]))).toEqual([]);
        expect(yield* modules(app)).toBe(true);

        f.setSpace({ totalBytes: 100 * GiB, freeBytes: 2 * GiB, usedBytes: 98 * GiB });
        expect(yield* sweep(f.setTrimWhenLow(false))).toEqual([]);
        expect(yield* modules(app)).toBe(true);

        const libRule = rule({
          id: "lib",
          path: lib,
          action: "trim",
          days: 3650,
          onlyWhenLow: true,
        });
        f.setRules([libRule]);
        const entries = (yield* sweep(f.setTrimWhenLow(true))).filter(
          (entry) => entry.path !== lib,
        );
        if ((yield* HostProcess.Platform) === "win32") {
          expect(entries).toEqual([]);
          return;
        }
        expect(entries.map((entry) => [entry.outcome, entry.path]).sort()).toEqual([
          ["removed", path.join(settled, "node_modules")],
          ["removed", path.join(app, "node_modules")],
        ]);
        expect(entries[0]!.reason).toBe("Build output idle for 7 days and space is low");
        expect(yield* modules(app)).toBe(false);
        expect(yield* modules(settled)).toBe(false);
        expect(yield* modules(busyPackage)).toBe(true);
        expect(yield* modules(active)).toBe(true);
        expect(yield* modules(vendored)).toBe(true);
        expect(yield* modules(lib)).toBe(true);
        expect(yield* modules(scratch)).toBe(true);
        expect(yield* modules(submodule)).toBe(true);
        expect(yield* f.exists(path.join(app, "src", "main.ts"))).toBe(true);
      }),
    ),
  );

  it.live("never deletes thread worktrees or git checkouts holding unsaved work", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const scratch = path.join(f.home, "scratch");
        const settled = path.join(scratch, "settled");
        const dirty = path.join(scratch, "dirty");
        const unpushed = path.join(scratch, "unpushed");
        const pushed = path.join(scratch, "pushed");
        const detached = path.join(scratch, "detached");
        const holder = path.join(scratch, "holder");
        const junk = path.join(scratch, "junk");
        const deep = path.join(scratch, "deep");
        const origin = path.join(f.root, "origin.git");
        yield* f.write(path.join(settled, "a.bin"), 4096);
        yield* f.write(path.join(junk, "a.bin"), 4096);
        yield* f.git(f.root, ["init", "-q", "--bare", origin]);
        for (const repo of [
          dirty,
          unpushed,
          pushed,
          detached,
          path.join(holder, "nested"),
          path.join(deep, "group", "repo"),
        ]) {
          yield* f.write(path.join(repo, "a.txt"), 16);
          yield* f.git(repo, ["init", "-q", "-b", "main"]);
          yield* f.git(repo, ["add", "."]);
          yield* f.git(repo, [
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "a",
          ]);
        }
        yield* f.git(pushed, ["remote", "add", "origin", origin]);
        yield* f.git(pushed, ["push", "-q", "origin", "main"]);
        yield* f.git(detached, ["remote", "add", "origin", origin]);
        yield* f.git(detached, ["push", "-q", "origin", "main:detached"]);
        yield* f.git(detached, ["fetch", "-q", "origin"]);
        yield* f.git(detached, ["checkout", "-q", "--detach"]);
        yield* f.git(detached, ["branch", "-q", "-D", "main"]);
        yield* f.write(path.join(detached, "d.txt"), 16);
        yield* f.git(detached, ["add", "."]);
        yield* f.git(detached, [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "commit",
          "-q",
          "-m",
          "d",
        ]);
        yield* f.write(path.join(dirty, "b.txt"), 16);
        yield* f.write(path.join(holder, "nested", "b.txt"), 16);
        yield* f.write(path.join(deep, "group", "repo", "c.txt"), 16);
        for (const name of [
          "settled",
          "dirty",
          "unpushed",
          "pushed",
          "detached",
          "holder",
          "junk",
          "deep",
        ])
          yield* f.age(path.join(scratch, name));
        f.setThreads([
          thread({
            worktreePath: settled,
            settledAt: DateTime.makeUnsafe("2026-01-03T00:00:00.000Z"),
          }),
        ]);

        const expire = rule({ id: "scratch", path: scratch, days: 7 });
        const preview = yield* f.service.previewRule({ rule: expire });
        expect(preview.samples.map((sample) => path.basename(sample.path)).sort()).toEqual([
          "junk",
          "pushed",
        ]);
        expect(
          Object.fromEntries(
            preview.skipped.map((skip) => [path.basename(skip.path), skip.reason]),
          ),
        ).toEqual({
          settled: "Thread worktree, removed by worktree cleanup",
          dirty: "Has uncommitted changes",
          unpushed: "Has commits that aren't pushed",
          detached: "Has commits that aren't pushed",
          holder: "Has uncommitted changes",
          deep: "Has uncommitted changes",
        });

        const cap = yield* f.service.previewRule({
          rule: rule({ id: "cap", path: scratch, action: "cap", days: null, maxBytes: 0 }),
        });
        expect(cap.samples.map((sample) => path.basename(sample.path)).sort()).toEqual([
          "junk",
          "pushed",
        ]);

        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });
        for (const name of ["settled", "dirty", "unpushed", "detached", "holder", "deep"])
          expect(yield* f.exists(path.join(scratch, name))).toBe(true);
        expect(yield* f.exists(junk)).toBe(false);
      }),
    ),
  );

  it.live("abandons a planned removal once the cleanup settings change", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const downloads = path.join(f.home, "Downloads");
        yield* f.write(path.join(downloads, "old.iso"), 4096);
        yield* f.age(path.join(downloads, "old.iso"));
        const expire = rule({ id: "downloads", path: downloads, days: 7 });
        const planned = f.setRules([expire]);
        f.setRules([
          expire,
          rule({ id: "keep", path: path.join(downloads, "old.iso"), action: "keep", days: null }),
        ]);

        const entries = yield* f.service.applyFolderRules({
          settings: planned,
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });

        expect(entries.filter((entry) => entry.outcome === "removed")).toEqual([]);
        expect(yield* f.exists(path.join(downloads, "old.iso"))).toBe(true);
      }),
    ),
  );

  it.live("refuses destructive rules when it cannot tell which folders programs use", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const downloads = path.join(f.home, "Downloads");
        yield* f.write(path.join(downloads, "old.iso"), 4096);
        yield* f.age(path.join(downloads, "old.iso"));
        f.setProcessCwds(null);
        const expire = rule({ id: "downloads", path: downloads, days: 7 });

        const preview = yield* f.service.previewRule({ rule: expire });
        expect(preview.blockedReason).toBe("Couldn't check which folders programs are using");
        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });
        expect(yield* f.exists(path.join(downloads, "old.iso"))).toBe(true);
      }),
    ),
  );

  it.live("refuses destructive rules when it cannot list threads and projects", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const downloads = path.join(f.home, "Downloads");
        yield* f.write(path.join(downloads, "old.iso"), 4096);
        yield* f.age(path.join(downloads, "old.iso"));
        f.setLookupsFail(true);
        const expire = rule({ id: "downloads", path: downloads, days: 7 });

        const preview = yield* f.service.previewRule({ rule: expire });
        expect(preview.blockedReason).toBe("Couldn't check which folders threads and projects use");
        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });
        expect(yield* f.exists(path.join(downloads, "old.iso"))).toBe(true);
      }),
    ),
  );

  it.live("keeps worktrees of deleted threads that worktree cleanup still owns", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const scratch = path.join(f.home, "scratch");
        const kept = path.join(scratch, "kept");
        const junk = path.join(scratch, "junk");
        yield* f.write(path.join(kept, ".env"), 64);
        yield* f.write(path.join(junk, "a.bin"), 64);
        yield* f.age(kept);
        yield* f.age(junk);
        const expire = rule({ id: "scratch", path: scratch, days: 7 });

        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [kept],
        });
        expect(yield* f.exists(path.join(kept, ".env"))).toBe(true);
        expect(yield* f.exists(junk)).toBe(false);
        const preview = yield* f.service.previewRule({ rule: expire });
        expect(preview.skipped).toEqual([
          { path: kept, reason: "Thread worktree, removed by worktree cleanup" },
        ]);

        yield* f.write(path.join(junk, "b.bin"), 64);
        yield* f.age(junk);
        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: null,
        });
        expect(yield* f.exists(junk)).toBe(true);
      }),
    ),
  );

  it.live("stops a rule once its folder is replaced by a link", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const { path } = f;
        const cache = path.join(f.home, "cache");
        const documents = path.join(f.home, "Documents");
        yield* f.write(path.join(documents, "thesis.pdf"), 4096);
        yield* f.age(path.join(documents, "thesis.pdf"));
        yield* f.fs.symlink(documents, cache);
        const expire = rule({ id: "cache", path: cache, days: 7 });

        const preview = yield* f.service.previewRule({ rule: expire });
        expect(preview.blockedReason).toBe("This folder is now a link to another folder");
        yield* f.service.applyFolderRules({
          settings: f.setRules([expire]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });
        expect(yield* f.exists(path.join(documents, "thesis.pdf"))).toBe(true);
        const map = yield* f.mapOf(documents);
        expect(map.entries.find((entry) => entry.path === map.rootPath)?.ruleId).toBeNull();
      }),
    ),
  );

  it.live("refuses a rule that would clean the home folder", () =>
    run(
      Effect.gen(function* () {
        const f = yield* fixture();
        const cap = rule({ path: f.home, action: "cap", days: null, maxBytes: 1 });
        const preview = yield* f.service.previewRule({ rule: cap });
        expect(preview.blockedReason).not.toBeNull();
        expect(preview.items).toBe(0);
        const entries = yield* f.service.applyFolderRules({
          settings: f.setRules([cap]),
          now: yield* Clock.currentTimeMillis,
          deletedThreadWorktrees: [],
        });
        expect(entries).toMatchObject([{ kind: "folder", outcome: "failed", path: f.home }]);
      }),
    ),
  );
});
