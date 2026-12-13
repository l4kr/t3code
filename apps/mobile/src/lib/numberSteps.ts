interface NumberBounds {
  readonly min: number;
  readonly max: number;
}

export function stepNumber(
  value: number,
  direction: 1 | -1,
  step: number,
  bounds: NumberBounds,
): number {
  const stop = direction === 1 ? Math.floor(value / step) + 1 : Math.ceil(value / step) - 1;
  return Math.max(bounds.min, Math.min(bounds.max, stop * step));
}

export function stepValues(value: number, step: number, bounds: NumberBounds): number[] {
  const values = new Set([bounds.min, bounds.max, value]);
  for (let stop = Math.ceil(bounds.min / step) * step; stop <= bounds.max; stop += step) {
    values.add(stop);
  }
  return [...values].sort((a, b) => a - b);
}
