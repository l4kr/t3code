// oxlint-disable effecttsgo/node-builtin-import -- worker threads need sync fs and lstat with dev and ino, which Effect FileSystem does not expose.
import * as NodeFSP from "node:fs/promises";
import * as NodeWorkerThreads from "node:worker_threads";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface StorageScanRequest {
  readonly root: string;
  readonly minBytes: number;
  readonly minFraction: number;
  readonly keepChildren: number;
  readonly rootChildren: number;
  readonly retainDepth: number;
  readonly markerDepth: number;
  readonly markerNames: ReadonlyArray<string>;
  readonly maxMarkers: number;
  readonly partialEveryMs: number | null;
}

export interface StorageScanNode {
  readonly name: string;
  readonly kind: "directory" | "file" | "rest";
  readonly bytes: number;
  readonly items: number;
  readonly modifiedAt: number | null;
  readonly children: ReadonlyArray<StorageScanNode> | null;
  readonly cacheDirTag: boolean;
  readonly dotnetOutput: boolean;
  readonly symlink: boolean;
  readonly otherDevice: boolean;
  readonly truncated: boolean;
}

interface StorageScanMarker {
  readonly path: string;
  readonly name: string;
  readonly bytes: number;
  readonly items: number;
  readonly modifiedAt: number | null;
  readonly cacheDirTag: boolean;
  readonly dotnetOutput: boolean;
}

export interface StorageScanResult {
  readonly root: StorageScanNode;
  readonly entries: number;
  readonly errors: number;
  readonly markers: ReadonlyArray<StorageScanMarker>;
  readonly repos: ReadonlyArray<string>;
  readonly mounts: ReadonlyArray<string>;
  readonly unreadable: ReadonlyArray<string>;
  readonly unchecked: boolean;
}

export const BUILD_OUTPUT_NAMES = [
  "node_modules",
  "target",
  ".build",
  ".next",
  ".turbo",
  ".gradle",
  "__pycache__",
];

const TRIM_CANDIDATE_NAMES = [
  ...BUILD_OUTPUT_NAMES,
  "dist",
  "build",
  "out",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "DerivedData",
];

export const STORAGE_SCAN_DEFAULTS: Omit<StorageScanRequest, "root"> = {
  minBytes: 1024 * 1024,
  minFraction: 0.001,
  keepChildren: 64,
  rootChildren: 0,
  retainDepth: 1_000,
  markerDepth: 0,
  markerNames: TRIM_CANDIDATE_NAMES,
  maxMarkers: 5_000,
  partialEveryMs: null,
};

class StorageScanError extends Schema.TaggedError<StorageScanError>()("StorageScanError", {
  root: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Could not scan ${this.root}.`;
  }
}

type FromWorker =
  | { readonly type: "progress"; readonly entries: number }
  | { readonly type: "partial"; readonly root: StorageScanNode }
  | { readonly type: "done"; readonly result: StorageScanResult }
  | { readonly type: "failed"; readonly message: string; readonly code: string | undefined };

const workerSource = `
const { parentPort, workerData: request } = require("node:worker_threads");
const fs = require("node:fs");
const nodePath = require("node:path");
const windows = process.platform === "win32";
const markerNames = new Set(request.markerNames);
const projectFile = /\\.(?:cs|fs|vb)proj$/i;
const seen = new Set();
const markers = [];
const repos = [];
const mounts = [];
const unreadable = [];
let unchecked = false;
const note = (list, target) => {
  if (list.length < request.maxMarkers) list.push(target);
  else unchecked = true;
};
let entries = 0;
let errors = 0;
const sizeOf = (stat) => (!windows && typeof stat.blocks === "number" ? stat.blocks * 512 : stat.size);
const lstat = (target) => {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      errors++;
      note(unreadable, target);
    }
    return null;
  }
};
const readdir = (target) => {
  try {
    return fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    if (!error || error.code !== "ENOENT") {
      errors++;
      note(unreadable, target);
    }
    return [];
  }
};
const counted = (target, stat) => {
  if (stat.nlink <= 1) return false;
  let key = stat.dev + ":" + stat.ino;
  try {
    const exact = fs.lstatSync(target, { bigint: true });
    key = exact.dev + ":" + exact.ino;
  } catch {}
  if (seen.has(key)) return true;
  seen.add(key);
  return false;
};
const leaf = (name, kind, bytes, items, modifiedAt, extra) => ({
  name, kind, bytes, items, modifiedAt, children: null,
  cacheDirTag: false, dotnetOutput: false, symlink: false, otherDevice: false, truncated: false,
  ...extra,
});
const open = (target, name, depth, stat, parent) => {
  const dirents = readdir(target);
  let cacheDirTag = false;
  let project = false;
  for (const dirent of dirents) {
    if (dirent.name === "CACHEDIR.TAG") cacheDirTag = true;
    else if (dirent.name === ".git") note(repos, target);
    else if (projectFile.test(dirent.name) && !dirent.isDirectory()) project = true;
  }
  const dotnetOutput = parent !== null && parent.project && (name === "obj" || name === "bin");
  const marker =
    depth > 0 && depth <= request.markerDepth && (parent === null || !parent.inMarker) &&
    (cacheDirTag || dotnetOutput || markerNames.has(name));
  return {
    target, depth, dirents, index: 0, project, marker,
    inMarker: marker || (parent !== null && parent.inMarker),
    retain: depth < request.retainDepth,
    keepAll: depth === 0 && request.rootChildren > 0,
    rest: { bytes: 0, items: 0, modifiedAt: null },
    node: {
      name, kind: "directory", bytes: sizeOf(stat), items: 0, modifiedAt: stat.mtimeMs,
      children: [], cacheDirTag, dotnetOutput, symlink: false, otherDevice: false, truncated: false,
    },
  };
};
const newer = (left, right) => (left === null ? right : right === null ? left : Math.max(left, right));
const add = (frame, child) => {
  const node = frame.node;
  node.bytes += child.bytes;
  node.items += child.items;
  node.modifiedAt = newer(node.modifiedAt, child.modifiedAt);
  if (frame.keepAll || (frame.retain && child.bytes >= request.minBytes)) node.children.push(child);
  else fold(frame, child);
};
const fold = (frame, child) => {
  frame.rest.bytes += child.bytes;
  frame.rest.items += child.items;
  frame.rest.modifiedAt = newer(frame.rest.modifiedAt, child.modifiedAt);
  frame.node.truncated = true;
};
const finish = (frame) => {
  const node = frame.node;
  if (!frame.retain && !frame.keepAll) {
    node.children = null;
    return node;
  }
  const limit = frame.keepAll ? request.rootChildren : request.keepChildren;
  const threshold = frame.keepAll ? 0 : Math.max(request.minBytes, node.bytes * request.minFraction);
  const sorted = node.children.sort((left, right) => right.bytes - left.bytes);
  node.children = [];
  for (const child of sorted) {
    if (node.children.length < limit && (child.bytes >= threshold || child.symlink || child.otherDevice)) node.children.push(child);
    else fold(frame, child);
  }
  if (frame.rest.bytes > 0 || frame.rest.items > 0)
    node.children.push(leaf("", "rest", frame.rest.bytes, frame.rest.items, frame.rest.modifiedAt));
  return node;
};
const SNAPSHOT_DEPTH = 3;
const SNAPSHOT_CHILDREN = 48;
const bySize = (left, right) => right.bytes - left.bytes;
const prune = (node, depth) => {
  if (node.children === null) return node;
  if (depth >= SNAPSHOT_DEPTH) return { ...node, children: null };
  return {
    ...node,
    children: node.children.slice().sort(bySize).slice(0, SNAPSHOT_CHILDREN).map((child) => prune(child, depth + 1)),
  };
};
const snapshot = (stack) => {
  let inner = null;
  for (let index = stack.length - 1; index >= 0; index--) {
    const frame = stack[index];
    const node = frame.node;
    const children = node.children.slice();
    if (frame.rest.bytes > 0 || frame.rest.items > 0)
      children.push(leaf("", "rest", frame.rest.bytes, frame.rest.items, frame.rest.modifiedAt));
    if (inner !== null) children.push(inner);
    inner = {
      ...node,
      bytes: node.bytes + (inner === null ? 0 : inner.bytes),
      items: node.items + (inner === null ? 0 : inner.items),
      children,
      truncated: true,
    };
  }
  return prune(inner, 0);
};
let lastPartial = Date.now();
const maybePartial = (stack) => {
  if (request.partialEveryMs === null) return;
  const now = Date.now();
  if (now - lastPartial < request.partialEveryMs) return;
  lastPartial = now;
  parentPort.postMessage({ type: "partial", root: snapshot(stack) });
};
try {
  const rootStat = fs.statSync(request.root);
  if (!rootStat.isDirectory()) throw Object.assign(new Error("Not a directory"), { code: "ENOTDIR" });
  const rootDev = rootStat.dev;
  const stack = [open(request.root, nodePath.basename(request.root) || request.root, 0, rootStat, null)];
  let root = null;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index < frame.dirents.length) {
      const name = frame.dirents[frame.index++].name;
      const target = nodePath.join(frame.target, name);
      const stat = lstat(target);
      if (stat === null) continue;
      if (++entries % 4096 === 0) parentPort.postMessage({ type: "progress", entries });
      if (entries % 256 === 0) maybePartial(stack);
      if (stat.isSymbolicLink()) {
        if (frame.keepAll) add(frame, leaf(name, "file", 0, 0, stat.mtimeMs, { symlink: true }));
        continue;
      }
      if (stat.isDirectory()) {
        if (stat.dev !== rootDev) {
          note(mounts, target);
          if (frame.keepAll) add(frame, leaf(name, "directory", 0, 0, null, { otherDevice: true }));
          continue;
        }
        stack.push(open(target, name, frame.depth + 1, stat, frame));
        continue;
      }
      if (stat.isFile() && counted(target, stat)) continue;
      add(frame, leaf(name, "file", sizeOf(stat), stat.isFile() ? 1 : 0, stat.mtimeMs));
      continue;
    }
    stack.pop();
    const node = finish(frame);
    if (frame.marker && markers.length < request.maxMarkers)
      markers.push({
        path: frame.target, name: node.name, bytes: node.bytes, items: node.items,
        modifiedAt: node.modifiedAt, cacheDirTag: node.cacheDirTag, dotnetOutput: node.dotnetOutput,
      });
    const parent = stack[stack.length - 1];
    if (parent === undefined) root = node;
    else add(parent, node);
  }
  parentPort.postMessage({
    type: "done",
    result: { root, entries, errors, markers, repos, mounts, unreadable, unchecked },
  });
} catch (error) {
  parentPort.postMessage({ type: "failed", message: String(error && error.message), code: error && error.code });
}
`;

export interface StorageScanListeners {
  readonly onProgress?: (entries: number) => void;
  readonly onPartial?: (root: StorageScanNode) => void;
}

export const runStorageScan = (
  request: StorageScanRequest,
  listeners: StorageScanListeners = {},
): Effect.Effect<StorageScanResult, StorageScanError> =>
  Effect.callback<StorageScanResult, StorageScanError>((resume) => {
    let settled = false;
    const settle = (effect: Effect.Effect<StorageScanResult, StorageScanError>) => {
      if (settled) return;
      settled = true;
      resume(effect);
    };
    const fail = (cause: unknown) =>
      settle(Effect.fail(new StorageScanError({ root: request.root, cause })));
    const worker = new NodeWorkerThreads.Worker(workerSource, {
      eval: true,
      workerData: request,
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
    worker.unref();
    worker.on("message", (message: FromWorker) => {
      if (message.type === "progress") listeners.onProgress?.(message.entries);
      else if (message.type === "partial") listeners.onPartial?.(message.root);
      else if (message.type === "done") settle(Effect.succeed(message.result));
      else fail(Object.assign(new Error(message.message), { code: message.code }));
    });
    worker.on("error", fail);
    worker.on("exit", () => fail(new Error("The storage scan thread exited.")));
    return Effect.promise(() => worker.terminate());
  });

class StorageRemoveError extends Schema.TaggedError<StorageRemoveError>()("StorageRemoveError", {
  target: Schema.String,
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

const removeSource = `
const { parentPort, workerData: request } = require("node:worker_threads");
const fs = require("node:fs");
const nodePath = require("node:path");
const windows = process.platform === "win32";
const changed = () => new Error("It changed while being removed");
const lstat = (target) => fs.lstatSync(target, { bigint: true });
const newer = (stat) =>
  request.newest !== null && !stat.isSymbolicLink() && Number(stat.mtimeMs) > request.newest + 1;
const device = (stat) => Number(stat.dev);
const same = (left, right) => left.dev === right.dev && left.ino === right.ino;
const canonical = (target) => {
  const real = fs.realpathSync(target);
  return windows ? real.toLowerCase() === target.toLowerCase() : real === target;
};
let root = request.target;
let moved = false;
try {
  const top = lstat(root);
  if (top.isSymbolicLink()) throw new Error("It became a symbolic link");
  if (device(top) !== request.device) throw new Error("It is on another disk");
  if (windows) {
    const parked = nodePath.join(nodePath.dirname(root), ".t3-removing-" + process.pid + "-" + Date.now());
    try {
      fs.renameSync(root, parked);
    } catch (error) {
      throw new Error(error && (error.code === "EBUSY" || error.code === "EPERM" || error.code === "EACCES")
        ? "A running program is using it"
        : String((error && error.message) || error));
    }
    root = parked;
    moved = true;
  }
  const order = [];
  const visit = (target, parent) => {
    const stat = lstat(target);
    if (newer(stat)) throw new Error("It changed since the scan");
    const entry = { target, parent, stat, directory: stat.isDirectory() };
    if (entry.directory) {
      if (device(stat) !== request.device) throw new Error("It holds another disk");
      for (const name of fs.readdirSync(target)) visit(nodePath.join(target, name), entry);
    }
    order.push(entry);
  };
  visit(root, null);
  for (const entry of order) {
    if (!canonical(nodePath.dirname(entry.target))) throw changed();
    if (entry.parent !== null) {
      const parent = lstat(entry.parent.target);
      if (!parent.isDirectory() || !same(parent, entry.parent.stat)) throw changed();
    }
    const stat = lstat(entry.target);
    if (!same(stat, entry.stat)) throw changed();
    if (entry.directory) {
      if (!stat.isDirectory()) throw changed();
      fs.rmdirSync(entry.target);
    } else {
      if (stat.isDirectory() || stat.mtimeNs !== entry.stat.mtimeNs || stat.size !== entry.stat.size) throw changed();
      fs.unlinkSync(entry.target);
    }
  }
  parentPort.postMessage({ type: "removed" });
} catch (error) {
  if (moved) {
    try {
      fs.renameSync(root, request.target);
    } catch {}
  }
  parentPort.postMessage({ type: "failed", message: String((error && error.message) || error), code: undefined });
}
`;

export const removeStorageTree = (target: string, device: number, newest: number | null) =>
  Effect.callback<void, StorageRemoveError>((resume) => {
    let settled = false;
    const settle = (effect: Effect.Effect<void, StorageRemoveError>) => {
      if (settled) return;
      settled = true;
      resume(effect);
    };
    const worker = new NodeWorkerThreads.Worker(removeSource, {
      eval: true,
      workerData: { target, device, newest },
      resourceLimits: { maxOldGenerationSizeMb: 1024 },
    });
    worker.unref();
    worker.on("message", (message: { readonly type: string; readonly message?: string }) => {
      if (message.type === "removed") settle(Effect.void);
      else
        settle(
          Effect.fail(
            new StorageRemoveError({ target, reason: message.message ?? "Could not remove it" }),
          ),
        );
    });
    worker.on("error", (cause) =>
      settle(Effect.fail(new StorageRemoveError({ target, reason: String(cause.message) }))),
    );
    worker.on("exit", () =>
      settle(Effect.fail(new StorageRemoveError({ target, reason: "The removal thread exited" }))),
    );
    return Effect.promise(() => worker.terminate());
  });

export const statVolumeSpace = (mountPath: string) =>
  Effect.tryPromise({
    try: () => NodeFSP.statfs(mountPath),
    catch: (cause) => new StorageScanError({ root: mountPath, cause }),
  }).pipe(
    Effect.map((stats) => ({
      totalBytes: stats.blocks * stats.bsize,
      freeBytes: stats.bavail * stats.bsize,
      usedBytes: Math.max(0, stats.blocks - stats.bfree) * stats.bsize,
    })),
  );
