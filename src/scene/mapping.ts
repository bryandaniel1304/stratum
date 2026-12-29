/** Scene-space layout shared by every height field: x across, z into depth (front = row 0), y up. */
export const FIELD_W = 2.4;
export const FIELD_D = 1.9;
export const FIELD_H = 1.05;

export type FieldMode = 'sequential' | 'diverging';

export const toX = (u: number): number => (u - 0.5) * FIELD_W;
export const toZ = (v: number): number => (0.5 - v) * FIELD_D;

export function toY(value: number, mode: FieldMode, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return 0;
  if (mode === 'diverging') {
    const s = Math.max(Math.abs(lo), Math.abs(hi), 1e-12);
    return (0.5 + 0.5 * Math.max(-1, Math.min(1, value / s))) * FIELD_H;
  }
  const t = (value - lo) / (hi - lo || 1);
  return Math.max(0, Math.min(1.12, t)) * FIELD_H;
}

/** Bilinear sample of a row-major grid at fractional column i and row j. */
export function sampleGrid(a: ArrayLike<number>, nx: number, nt: number, i: number, j: number): number {
  const i0 = Math.max(0, Math.min(nx - 1, Math.floor(i)));
  const j0 = Math.max(0, Math.min(nt - 1, Math.floor(j)));
  const i1 = Math.min(nx - 1, i0 + 1);
  const j1 = Math.min(nt - 1, j0 + 1);
  const fi = Math.max(0, Math.min(1, i - i0));
  const fj = Math.max(0, Math.min(1, j - j0));
  const a00 = a[j0 * nx + i0];
  const a10 = a[j0 * nx + i1];
  const a01 = a[j1 * nx + i0];
  const a11 = a[j1 * nx + i1];
  return (a00 * (1 - fi) + a10 * fi) * (1 - fj) + (a01 * (1 - fi) + a11 * fi) * fj;
}

export function sampleRow(a: ArrayLike<number>, j: number): number {
  const n = a.length;
  const j0 = Math.max(0, Math.min(n - 1, Math.floor(j)));
  const j1 = Math.min(n - 1, j0 + 1);
  const f = Math.max(0, Math.min(1, j - j0));
  return a[j0] * (1 - f) + a[j1] * f;
}

/** A round contour spacing giving about `count` lines over the range. */
export function contourStep(range: number, count = 10): number {
  if (!(range > 0)) return 1;
  const raw = range / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * mag;
}

/**
 * Display range that follows the data without breathing on every tick:
 * it grows at once when values push past the top and relaxes only when they
 * fall well inside it, so a dial shock reads as a real change in height.
 */
export function adaptRange(prevHi: number | null, top: number, floor: number): number {
  const fresh = Math.max(top * 1.22, floor);
  if (prevHi === null || !Number.isFinite(prevHi)) return fresh;
  if (top > prevHi * 0.97) return fresh;
  if (top < prevHi * 0.5) return Math.max(top * 1.3, floor);
  return prevHi;
}
