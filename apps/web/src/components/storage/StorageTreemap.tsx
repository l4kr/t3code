import type { StorageEntry } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import { formatBytes } from "~/lib/formatBytes";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { STORAGE_CATEGORY_LABEL, STORAGE_CATEGORY_TILE_CLASS } from "./storageCategories";
import { opensInStorageMap, storageCategory } from "@t3tools/client-runtime/state/storageMap";
import { squarify, type TreemapBounds } from "./treemap";

const GAP = 2;
const LABEL_HEIGHT = 30;

function useElementSize(element: HTMLElement | null) {
  const snapshot = useSyncExternalStore(
    (notify) => (element === null ? () => {} : observeResize(element, () => notify())),
    () => (element === null ? "0x0" : `${element.clientWidth}x${element.clientHeight}`),
    () => "0x0",
  );
  const [width, height] = snapshot.split("x").map(Number);
  return { width: width ?? 0, height: height ?? 0 };
}

interface TileProps {
  readonly entry: StorageEntry;
  readonly bounds: TreemapBounds;
  readonly nested: ReadonlyArray<StorageEntry>;
  readonly selectedPath: string | null;
  readonly onSelect: (entry: StorageEntry) => void;
  readonly onOpen: (entry: StorageEntry) => void;
  readonly onHover: (entry: StorageEntry | null) => void;
  readonly depth: 0 | 1;
}

function Tile(props: TileProps) {
  const m = useMessages();
  const { entry, bounds } = props;
  const category = storageCategory(entry);
  const showLabel = bounds.width >= 54 && bounds.height >= (props.depth === 0 ? 30 : 22);
  const showSize = showLabel && bounds.height >= (props.depth === 0 ? 40 : 34);
  const inner =
    props.depth === 0 && props.nested.length > 0 && bounds.width >= 96 && bounds.height >= 84
      ? {
          x: GAP + 1,
          y: LABEL_HEIGHT + (showSize ? 10 : 0),
          width: bounds.width - 2 * (GAP + 1),
          height: bounds.height - LABEL_HEIGHT - (showSize ? 10 : 0) - (GAP + 1),
        }
      : null;
  const nestedTiles =
    inner === null
      ? []
      : squarify(
          props.nested.map((child) => ({ key: child.path, value: child.bytes })),
          inner,
        );
  const byPath = new Map(props.nested.map((child) => [child.path, child]));
  const name =
    entry.kind === "directory" || entry.kind === "file"
      ? entry.name
      : m(STORAGE_CATEGORY_LABEL[category]);
  return (
    <div
      className="absolute"
      style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
    >
      <button
        type="button"
        data-storage-path={entry.path}
        aria-label={`${name}, ${formatBytes(entry.bytes)}`}
        aria-pressed={props.selectedPath === entry.path}
        className={cn(
          "absolute inset-px flex cursor-pointer flex-col items-start overflow-hidden rounded-xs border px-1.5 py-1 text-left outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          STORAGE_CATEGORY_TILE_CLASS[category],
          props.selectedPath === entry.path && "ring-2 ring-primary ring-inset",
          props.depth === 1 && "rounded-xs px-1 py-0.5",
        )}
        onClick={(event) => {
          event.stopPropagation();
          props.onSelect(entry);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (opensInStorageMap(entry)) props.onOpen(entry);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !opensInStorageMap(entry)) return;
          event.preventDefault();
          event.stopPropagation();
          props.onOpen(entry);
        }}
        onPointerEnter={() => props.onHover(entry)}
      >
        {showLabel ? (
          <span
            className={cn(
              "w-full truncate font-medium",
              props.depth === 0 ? "text-xs" : "text-2xs text-foreground/80",
            )}
          >
            {name}
          </span>
        ) : null}
        {showSize ? (
          <span className="text-2xs text-muted-foreground tabular-nums">
            {formatBytes(entry.bytes)}
          </span>
        ) : null}
      </button>
      {nestedTiles.map((tile) => {
        const child = byPath.get(tile.key);
        if (child === undefined) return null;
        return (
          <Tile
            key={tile.key}
            entry={child}
            bounds={tile}
            nested={[]}
            selectedPath={props.selectedPath}
            onSelect={props.onSelect}
            onOpen={props.onOpen}
            onHover={props.onHover}
            depth={1}
          />
        );
      })}
    </div>
  );
}

export function StorageTreemap(props: {
  readonly entries: ReadonlyArray<StorageEntry>;
  readonly childrenByParent: ReadonlyMap<string, ReadonlyArray<StorageEntry>>;
  readonly selectedPath: string | null;
  readonly onSelect: (entry: StorageEntry) => void;
  readonly onOpen: (entry: StorageEntry) => void;
  readonly onHover: (entry: StorageEntry | null) => void;
  readonly className?: string;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const size = useElementSize(element);
  const tiles = squarify(
    props.entries.map((entry) => ({ key: entry.path, value: entry.bytes })),
    { x: 0, y: 0, width: size.width, height: size.height },
  );
  const byPath = new Map(props.entries.map((entry) => [entry.path, entry]));
  return (
    <div
      ref={setElement}
      className={cn("relative overflow-hidden", props.className)}
      onPointerLeave={() => props.onHover(null)}
    >
      {tiles.map((tile) => {
        const entry = byPath.get(tile.key);
        if (entry === undefined) return null;
        return (
          <Tile
            key={tile.key}
            entry={entry}
            bounds={tile}
            nested={props.childrenByParent.get(entry.path) ?? []}
            selectedPath={props.selectedPath}
            onSelect={props.onSelect}
            onOpen={props.onOpen}
            onHover={props.onHover}
            depth={0}
          />
        );
      })}
    </div>
  );
}
