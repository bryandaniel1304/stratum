import { num, usd } from '../design/format';
import { SURFACE_LAYERS } from '../quant/surfaceMesh';

/** Display helpers shared by the 3D surface and the 2D panels (no three.js import). */
export type LayerUnit = 'vol' | 'density' | 'usd';

export function layerUnit(layer: string): LayerUnit {
  return SURFACE_LAYERS.find((l) => l.id === layer)?.unit ?? 'vol';
}

export function formatLayerValue(v: number, unit: LayerUnit): string {
  if (unit === 'vol') return `${num(v * 100, 1)}%`;
  if (unit === 'density') return num(v, 3);
  return usd(v);
}

export function axisValue(v: number, unit: LayerUnit): string {
  if (unit === 'vol') return `${num(v * 100, 0)}%`;
  if (unit === 'density') return num(v, 2);
  return usd(v);
}
