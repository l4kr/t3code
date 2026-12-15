import {
  STORAGE_RULE_PREVIEW_SAMPLE_LIMIT,
  StorageMapError,
  type ServerSettings,
  type StorageCleanupReportEntry,
  type StorageEntryTag,
  type StorageFolderRule,
  type StorageMap as StorageMapSnapshot,
  type StorageMapInput,
  type StorageOverview,
  type StorageRescanInput,
  type StorageRulePreview,
  type StorageRulePreviewInput,
  type StorageVolume,
  type StorageVolumeRole,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isNetworkPath, isWslSharePath } from "@t3tools/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { scratchFolderRoot } from "../project/ManagedProjectFolders.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Settings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { managedWorktreesDirectories } from "../worktreesDirectory.ts";
import {
  DEFAULT_TRIM_DAYS,
  folderRuleBlockedReason,
  isSpaceLow,
  makePathKeys,
  makeProtections,
  planFolderRule,
  type FolderRuleItem,
  type FolderRulePlan,
  type ProtectedReason,
} from "./folderRules.ts";
import { findScanNode, sliceStorageMap, subtractFromScan } from "./storageMapEntries.ts";
import {
  BUILD_OUTPUT_NAMES,
  STORAGE_SCAN_DEFAULTS,
  removeStorageTree,
  runStorageScan,
  statVolumeSpace,
  type StorageScanNode,
  type StorageScanRequest,
  type StorageScanResult,
} from "./storageScan.ts";

const MAP_WAIT = "1500 millis";
const PARTIAL_EVERY_MS = 1_000;
const OVERVIEW_TTL_MS = 5_000;
const TAG_CONTEXT_TTL_MS = 30_000;
const CACHED_SCAN_LIMIT = 24;
const RULE_SCAN_TIMEOUT = "10 minutes";
const RULE_ROOT_CHILDREN = 100_000;
const TRIM_DEPTH = 8;
const GIT_IGNORE_CHECK_LIMIT = 500;
const PREVIEW_SKIPPED_LIMIT = 100;
const ROLE_ORDER: ReadonlyArray<StorageVolumeRole> = ["home", "t3", "worktrees", "project"];

export interface StorageVolumeProbe {
  readonly locate: (
    target: string,
  ) => Effect.Effect<{ readonly device: string; readonly mountPath: string } | null>;
  readonly space: (mountPath: string) => Effect.Effect<{
    readonly totalBytes: number;
    readonly freeBytes: number;
    readonly usedBytes: number;
  } | null>;
  readonly processCwds: Effect.Effect<ReadonlyArray<string> | null>;
}

export class StorageMap extends Context.Service<
  StorageMap,
  {
    readonly overview: Effect.Effect<StorageOverview, StorageMapError>;
    readonly getMap: (input: StorageMapInput) => Effect.Effect<StorageMapSnapshot, StorageMapError>;
    readonly rescan: (input: StorageRescanInput) => Effect.Effect<void, StorageMapError>;
    readonly previewRule: (
      input: StorageRulePreviewInput,
    ) => Effect.Effect<StorageRulePreview, StorageMapError>;
    readonly applyFolderRules: (input: {
      readonly settings: ServerSettings;
      readonly now: number;
      readonly deletedThreadWorktrees: ReadonlyArray<string> | null;
    }) => Effect.Effect<ReadonlyArray<StorageCleanupReportEntry>>;
    readonly invalidate: (
      removed: ReadonlyArray<{
        readonly path: string;
        readonly bytes: number | null;
        readonly items: number | null;
      }>,
    ) => Effect.Effect<void>;
    readonly spaceLow: Effect.Effect<boolean>;
    readonly settle: Effect.Effect<void>;
  }
>()("t3/storage/StorageMap") {}

interface CachedScan {
  readonly root: string;
  readonly result: StorageScanResult;
  readonly scannedAt: number;
}

interface RunningScan {
  readonly root: string;
  readonly done: Deferred.Deferred<void>;
  partial: StorageScanNode | null;
  fiber: Fiber.Fiber<void> | null;
}

const failure = (reason: string) => new StorageMapError({ reason });

const emptyNode = (name: string): StorageScanNode => ({
  name,
  kind: "directory",
  bytes: 0,
  items: 0,
  modifiedAt: null,
  children: [],
  cacheDirTag: false,
  dotnetOutput: false,
  symlink: false,
  otherDevice: false,
  truncated: false,
});

const cacheDirectories = (
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
): ReadonlyArray<ReadonlyArray<string>> => [
  [".cache"],
  [".npm"],
  [".gradle", "caches"],
  [".nuget", "packages"],
  [".cargo", "registry"],
  [".cargo", "git"],
  [".m2", "repository"],
  [".pnpm-store"],
  [".bun", "install", "cache"],
  [".yarn", "berry", "cache"],
  [".local", "share", "pnpm", "store"],
  ["go", "pkg", "mod"],
  ...(platform === "darwin"
    ? [
        ["Library", "Caches"],
        ["Library", "Developer", "Xcode", "DerivedData"],
        ["Library", "pnpm", "store"],
      ]
    : []),
  ...(platform === "win32"
    ? [
        ["AppData", "Local", "Temp"],
        ["AppData", "Local", "npm-cache"],
        ["AppData", "Local", "pnpm", "store"],
        ["AppData", "Local", "pnpm-cache"],
        ["AppData", "Local", "Yarn", "Cache"],
      ]
    : []),
  ...[environment.XDG_CACHE_HOME, environment.LOCALAPPDATA && `${environment.LOCALAPPDATA}/Temp`]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map((value) => [value]),
];

const make = Effect.fn("StorageMap.make")(function* (probeOverride: StorageVolumeProbe | null) {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const userId = yield* HostProcess.UserId;
  const isWindows = platform === "win32";
  const keys = makePathKeys(path, isWindows);
  const scope = yield* Effect.scope;
  const scanPermits = yield* Semaphore.make(2);
  const rulePermits = yield* Semaphore.make(1);

  const commandLines = (command: string, args: ReadonlyArray<string>) =>
    processRunner
      .run({
        command,
        args,
        timeout: Duration.seconds(30),
        maxOutputBytes: 32 * 1024 * 1024,
      })
      .pipe(
        Effect.map((result) =>
          result.code === 0 && !result.timedOut
            ? result.stdout.split(/\r?\n/).filter((line) => line.length > 0)
            : null,
        ),
        Effect.orElseSucceed(() => null),
      );
  const processCwds = (): Effect.Effect<ReadonlyArray<string> | null> => {
    if (platform === "linux")
      return Effect.gen(function* () {
        const cwds: string[] = [];
        for (const name of yield* fs.readDirectory("/proc")) {
          if (!/^\d+$/.test(name)) continue;
          const cwd = yield* fs.readLink(`/proc/${name}/cwd`).pipe(Effect.option);
          if (Option.isSome(cwd)) {
            if (cwd.value.startsWith("/")) cwds.push(cwd.value);
            continue;
          }
          const owner = yield* fs.stat(`/proc/${name}`).pipe(
            Effect.map((info) => ({ gone: false, uid: Option.getOrNull(info.uid) })),
            Effect.catch((error) =>
              Effect.succeed({ gone: error.reason._tag === "NotFound", uid: null }),
            ),
          );
          if (owner.gone) continue;
          const uid = owner.uid;
          if (userId === undefined || uid === null || uid === userId) return null;
        }
        return cwds as ReadonlyArray<string> | null;
      }).pipe(Effect.orElseSucceed(() => null));
    if (platform === "darwin")
      return commandLines("lsof", ["-nP", "-a", "-d", "cwd", "-Fn"]).pipe(
        Effect.map((lines) =>
          lines === null
            ? null
            : lines.filter((line) => line.startsWith("n/")).map((line) => line.slice(1)),
        ),
      );
    if (platform === "win32")
      return commandLines("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Property ExecutablePath -ErrorAction Stop | ForEach-Object { if ($_.ExecutablePath) { Write-Output (Split-Path -Parent $_.ExecutablePath) } }",
      ]).pipe(Effect.map((lines) => (lines === null ? null : lines.map((line) => line.trim()))));
    return Effect.succeed(null);
  };

  const located = new Map<string, { readonly device: string; readonly mountPath: string }>();
  const defaultProbe: StorageVolumeProbe = {
    locate: Effect.fnUntraced(
      function* (target: string) {
        const cached = located.get(keys.key(target));
        if (cached !== undefined) return cached;
        const device = String((yield* fs.stat(target)).dev);
        let mountPath = path.resolve(target);
        if (isWindows) mountPath = path.parse(mountPath).root;
        else
          while (true) {
            const parent = path.dirname(mountPath);
            if (parent === mountPath) break;
            const parentDevice = yield* fs.stat(parent).pipe(
              Effect.map((info) => String(info.dev)),
              Effect.orElseSucceed(() => ""),
            );
            if (parentDevice !== device) break;
            mountPath = parent;
          }
        const result = { device, mountPath };
        located.set(keys.key(target), result);
        return result;
      },
      Effect.orElseSucceed(() => null),
    ),
    space: (mountPath) => statVolumeSpace(mountPath).pipe(Effect.orElseSucceed(() => null)),
    processCwds: processCwds(),
  };
  const probe = probeOverride ?? defaultProbe;

  const canonical = Effect.fnUntraced(function* (target: string) {
    const resolved = path.resolve(target);
    if (isWslSharePath(target) || isNetworkPath(target)) return resolved;
    return yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved));
  });
  const readSettings = settingsService.getSettings.pipe(
    Effect.mapError(() => failure("Could not read the storage settings")),
  );
  const readProjectRoots = Effect.suspend(() => projectStore.listShells()).pipe(
    Effect.map((projects) => projects.map((project) => project.workspaceRoot)),
  );
  const readThreads = Effect.suspend(() => projections.getShellSnapshot()).pipe(
    NodeSqliteClient.readOnly,
    Effect.map((snapshot) => [...snapshot.threads, ...snapshot.archivedThreads]),
  );
  const listProjectRoots = readProjectRoots.pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  );
  const listThreads = readThreads.pipe(Effect.orElseSucceed(() => []));

  let overviewCache: {
    readonly at: number;
    readonly volumes: ReadonlyArray<StorageVolume>;
  } | null = null;
  const volumes = Effect.fn("StorageMap.volumes")(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (overviewCache !== null && now - overviewCache.at < OVERVIEW_TTL_MS)
      return overviewCache.volumes;
    const candidates: Array<readonly [string, StorageVolumeRole]> = [
      [homeDirectory, "home"],
      [config.baseDir, "t3"],
      [config.worktreesDir, "worktrees"],
      ...(yield* listProjectRoots).map((root) => [root, "project"] as const),
    ];
    const byDevice = new Map<string, { mountPath: string; roles: Set<StorageVolumeRole> }>();
    for (const [target, role] of candidates) {
      if (isNetworkPath(target) || isWslSharePath(target)) continue;
      const volume = yield* probe.locate(target);
      if (volume === null) continue;
      const group = byDevice.get(volume.device) ?? {
        mountPath: volume.mountPath,
        roles: new Set(),
      };
      group.roles.add(role);
      byDevice.set(volume.device, group);
    }
    const result: StorageVolume[] = [];
    for (const group of byDevice.values()) {
      const space = yield* probe.space(group.mountPath);
      if (space === null) continue;
      result.push({
        mountPath: group.mountPath,
        totalBytes: Math.round(space.totalBytes),
        freeBytes: Math.round(space.freeBytes),
        roles: ROLE_ORDER.filter((role) => group.roles.has(role)),
      });
    }
    overviewCache = { at: now, volumes: result };
    return result;
  });

  const homeVolume = Effect.fn("StorageMap.homeVolume")(function* () {
    const home = yield* canonical(homeDirectory);
    const volume = yield* probe.locate(home);
    if (volume === null)
      return yield* failure("Could not find the disk that holds the home folder");
    return volume;
  });

  const scans = new Map<string, CachedScan>();
  const running = new Map<string, RunningScan>();
  const remember = (scan: CachedScan) => {
    scans.delete(keys.key(scan.root));
    scans.set(keys.key(scan.root), scan);
    while (scans.size > CACHED_SCAN_LIMIT) scans.delete(scans.keys().next().value!);
  };
  const lookup = (target: string) => {
    let best: { readonly scan: CachedScan; readonly node: StorageScanNode } | null = null;
    for (const scan of scans.values()) {
      if (!keys.same(scan.root, target) && !keys.inside(scan.root, target)) continue;
      const node = findScanNode(scan.result.root, scan.root, target, path, isWindows);
      if (node !== null && (best === null || scan.root.length > best.scan.root.length))
        best = { scan, node };
    }
    return best;
  };
  const lookupPartial = (target: string) => {
    let best: { readonly scan: RunningScan; readonly node: StorageScanNode } | null = null;
    for (const scan of running.values()) {
      if (scan.partial === null) continue;
      if (!keys.same(scan.root, target) && !keys.inside(scan.root, target)) continue;
      const node = findScanNode(scan.partial, scan.root, target, path, isWindows);
      if (node === null || node.children === null) continue;
      if (best === null || node.bytes > best.node.bytes) best = { scan, node };
    }
    return best;
  };
  const detailMissing = (
    found: { readonly scan: CachedScan; readonly node: StorageScanNode },
    target: string,
  ) =>
    !keys.same(found.scan.root, target) &&
    found.node.kind === "directory" &&
    (found.node.children === null ||
      (found.node.items > 0 && !found.node.children.some((child) => child.kind !== "rest")));

  const startScan = Effect.fn("StorageMap.startScan")(function* (
    root: string,
    request: StorageScanRequest,
  ) {
    const key = keys.key(root);
    const existing = running.get(key);
    if (existing !== undefined) return existing.done;
    const entry: RunningScan = {
      root,
      done: yield* Deferred.make<void>(),
      partial: null,
      fiber: null,
    };
    running.set(key, entry);
    entry.fiber = yield* runStorageScan(request, {
      onPartial: (partial) => {
        entry.partial = partial;
      },
    }).pipe(
      scanPermits.withPermits(1),
      Effect.zipWith(Clock.currentTimeMillis, (result, scannedAt) =>
        remember({ root, result, scannedAt }),
      ),
      Effect.catch((error) => Effect.logWarning("storage map scan failed", { error })),
      Effect.ensuring(
        Effect.suspend(() => {
          if (running.get(key) === entry) running.delete(key);
          return Deferred.succeed(entry.done, undefined);
        }),
      ),
      Effect.asVoid,
      Effect.forkIn(scope),
    );
    return entry.done;
  });

  let tagCache: {
    readonly at: number;
    readonly describe: (target: string, node: StorageScanNode) => StorageEntryTag | null;
  } | null = null;
  const tagger = Effect.fn("StorageMap.tagger")(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (tagCache !== null && now - tagCache.at < TAG_CONTEXT_TTL_MS) return tagCache.describe;
    const scratchRoot = keys.key(yield* canonical(scratchFolderRoot(config.baseDir, path)));
    const worktrees = new Map<string, StorageEntryTag>();
    for (const thread of yield* listThreads) {
      if (thread.worktreePath === null) continue;
      const key = keys.key(yield* canonical(thread.worktreePath));
      const existing = worktrees.get(key);
      if (existing !== undefined && thread.lineage.parentThreadId !== null) continue;
      worktrees.set(key, {
        kind: keys.key(path.dirname(key)) === scratchRoot ? "scratch" : "worktree",
        threadId: thread.id,
        title: thread.title,
        settled: thread.settledAt !== null,
      });
    }
    const keySet = Effect.fnUntraced(function* (targets: ReadonlyArray<string>) {
      const result = new Set<string>();
      for (const target of targets) result.add(keys.key(yield* canonical(target)));
      return result;
    });
    const projects = yield* keySet(yield* listProjectRoots);
    const t3 = yield* keySet([config.baseDir, config.stateDir, config.logsDir]);
    const caches = yield* keySet(
      cacheDirectories(platform, environment).map((segments) =>
        path.isAbsolute(segments[0]!)
          ? path.join(...segments)
          : path.join(homeDirectory, ...segments),
      ),
    );
    const tag = (kind: StorageEntryTag["kind"]): StorageEntryTag => ({
      kind,
      threadId: null,
      title: null,
      settled: null,
    });
    const describe = (target: string, node: StorageScanNode): StorageEntryTag | null => {
      const key = keys.key(target);
      const worktree = worktrees.get(key);
      if (worktree !== undefined) return worktree;
      if (node.kind === "directory" && keys.key(path.dirname(key)) === scratchRoot)
        return tag("scratch");
      if (projects.has(key)) return tag("project");
      if (t3.has(key)) return tag("t3");
      if (caches.has(key)) return tag("cache");
      if (
        node.kind === "directory" &&
        (node.cacheDirTag || node.dotnetOutput || BUILD_OUTPUT_NAMES.includes(node.name))
      )
        return tag("build-output");
      return null;
    };
    tagCache = { at: now, describe };
    return describe;
  });

  const ruleLocator = Effect.fn("StorageMap.ruleLocator")(function* (
    rules: ReadonlyArray<StorageFolderRule>,
  ) {
    const located = (yield* Effect.forEach(rules, (rule) =>
      canonical(rule.path).pipe(Effect.map((real) => ({ rule, real }))),
    )).flatMap(({ rule, real }) =>
      rule.action !== "keep" && keys.key(real) !== keys.key(path.resolve(rule.path))
        ? []
        : [{ id: rule.id, real }],
    );
    return (target: string) => {
      let ruleId: string | null = null;
      let inherited: { readonly id: string; readonly depth: number } | null = null;
      for (const rule of located) {
        if (keys.same(rule.real, target)) ruleId = rule.id;
        else if (keys.inside(rule.real, target)) {
          const depth = keys.key(rule.real).length;
          if (inherited === null || depth > inherited.depth) inherited = { id: rule.id, depth };
        }
      }
      return { ruleId, inheritedRuleId: inherited?.id ?? null };
    };
  });

  const resolveFolder = Effect.fn("StorageMap.resolveFolder")(function* (requested: string) {
    if (isNetworkPath(requested) || isWslSharePath(requested))
      return yield* failure("Network folders can't be mapped");
    const target = yield* fs
      .realPath(path.resolve(requested))
      .pipe(Effect.mapError(() => failure("The folder doesn't exist")));
    const info = yield* fs
      .stat(target)
      .pipe(Effect.mapError(() => failure("The folder doesn't exist")));
    if (info.type !== "Directory") return yield* failure("Only folders can be mapped");
    const volume = yield* probe.locate(target);
    if (volume === null) return yield* failure("Could not find the disk that holds this folder");
    return { target, volume, volumeRoot: keys.same(volume.mountPath, target) };
  });

  const scanRequest = (root: string, volumeRoot: boolean): StorageScanRequest => ({
    ...STORAGE_SCAN_DEFAULTS,
    root,
    rootChildren: volumeRoot ? 0 : 256,
    partialEveryMs: PARTIAL_EVERY_MS,
  });

  const getMap = Effect.fn("StorageMap.getMap")(function* (input: StorageMapInput) {
    const requested = input.path ?? (yield* homeVolume()).mountPath;
    const { target, volume, volumeRoot } = yield* resolveFolder(requested);
    let found = lookup(target);
    if (found === null || detailMissing(found, target)) {
      const done =
        lookupPartial(target)?.scan.done ??
        (yield* startScan(target, scanRequest(target, volumeRoot)));
      yield* Deferred.await(done).pipe(Effect.timeoutOption(MAP_WAIT));
      found = lookup(target);
    }
    const settings = yield* readSettings;
    const describeTag = yield* tagger();
    const locateRule = yield* ruleLocator(settings.storageCleanup.folderRules);
    const space = volumeRoot ? yield* probe.space(volume.mountPath) : null;
    const partial = found === null || detailMissing(found, target) ? lookupPartial(target) : null;
    const node = partial?.node ?? found?.node ?? emptyNode(path.basename(target) || target);
    const entries = sliceStorageMap({
      root: node,
      rootPath: target,
      parentPath: keys.isRoot(target) ? null : path.dirname(target),
      path,
      volume: space === null ? null : { usedBytes: space.usedBytes, freeBytes: space.freeBytes },
      describe: (entryPath, entryNode) => ({
        tag: describeTag(entryPath, entryNode),
        ...locateRule(entryPath),
      }),
    });
    const known = (yield* volumes()).find((candidate) =>
      keys.same(candidate.mountPath, volume.mountPath),
    );
    const ownSpace = space ?? (yield* probe.space(volume.mountPath));
    const scanning = [...running.values()].some(
      (scan) =>
        keys.same(scan.root, target) ||
        keys.inside(scan.root, target) ||
        keys.inside(target, scan.root),
    );
    return {
      volume:
        known ??
        (ownSpace === null
          ? null
          : {
              mountPath: volume.mountPath,
              totalBytes: Math.round(ownSpace.totalBytes),
              freeBytes: Math.round(ownSpace.freeBytes),
              roles: [],
            }),
      rootPath: target,
      entries,
      scanPhase: scanning ? "scanning" : "idle",
      scannedAt: partial === null ? (found?.scan.scannedAt ?? null) : null,
    } satisfies StorageMapSnapshot;
  });

  const overview = Effect.gen(function* () {
    const settings = yield* readSettings;
    const home = yield* homeVolume().pipe(Effect.option);
    const homeScan = Option.isSome(home) ? scans.get(keys.key(home.value.mountPath)) : undefined;
    return {
      volumes: yield* volumes(),
      lowSpacePercent: settings.storageCleanup.lowSpacePercent,
      scanPhase: running.size > 0 ? "scanning" : "idle",
      scannedAt: homeScan?.scannedAt ?? null,
    } satisfies StorageOverview;
  }).pipe(Effect.withSpan("StorageMap.overview"));

  const rescan = Effect.fn("StorageMap.rescan")(function* (input: StorageRescanInput) {
    const requested = input.path ?? (yield* homeVolume()).mountPath;
    const { target, volumeRoot } = yield* resolveFolder(requested);
    const covered = (root: string) => keys.same(target, root) || keys.inside(target, root);
    for (const scan of running.values())
      if (covered(scan.root) && scan.fiber !== null) yield* Fiber.interrupt(scan.fiber);
    for (const [key, scan] of scans) if (covered(scan.root)) scans.delete(key);
    located.clear();
    overviewCache = null;
    tagCache = null;
    yield* startScan(target, scanRequest(target, volumeRoot));
  });

  const forget = (
    removed: ReadonlyArray<{
      readonly path: string;
      readonly bytes: number | null;
      readonly items: number | null;
    }>,
  ) => {
    for (const item of removed)
      for (const [key, scan] of scans) {
        if (keys.same(item.path, scan.root) || keys.inside(item.path, scan.root)) scans.delete(key);
        else if (keys.inside(scan.root, item.path))
          subtractFromScan(
            scan.result.root,
            scan.root,
            item.path,
            path,
            item.bytes,
            item.items,
            isWindows,
          );
      }
    overviewCache = null;
  };

  let deletedThreadWorktrees: ReadonlyArray<string> | null = [];
  const ruleContext = Effect.fn("StorageMap.ruleContext")(function* (
    settings: ServerSettings,
    excludeRuleId: string | null,
  ) {
    const knownProjectRoots = yield* Effect.option(readProjectRoots);
    const knownThreads = yield* Effect.option(readThreads);
    const projectRoots = yield* Effect.forEach(
      Option.getOrElse(knownProjectRoots, (): ReadonlyArray<string> => []),
      canonical,
    );
    const activeWorktrees: string[] = [];
    const threadWorktrees: string[] = [];
    for (const thread of Option.getOrElse(knownThreads, () => [])) {
      if (thread.worktreePath === null) continue;
      const paths = [path.resolve(thread.worktreePath), yield* canonical(thread.worktreePath)];
      threadWorktrees.push(...paths);
      if (thread.settledAt === null && thread.deletedAt === null) activeWorktrees.push(...paths);
    }
    for (const worktree of deletedThreadWorktrees ?? [])
      threadWorktrees.push(path.resolve(worktree), yield* canonical(worktree));
    const keepRules = yield* Effect.forEach(
      settings.storageCleanup.folderRules.filter(
        (rule) => rule.action === "keep" && rule.id !== excludeRuleId,
      ),
      (rule) => canonical(rule.path),
    );
    const home = yield* canonical(homeDirectory);
    const t3Base = yield* canonical(config.baseDir);
    const t3State = yield* canonical(config.stateDir);
    return {
      home,
      t3Base,
      t3State,
      projectRoots,
      activeWorktrees,
      threadWorktrees,
      keepRules,
      settings,
      ownersKnown:
        Option.isSome(knownProjectRoots) &&
        Option.isSome(knownThreads) &&
        deletedThreadWorktrees !== null,
    };
  });

  const enclosingCheckout = Effect.fn("StorageMap.enclosingCheckout")(function* (folder: string) {
    let current = folder;
    while (true) {
      if (yield* fs.exists(path.join(current, ".git")).pipe(Effect.orElseSucceed(() => false)))
        return current;
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  });

  const gitIgnoredBatch = Effect.fn("StorageMap.gitIgnoredBatch")(function* (
    targets: ReadonlyArray<string>,
  ): Effect.fn.Return<ReadonlySet<string>> {
    const byRepo = new Map<string, Array<string>>();
    const repoByDir = new Map<string, string | null>();
    for (const target of targets) {
      const dir = path.dirname(target);
      let repo = repoByDir.get(dir);
      if (repo === undefined) {
        repo = yield* enclosingCheckout(dir);
        repoByDir.set(dir, repo);
      }
      if (repo === null) continue;
      const group = byRepo.get(repo);
      if (group) group.push(target);
      else byRepo.set(repo, [target]);
    }

    const ignored = new Set<string>();
    for (const [repo, group] of byRepo) {
      const targetByRel = new Map(
        group.map((target) => {
          const rel = path.relative(repo, target);
          return [isWindows ? rel.replaceAll("\\", "/") : rel, target] as const;
        }),
      );
      const result = yield* git
        .execute({
          operation: "StorageMap.checkIgnore",
          cwd: repo,
          args: ["check-ignore", "--stdin", "-z"],
          stdin: `${[...targetByRel.keys()].join("\0")}\0`,
          allowNonZeroExit: true,
          timeoutMs: 10_000,
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (result === null || result.exitCode !== 0) continue;
      for (const entry of result.stdout.split("\0")) {
        const target = targetByRel.get(entry);
        if (target !== undefined) ignored.add(target);
      }
    }
    return ignored;
  });

  const gitText = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({
        operation: "StorageMap.unsavedWork",
        cwd,
        args: [...args],
        timeoutMs: 10_000,
      })
      .pipe(Effect.map((result) => result.stdout.trim()));

  const repoUnsavedWork = Effect.fn("StorageMap.repoUnsavedWork")(
    function* (repo: string) {
      if ((yield* gitText(repo, ["status", "--porcelain"])) !== "")
        return "Has uncommitted changes";
      if ((yield* gitText(repo, ["stash", "list"])) !== "") return "Has stashed changes";
      const unpushed = yield* gitText(repo, [
        "rev-list",
        "--count",
        "HEAD",
        "--branches",
        "--not",
        "--remotes",
      ]);
      if (unpushed !== "" && unpushed !== "0") return "Has commits that aren't pushed";
      return null;
    },
    Effect.orElseSucceed(() => "Its git status couldn't be checked"),
  );

  const contentsReason = Effect.fn("StorageMap.contentsReason")(function* (
    target: string,
    scanned: StorageScanResult,
    repoReasons: Map<string, string | null>,
  ) {
    if (scanned.unchecked) return "Too many items to check";
    const within = (list: ReadonlyArray<string>) =>
      list.filter((entry) => keys.same(entry, target) || keys.inside(target, entry));
    if (within(scanned.mounts).length > 0) return "Holds another disk";
    if (within(scanned.unreadable).length > 0) return "Parts of it can't be read";
    for (const repo of within(scanned.repos)) {
      const key = keys.key(repo);
      if (!repoReasons.has(key)) repoReasons.set(key, yield* repoUnsavedWork(repo));
      const reason = repoReasons.get(key) ?? null;
      if (reason !== null) return reason;
    }
    return null;
  });

  const insideCheckout = (folder: string) =>
    enclosingCheckout(folder).pipe(Effect.map((repo) => repo !== null));

  const trimOwnerReason = Effect.fn("StorageMap.trimOwnerReason")(function* (
    target: string,
    processes: ReadonlyArray<string>,
    projectRoots: ReadonlyArray<string>,
  ) {
    const parent = path.dirname(target);
    const repo = yield* enclosingCheckout(parent);
    const project = projectRoots
      .filter((root) => keys.same(root, parent) || keys.inside(root, parent))
      .sort((left, right) => right.length - left.length)[0];
    const owners = repo === null && project === undefined ? [parent] : [repo, project];
    const inUse = owners.some(
      (owner) =>
        owner != null && processes.some((cwd) => keys.same(owner, cwd) || keys.inside(owner, cwd)),
    );
    if (inUse) return "A running program is using its project";
    if (repo === null) return null;
    const kept = yield* gitText(repo, [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      path.relative(repo, target),
    ]).pipe(Effect.orElseSucceed(() => null));
    if (kept === null) return "Its git status couldn't be checked";
    return kept === "" ? null : "Holds files git doesn't ignore";
  });

  const evaluateRule = Effect.fn("StorageMap.evaluateRule")(function* (
    rule: StorageFolderRule,
    settings: ServerSettings,
    excludeRuleId: string | null,
    now: number,
    governed: ReadonlyArray<string> = [],
  ) {
    const context = yield* ruleContext(settings, excludeRuleId);
    const blocked = (reason: string) => ({ blockedReason: reason, plan: null, folder: rule.path });
    if (isNetworkPath(rule.path) || isWslSharePath(rule.path))
      return blocked("Rules can't clean network folders");
    const folder = yield* fs.realPath(path.resolve(rule.path)).pipe(Effect.option);
    const info = Option.isSome(folder)
      ? yield* fs.stat(folder.value).pipe(Effect.option)
      : Option.none();
    const real = Option.getOrElse(folder, () => path.resolve(rule.path));
    if (rule.action !== "keep" && keys.key(real) !== keys.key(path.resolve(rule.path)))
      return blocked("This folder is now a link to another folder");
    const blockedReason = folderRuleBlockedReason(
      { ...rule, path: real },
      {
        exists: Option.isSome(info),
        directory: Option.isSome(info) && info.value.type === "Directory",
        home: context.home,
        t3Base: context.t3Base,
        projectRoots: context.projectRoots,
      },
      keys,
    );
    if (blockedReason !== null) return blocked(blockedReason);
    if (rule.action === "keep")
      return {
        blockedReason: null,
        plan: { removals: [], skipped: [], wouldRun: true },
        folder: real,
      };
    if (!context.ownersKnown)
      return blocked("Couldn't check which folders threads and projects use");
    if (rule.action !== "trim" && (yield* insideCheckout(real)))
      return blocked("This folder is inside a git checkout");
    const volume = yield* probe.locate(real);
    const space = volume === null ? null : yield* probe.space(volume.mountPath);
    const spaceLow =
      space !== null && isSpaceLow(space, context.settings.storageCleanup.lowSpacePercent);
    const trim = rule.action === "trim";
    const scanned = yield* runStorageScan({
      ...STORAGE_SCAN_DEFAULTS,
      root: real,
      rootChildren: trim ? 0 : RULE_ROOT_CHILDREN,
      retainDepth: trim ? 0 : 1,
      markerDepth: trim ? TRIM_DEPTH : 0,
    }).pipe(
      Effect.timeoutOption(RULE_SCAN_TIMEOUT),
      rulePermits.withPermits(1),
      Effect.map(Option.getOrNull),
      Effect.orElseSucceed(() => null),
    );
    if (scanned === null) return blocked("The folder could not be measured");
    const owners = yield* ruleContext(settings, excludeRuleId);
    if (!owners.ownersKnown)
      return blocked("Couldn't check which folders threads and projects use");
    const processes = yield* probe.processCwds;
    if (processes === null) return blocked("Couldn't check which folders programs are using");
    const protections = makeProtections(keys, {
      home: owners.home,
      t3Base: owners.t3Base,
      t3State: owners.t3State,
      projectRoots: owners.projectRoots,
      activeWorktrees: owners.activeWorktrees,
      threadWorktrees: owners.threadWorktrees,
      keepRules: owners.keepRules,
      processCwds: processes,
    });
    let items: FolderRuleItem[];
    if (trim) {
      const cutoff = now - (rule.days ?? DEFAULT_TRIM_DAYS) * 86_400_000;
      const toCheck: Array<string> = [];
      for (const marker of scanned.markers) {
        const idle = marker.modifiedAt !== null && marker.modifiedAt < cutoff;
        const alreadyQualified = marker.cacheDirTag || marker.name === "node_modules";
        if (!alreadyQualified && idle && toCheck.length < GIT_IGNORE_CHECK_LIMIT) {
          toCheck.push(marker.path);
        }
      }
      const ignored = yield* gitIgnoredBatch(toCheck);
      items = scanned.markers.map((marker) => ({
        path: marker.path,
        bytes: marker.bytes,
        items: marker.items,
        modifiedAt: marker.modifiedAt,
        symlink: false,
        otherDevice: false,
        qualified: marker.cacheDirTag || marker.name === "node_modules" || ignored.has(marker.path),
      }));
    } else {
      items = (scanned.root.children ?? [])
        .filter((child) => child.kind !== "rest")
        .map((child) => ({
          path: path.join(real, child.name),
          bytes: child.bytes,
          items: child.items,
          modifiedAt: child.modifiedAt,
          symlink: child.symlink,
          otherDevice: child.otherDevice,
          qualified: false,
        }));
    }
    const checked = new Map<string, string | null>();
    const repoReasons = new Map<string, string | null>();
    const ownRule = (item: FolderRuleItem) =>
      governed.some(
        (folder) =>
          keys.same(folder, item.path) ||
          keys.inside(folder, item.path) ||
          keys.inside(item.path, folder),
      )
        ? "Has its own rule"
        : null;
    const protectedReason: ProtectedReason = (item) =>
      protections(item) ?? ownRule(item) ?? checked.get(item.path) ?? null;
    let plan: FolderRulePlan;
    while (true) {
      plan = planFolderRule({
        rule: { ...rule, path: real },
        folderBytes: scanned.root.bytes,
        items,
        now,
        protectedReason,
        spaceLow,
      });
      const unchecked = plan.removals.filter((removal) => !checked.has(removal.path));
      if (unchecked.length === 0) break;
      for (const removal of unchecked)
        checked.set(
          removal.path,
          (yield* contentsReason(removal.path, scanned, repoReasons)) ??
            (trim ? yield* trimOwnerReason(removal.path, processes, owners.projectRoots) : null),
        );
    }
    return { blockedReason: null, plan, folder: real, scanned };
  });

  const previewRule = Effect.fn("StorageMap.previewRule")(function* (
    input: StorageRulePreviewInput,
  ) {
    const settings = yield* readSettings;
    const now = yield* Clock.currentTimeMillis;
    const evaluation = yield* evaluateRule(input.rule, settings, input.rule.id, now);
    const removals = evaluation.plan?.removals ?? [];
    return {
      bytes: Math.round(removals.reduce((sum, removal) => sum + removal.bytes, 0)),
      items: removals.reduce((sum, removal) => sum + removal.items, 0),
      samples: [...removals]
        .sort((left, right) => right.bytes - left.bytes)
        .slice(0, STORAGE_RULE_PREVIEW_SAMPLE_LIMIT)
        .map((removal) => ({
          path: removal.path,
          bytes: Math.round(removal.bytes),
          modifiedAt: removal.modifiedAt === null ? null : Math.floor(removal.modifiedAt),
        })),
      skipped: (evaluation.plan?.skipped ?? []).slice(0, PREVIEW_SKIPPED_LIMIT),
      blockedReason: evaluation.blockedReason,
      wouldRunNow: evaluation.plan?.wouldRun ?? false,
    } satisfies StorageRulePreview;
  });

  const folderEntry = (
    outcome: StorageCleanupReportEntry["outcome"],
    reason: string,
    entryPath: string,
    bytes: number | null = null,
    files: number | null = null,
  ): StorageCleanupReportEntry => ({
    kind: "folder",
    outcome,
    reason,
    path: entryPath,
    projectPath: null,
    threadId: null,
    threadTitle: null,
    bytes,
    files,
  });

  const idleReason = (rule: StorageFolderRule, skipped: number) => {
    const base =
      rule.action === "expire"
        ? `Nothing older than ${rule.days === 1 ? "1 day" : `${rule.days} days`}`
        : rule.action === "cap"
          ? "Under the size cap"
          : "No idle build output";
    return skipped === 0
      ? base
      : `${base}; kept ${skipped} protected ${skipped === 1 ? "item" : "items"}`;
  };

  const cleanupUnchanged = (settings: ServerSettings) =>
    settingsService.getSettings.pipe(
      Effect.map((current) => Equal.equals(current.storageCleanup, settings.storageCleanup)),
      Effect.orElseSucceed(() => false),
    );

  const automaticTrimRules = Effect.fn("StorageMap.automaticTrimRules")(function* (
    settings: ServerSettings,
    explicit: ReadonlyArray<StorageFolderRule>,
  ) {
    if (isWindows || !settings.storageCleanup.trimWhenLow) return { rules: [], covered: [] };
    const covered = yield* Effect.forEach(explicit, (rule) => canonical(rule.path));
    const candidates = yield* Effect.forEach(
      [
        ...(yield* listProjectRoots),
        ...managedWorktreesDirectories(settings, config.worktreesDir, path, homeDirectory),
      ],
      canonical,
    );
    const onLowVolume = Effect.fnUntraced(function* (root: string) {
      const volume = yield* probe.locate(root);
      const space = volume === null ? null : yield* probe.space(volume.mountPath);
      return space !== null && isSpaceLow(space, settings.storageCleanup.lowSpacePercent);
    });
    let roots: string[] = [];
    for (const root of candidates) {
      const holds = (outer: string) => keys.same(outer, root) || keys.inside(outer, root);
      if (covered.some(holds) || roots.some(holds) || !(yield* onLowVolume(root))) continue;
      roots = [...roots.filter((other) => !keys.inside(root, other)), root];
    }
    return {
      rules: roots.map((root): StorageFolderRule => ({
        id: `automatic-trim:${root}`,
        path: root,
        action: "trim",
        days: null,
        maxBytes: null,
        onlyWhenLow: true,
      })),
      covered,
    };
  });

  const applyFolderRules = Effect.fn("StorageMap.applyFolderRules")(function* (input: {
    readonly settings: ServerSettings;
    readonly now: number;
    readonly deletedThreadWorktrees: ReadonlyArray<string> | null;
  }) {
    deletedThreadWorktrees = input.deletedThreadWorktrees;
    const explicit = input.settings.storageCleanup.folderRules.filter(
      (rule) => rule.action !== "keep",
    );
    const automaticTrim = yield* automaticTrimRules(input.settings, explicit);
    const automatic = new Set(automaticTrim.rules);
    const rules = [...explicit, ...automatic];
    if (rules.length === 0) return [];
    const entries: StorageCleanupReportEntry[] = [];
    let stale = false;
    for (const rule of rules) {
      if (stale || !(yield* cleanupUnchanged(input.settings))) break;
      const evaluation = yield* evaluateRule(
        rule,
        input.settings,
        null,
        input.now,
        automatic.has(rule) ? automaticTrim.covered : [],
      );
      if (evaluation.blockedReason !== null) {
        if (!automatic.has(rule))
          entries.push(folderEntry("failed", evaluation.blockedReason, rule.path));
        continue;
      }
      const plan = evaluation.plan!;
      if (!plan.wouldRun) continue;
      const folderDevice = (yield* fs.stat(evaluation.folder).pipe(Effect.option)).pipe(
        Option.map((info) => info.dev),
        Option.getOrNull,
      );
      const removed: Array<{ path: string; bytes: number; items: number }> = [];
      for (const removal of plan.removals) {
        if (!(yield* cleanupUnchanged(input.settings))) {
          stale = true;
          break;
        }
        const outcome = yield* Effect.gen(function* () {
          if (folderDevice === null) return "skipped" as const;
          const real = yield* fs.realPath(removal.path);
          if (!keys.same(real, removal.path) || !keys.inside(evaluation.folder, real))
            return "skipped" as const;
          yield* removeStorageTree(real, Number(folderDevice), removal.modifiedAt);
          return "removed" as const;
        }).pipe(Effect.catch((error) => Effect.succeed(error)));
        if (outcome === "skipped") continue;
        if (outcome === "removed") {
          removed.push(removal);
          entries.push(
            folderEntry(
              "removed",
              removal.reason,
              removal.path,
              Math.round(removal.bytes),
              removal.items,
            ),
          );
        } else {
          entries.push(
            folderEntry(
              "failed",
              outcome.message.split(/\r?\n/)[0] ?? outcome.message,
              removal.path,
            ),
          );
          yield* Effect.logWarning("storage folder rule failed", {
            ruleId: rule.id,
            error: outcome,
          });
        }
      }
      if (plan.removals.length === 0 && !automatic.has(rule))
        entries.push(folderEntry("kept", idleReason(rule, plan.skipped.length), evaluation.folder));
      if (removed.length > 0) {
        forget(removed);
        yield* Effect.logInfo("storage folder rule removed items", {
          ruleId: rule.id,
          count: removed.length,
        });
      }
    }
    return entries;
  });

  const spaceLow = Effect.gen(function* () {
    const settings = yield* readSettings;
    return (yield* volumes()).some((volume) =>
      isSpaceLow(volume, settings.storageCleanup.lowSpacePercent),
    );
  }).pipe(Effect.orElseSucceed(() => false));

  const settle = Effect.suspend(() =>
    Effect.forEach([...running.values()], (scan) => Deferred.await(scan.done), { discard: true }),
  );

  return StorageMap.of({
    overview,
    getMap,
    rescan,
    previewRule,
    applyFolderRules,
    invalidate: Effect.fn("StorageMap.invalidate")((removed: Parameters<typeof forget>[0]) =>
      Effect.sync(() => forget(removed)),
    ),
    spaceLow,
    settle,
  });
});

export const layer = Layer.effect(StorageMap, make(null)).pipe(Layer.provide(ProcessRunner.layer));

export const layerWithProbe = (probe: StorageVolumeProbe) =>
  Layer.effect(StorageMap, make(probe)).pipe(Layer.provide(ProcessRunner.layer));
