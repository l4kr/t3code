import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  STORAGE_SCAN_DEFAULTS,
  removeStorageTree,
  runStorageScan,
  type StorageScanNode,
} from "./storageScan.ts";

const MiB = 1024 * 1024;

const child = (node: StorageScanNode, name: string) =>
  node.children?.find((entry) => entry.name === name && entry.kind !== "rest");

const tree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const temp = () =>
    fs.makeTempDirectoryScoped({ prefix: "storage-scan-" }).pipe(Effect.flatMap(fs.realPath));
  const write = Effect.fnUntraced(function* (file: string, bytes: number) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true });
    yield* fs.writeFile(file, new Uint8Array(bytes).fill(7));
  });
  return { fs, path, temp, write };
});

describe("storage scan", () => {
  it.live("sizes a tree once per file, skips links and folds small children", () =>
    Effect.gen(function* () {
      const { fs, path, temp, write } = yield* tree;
      const root = yield* temp();
      const outside = yield* temp();
      yield* write(path.join(root, "big", "video.bin"), 3 * MiB);
      yield* fs.makeDirectory(path.join(root, "copies"));
      yield* fs.link(path.join(root, "big", "video.bin"), path.join(root, "copies", "video.bin"));
      yield* write(path.join(outside, "elsewhere.bin"), 4 * MiB);
      yield* fs.symlink(outside, path.join(root, "linked-dir"));
      yield* fs.symlink(path.join(outside, "elsewhere.bin"), path.join(root, "linked-file"));
      for (let index = 0; index < 40; index++)
        yield* write(path.join(root, "small", `note-${index}.txt`), 2048);

      const result = yield* runStorageScan({ ...STORAGE_SCAN_DEFAULTS, root });

      expect(result.root.bytes).toBeGreaterThanOrEqual(3 * MiB + 40 * 2048);
      expect(result.root.bytes).toBeLessThan(4 * MiB);
      expect(result.root.items).toBe(41);
      expect(child(result.root, "linked-dir")).toBeUndefined();
      expect(child(result.root, "linked-file")).toBeUndefined();
      expect(child(result.root, "small")).toBeUndefined();
      const rest = result.root.children?.find((entry) => entry.kind === "rest");
      expect(rest!.items).toBe(40);
      expect(rest!.bytes).toBeGreaterThanOrEqual(40 * 2048);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("keeps every direct child of a rule folder and records build output once", () =>
    Effect.gen(function* () {
      const { fs, path, temp, write } = yield* tree;
      const root = yield* temp();
      yield* write(path.join(root, "a.txt"), 10);
      yield* write(path.join(root, "app", "node_modules", "dep", "index.js"), 4096);
      yield* write(path.join(root, "app", "node_modules", "dep", "node_modules", "x.js"), 4096);
      yield* write(path.join(root, "rust", "target", "CACHEDIR.TAG"), 43);
      yield* write(path.join(root, "rust", "target", "debug", "app"), 8192);
      yield* write(path.join(root, "dotnet", "App.csproj"), 100);
      yield* write(path.join(root, "dotnet", "obj", "project.assets.json"), 100);
      yield* write(path.join(root, "plain", "obj", "model.obj"), 100);
      yield* fs.symlink(path.join(root, "app"), path.join(root, "shortcut"));

      const result = yield* runStorageScan({
        ...STORAGE_SCAN_DEFAULTS,
        root,
        rootChildren: 1000,
        retainDepth: 1,
        markerDepth: 8,
      });

      const names = (result.root.children ?? []).map((entry) => entry.name).sort();
      expect(names).toEqual(["a.txt", "app", "dotnet", "plain", "rust", "shortcut"]);
      expect(child(result.root, "shortcut")!.symlink).toBe(true);
      expect(child(result.root, "app")!.children).toBeNull();
      const markers = result.markers.map((marker) => path.relative(root, marker.path)).sort();
      expect(markers).toEqual([
        path.join("app", "node_modules"),
        path.join("dotnet", "obj"),
        path.join("rust", "target"),
      ]);
      const target = result.markers.find((marker) => marker.name === "target")!;
      expect(target.cacheDirTag).toBe(true);
      expect(target.items).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live("shows the tree growing while the scan is still running", () =>
    Effect.gen(function* () {
      const { path, temp, write } = yield* tree;
      const root = yield* temp();
      for (const folder of ["alpha", "beta"])
        for (let index = 0; index < 400; index++)
          yield* write(path.join(root, folder, `${index}.bin`), 8192);
      const partials: StorageScanNode[] = [];

      const result = yield* runStorageScan(
        { ...STORAGE_SCAN_DEFAULTS, root, minBytes: 0, partialEveryMs: 0 },
        { onPartial: (partial) => partials.push(partial) },
      );

      expect(partials.length).toBeGreaterThan(0);
      const first = partials[0]!;
      expect(first.bytes).toBeGreaterThan(0);
      expect(first.bytes).toBeLessThan(result.root.bytes);
      expect(first.children?.some((entry) => entry.name === "alpha")).toBe(true);
      expect(child(result.root, "alpha")!.items).toBe(400);
      expect(child(result.root, "beta")!.items).toBe(400);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
  it.live("removes a tree without following links out of it", () =>
    Effect.gen(function* () {
      const { fs, path, temp, write } = yield* tree;
      const root = yield* temp();
      const outside = yield* temp();
      yield* write(path.join(outside, "keep.bin"), 64);
      yield* write(path.join(root, "doomed", "a", "b.bin"), 64);
      yield* fs.symlink(outside, path.join(root, "doomed", "a", "link"));
      const device = (yield* fs.stat(root)).dev;

      const changed = yield* removeStorageTree(path.join(root, "doomed"), Number(device), 0).pipe(
        Effect.flip,
      );
      expect(changed.message).toBe("It changed since the scan");
      expect(yield* fs.exists(path.join(root, "doomed", "a", "b.bin"))).toBe(true);
      yield* removeStorageTree(path.join(root, "doomed"), Number(device), null);

      expect(yield* fs.exists(path.join(root, "doomed"))).toBe(false);
      expect(yield* fs.exists(path.join(outside, "keep.bin"))).toBe(true);
      yield* write(path.join(outside, "moved", "x", "y.bin"), 64);
      yield* fs.symlink(path.join(outside, "moved"), path.join(root, "compat"));
      const throughLink = yield* removeStorageTree(
        path.join(root, "compat", "x"),
        Number(device),
        null,
      ).pipe(Effect.flip);
      expect(throughLink.message).toBe("It changed while being removed");
      expect(yield* fs.exists(path.join(outside, "moved", "x", "y.bin"))).toBe(true);
      const refused = yield* removeStorageTree(
        path.join(root, "missing"),
        Number(device),
        null,
      ).pipe(Effect.flip);
      expect(refused._tag).toBe("StorageRemoveError");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
