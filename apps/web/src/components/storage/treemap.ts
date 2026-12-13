export interface TreemapBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TreemapRect extends TreemapBounds {
  readonly key: string;
}

interface Weighted {
  readonly key: string;
  readonly area: number;
}

function worstRatio(row: ReadonlyArray<Weighted>, side: number): number {
  let sum = 0;
  let max = 0;
  let min = Number.POSITIVE_INFINITY;
  for (const item of row) {
    sum += item.area;
    if (item.area > max) max = item.area;
    if (item.area < min) min = item.area;
  }
  const sideSquared = side * side;
  const sumSquared = sum * sum;
  return Math.max((sideSquared * max) / sumSquared, sumSquared / (sideSquared * min));
}

function placeRow(
  row: ReadonlyArray<Weighted>,
  bounds: TreemapBounds,
  out: TreemapRect[],
): TreemapBounds {
  const rowArea = row.reduce((sum, item) => sum + item.area, 0);
  if (bounds.width >= bounds.height) {
    const width = rowArea / bounds.height;
    let y = bounds.y;
    for (const item of row) {
      const height = item.area / width;
      out.push({ key: item.key, x: bounds.x, y, width, height });
      y += height;
    }
    return { x: bounds.x + width, y: bounds.y, width: bounds.width - width, height: bounds.height };
  }
  const height = rowArea / bounds.width;
  let x = bounds.x;
  for (const item of row) {
    const width = item.area / height;
    out.push({ key: item.key, x, y: bounds.y, width, height });
    x += width;
  }
  return { x: bounds.x, y: bounds.y + height, width: bounds.width, height: bounds.height - height };
}

export function squarify(
  items: ReadonlyArray<{ readonly key: string; readonly value: number }>,
  bounds: TreemapBounds,
): TreemapRect[] {
  if (bounds.width <= 0 || bounds.height <= 0) return [];
  const positive = items
    .filter((item) => Number.isFinite(item.value) && item.value > 0)
    .toSorted((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) return [];
  const scale = (bounds.width * bounds.height) / total;
  const weighted = positive.map((item) => ({ key: item.key, area: item.value * scale }));
  const out: TreemapRect[] = [];
  let remaining = bounds;
  let row: Weighted[] = [];
  for (const item of weighted) {
    const side = Math.min(remaining.width, remaining.height);
    if (row.length === 0 || worstRatio([...row, item], side) <= worstRatio(row, side)) {
      row.push(item);
      continue;
    }
    remaining = placeRow(row, remaining, out);
    row = [item];
  }
  if (row.length > 0) placeRow(row, remaining, out);
  return out;
}
