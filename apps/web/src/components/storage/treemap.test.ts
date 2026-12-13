import { describe, expect, it } from "vite-plus/test";

import { squarify, type TreemapBounds, type TreemapRect } from "./treemap";

const area = (rect: TreemapBounds) => rect.width * rect.height;

const overlaps = (a: TreemapRect, b: TreemapRect) =>
  a.x < b.x + b.width - 1e-6 &&
  b.x < a.x + a.width - 1e-6 &&
  a.y < b.y + b.height - 1e-6 &&
  b.y < a.y + a.height - 1e-6;

describe("squarify", () => {
  const bounds = { x: 0, y: 0, width: 600, height: 400 };
  const items = [
    { key: "a", value: 600 },
    { key: "b", value: 300 },
    { key: "c", value: 200 },
    { key: "d", value: 100 },
    { key: "e", value: 50 },
    { key: "f", value: 25 },
  ];

  it("gives every item an area proportional to its value and fills the bounds", () => {
    const tiles = squarify(items, bounds);
    const total = items.reduce((sum, item) => sum + item.value, 0);
    for (const tile of tiles) {
      const item = items.find((entry) => entry.key === tile.key)!;
      expect(area(tile)).toBeCloseTo((item.value / total) * area(bounds), 3);
    }
    expect(tiles.reduce((sum, tile) => sum + area(tile), 0)).toBeCloseTo(area(bounds), 3);
  });

  it("keeps tiles inside the bounds without overlapping", () => {
    const tiles = squarify(items, { x: 10, y: 20, width: 300, height: 500 });
    for (const tile of tiles) {
      expect(tile.x).toBeGreaterThanOrEqual(10 - 1e-6);
      expect(tile.y).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(tile.x + tile.width).toBeLessThanOrEqual(310 + 1e-6);
      expect(tile.y + tile.height).toBeLessThanOrEqual(520 + 1e-6);
    }
    for (const [index, tile] of tiles.entries()) {
      for (const other of tiles.slice(index + 1)) expect(overlaps(tile, other)).toBe(false);
    }
  });

  it("keeps tiles close to square", () => {
    const tiles = squarify(
      Array.from({ length: 30 }, (_, index) => ({ key: String(index), value: 30 - index })),
      bounds,
    );
    const worst = Math.max(
      ...tiles.map((tile) => Math.max(tile.width / tile.height, tile.height / tile.width)),
    );
    expect(worst).toBeLessThan(5);
  });

  it("leaves out items without a positive value", () => {
    const tiles = squarify(
      [
        { key: "a", value: 10 },
        { key: "zero", value: 0 },
        { key: "negative", value: -5 },
      ],
      bounds,
    );
    expect(tiles.map((tile) => tile.key)).toEqual(["a"]);
    expect(area(tiles[0]!)).toBeCloseTo(area(bounds), 3);
  });

  it("returns nothing for empty bounds", () => {
    expect(squarify(items, { x: 0, y: 0, width: 0, height: 100 })).toEqual([]);
  });

  it("lays out in descending value order regardless of input order", () => {
    const shuffled = [items[3]!, items[0]!, items[5]!, items[1]!, items[4]!, items[2]!];
    expect(squarify(shuffled, bounds)).toEqual(squarify(items, bounds));
  });
});
