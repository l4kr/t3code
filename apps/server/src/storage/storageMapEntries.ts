import {
  STORAGE_MAP_CHILD_LIMIT,
  STORAGE_MAP_GRANDCHILD_LIMIT,
  type StorageEntry,
  type StorageEntryKind,
} from "@t3tools/contracts";

import type { StorageScanNode } from "./storageScan.ts";

interface PathModule {
  readonly join: (...paths: string[]) => string;
  readonly relative: (from: string, to: string) => string;
  readonly sep: string;
}

type StorageEntryDetails = Pick<StorageEntry, "tag" | "ruleId" | "inheritedRuleId">;

const SYNTHETIC_SEPARATOR = "\u0000";

const whole = (value: number) => Math.max(0, Math.round(value));

const segmentsBetween = (root: string, target: string, path: PathModule) => {
  const relative = path.relative(root, target);
  return relative === "" ? [] : relative.split(path.sep);
};

export function findScanNode(
  root: StorageScanNode,
  rootPath: string,
  target: string,
  path: PathModule,
  caseInsensitive = false,
): StorageScanNode | null {
  let current: StorageScanNode = root;
  for (const segment of segmentsBetween(rootPath, target, path)) {
    if (segment === ".." || current.children === null) return null;
    const name = caseInsensitive ? segment.toLowerCase() : segment;
    const next = current.children.find(
      (child) =>
        child.kind !== "rest" && (caseInsensitive ? child.name.toLowerCase() : child.name) === name,
    );
    if (next === undefined) return null;
    current = next;
  }
  return current;
}

type MutableNode = { -readonly [Key in keyof StorageScanNode]: StorageScanNode[Key] };

export function subtractFromScan(
  root: StorageScanNode,
  rootPath: string,
  removed: string,
  path: PathModule,
  removedBytes: number | null,
  removedItems: number | null,
  caseInsensitive = false,
): void {
  const segments = segmentsBetween(rootPath, removed, path);
  if (segments.length === 0 || segments[0] === "..") return;
  const chain: MutableNode[] = [root as MutableNode];
  let found = true;
  for (const segment of segments) {
    const current = chain.at(-1)!;
    const name = caseInsensitive ? segment.toLowerCase() : segment;
    const next = current.children?.find(
      (child) =>
        child.kind !== "rest" && (caseInsensitive ? child.name.toLowerCase() : child.name) === name,
    );
    if (next === undefined) {
      found = false;
      break;
    }
    chain.push(next as MutableNode);
  }
  const owners = found ? chain.slice(0, -1) : chain;
  const bytes = found ? chain.at(-1)!.bytes : (removedBytes ?? 0);
  const items = found ? chain.at(-1)!.items : (removedItems ?? 0);
  for (const owner of owners) {
    owner.bytes = Math.max(0, owner.bytes - bytes);
    owner.items = Math.max(0, owner.items - items);
  }
  const parent = owners.at(-1)!;
  if (found) {
    const target = chain.at(-1)!;
    parent.children = (parent.children ?? []).filter((child) => child !== target);
    return;
  }
  const rest = parent.children?.find((child) => child.kind === "rest") as MutableNode | undefined;
  if (rest !== undefined) {
    rest.bytes = Math.max(0, rest.bytes - bytes);
    rest.items = Math.max(0, rest.items - items);
  }
}

export function sliceStorageMap(input: {
  readonly root: StorageScanNode;
  readonly rootPath: string;
  readonly parentPath: string | null;
  readonly path: PathModule;
  readonly volume: { readonly usedBytes: number; readonly freeBytes: number } | null;
  readonly describe: (path: string, node: StorageScanNode) => StorageEntryDetails;
}): StorageEntry[] {
  const { path } = input;
  const entries: StorageEntry[] = [];
  const synthetic = (
    parentPath: string,
    kind: StorageEntryKind,
    bytes: number,
    items: number,
    modifiedAt: number | null,
    inheritedRuleId: string | null,
  ): StorageEntry => ({
    path: `${parentPath}${SYNTHETIC_SEPARATOR}${kind}`,
    name: "",
    parentPath,
    kind,
    bytes: whole(bytes),
    items: whole(items),
    modifiedAt: modifiedAt === null ? null : Math.floor(modifiedAt),
    hasChildren: false,
    tag: null,
    ruleId: null,
    inheritedRuleId,
  });
  const real = (
    node: StorageScanNode,
    nodePath: string,
    parentPath: string | null,
    bytes = node.bytes,
  ): StorageEntry => {
    const details = input.describe(nodePath, node);
    return {
      path: nodePath,
      name: node.name,
      parentPath,
      kind: node.kind === "directory" ? "directory" : "file",
      bytes: whole(bytes),
      items: whole(node.items),
      modifiedAt: node.modifiedAt === null ? null : Math.floor(node.modifiedAt),
      hasChildren:
        node.kind === "directory" && (node.items > 0 || (node.children?.length ?? 0) > 0),
      ...details,
    };
  };
  const addChildren = (
    node: StorageScanNode,
    nodePath: string,
    entry: StorageEntry,
    limit: number,
    nested: boolean,
  ) => {
    const children = [...(node.children ?? [])].sort((left, right) => right.bytes - left.bytes);
    const named = children.filter(
      (child) => child.kind !== "rest" && !child.symlink && !child.otherDevice,
    );
    const folded = [...named.slice(limit), ...children.filter((child) => child.kind === "rest")];
    const inherited = entry.ruleId ?? entry.inheritedRuleId;
    for (const child of named.slice(0, limit)) {
      const childPath = path.join(nodePath, child.name);
      const childEntry = real(child, childPath, nodePath);
      entries.push(childEntry);
      if (nested && child.kind === "directory")
        addChildren(child, childPath, childEntry, STORAGE_MAP_GRANDCHILD_LIMIT, false);
    }
    if (folded.length > 0)
      entries.push(
        synthetic(
          nodePath,
          "rest",
          folded.reduce((sum, child) => sum + child.bytes, 0),
          folded.reduce((sum, child) => sum + child.items, 0),
          folded.reduce<number | null>(
            (newest, child) =>
              child.modifiedAt === null
                ? newest
                : Math.max(newest ?? child.modifiedAt, child.modifiedAt),
            null,
          ),
          inherited,
        ),
      );
  };

  const unscanned =
    input.volume === null ? 0 : Math.max(0, input.volume.usedBytes - input.root.bytes);
  const free = input.volume?.freeBytes ?? 0;
  const rootEntry = real(
    input.root,
    input.rootPath,
    input.parentPath,
    input.root.bytes + unscanned + free,
  );
  entries.push(rootEntry);
  addChildren(input.root, input.rootPath, rootEntry, STORAGE_MAP_CHILD_LIMIT, true);
  const inherited = rootEntry.ruleId ?? rootEntry.inheritedRuleId;
  if (unscanned > 0)
    entries.push(synthetic(input.rootPath, "unscanned", unscanned, 0, null, inherited));
  if (input.volume !== null) entries.push(synthetic(input.rootPath, "free", free, 0, null, null));
  return entries;
}
