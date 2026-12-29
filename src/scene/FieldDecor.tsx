import { useEffect, useMemo } from 'react';
import { BufferAttribute, BufferGeometry } from 'three';
import { FIELD_D, FIELD_H, FIELD_W, toX, toZ } from './mapping';

export interface AxisTick {
  /** Position along the axis (0..1); for y, the height fraction. */
  at: number;
  label: string;
}

interface FrameProps {
  color: string;
  xTicks: AxisTick[];
  zTicks: AxisTick[];
  yTicks: AxisTick[];
}

const X0 = -FIELD_W / 2;
const X1 = FIELD_W / 2;
const Z0 = -FIELD_D / 2;
const Z1 = FIELD_D / 2;

/** Instrument frame: floor outline, back and side walls with level lines, tick marks. */
const tickKey = (t: AxisTick[]): string => t.map((x) => `${x.at.toFixed(4)}`).join(',');

export function FieldFrame({ color, xTicks, zTicks, yTicks }: FrameProps) {
  const key = `${tickKey(xTicks)}|${tickKey(zTicks)}|${tickKey(yTicks)}`;
  const geometry = useMemo(() => {
    const s: number[] = [];
    const seg = (a: [number, number, number], b: [number, number, number]): void => {
      s.push(...a, ...b);
    };
    seg([X0, 0, Z0], [X1, 0, Z0]);
    seg([X1, 0, Z0], [X1, 0, Z1]);
    seg([X1, 0, Z1], [X0, 0, Z1]);
    seg([X0, 0, Z1], [X0, 0, Z0]);
    seg([X0, 0, Z0], [X0, FIELD_H, Z0]);
    seg([X1, 0, Z0], [X1, FIELD_H, Z0]);
    seg([X0, 0, Z1], [X0, FIELD_H * 0.15, Z1]);
    for (const t of yTicks) {
      const y = t.at * FIELD_H;
      seg([X0, y, Z0], [X1, y, Z0]);
      seg([X0, y, Z0], [X0, y, Z1]);
      seg([X1, y, Z0], [X1 + 0.04, y, Z0]);
    }
    for (const t of xTicks) {
      const x = toX(t.at);
      seg([x, 0, Z1], [x, 0, Z1 + 0.05]);
      seg([x, 0, Z0], [x, FIELD_H, Z0]);
    }
    for (const t of zTicks) {
      const z = toZ(t.at);
      seg([X1, 0, z], [X1 + 0.05, 0, z]);
      seg([X0, 0, z], [X0, FIELD_H * 0.15, z]);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(s), 3));
    return g;
    // Rebuild only when tick positions move, not on every new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color={color} transparent opacity={0.42} depthWrite={false} />
    </lineSegments>
  );
}

interface LabelsProps {
  xTicks: AxisTick[];
  zTicks: AxisTick[];
  yTicks: AxisTick[];
}

export type Vec3 = [number, number, number];

/** A DOM label pinned to a scene point; SceneCanvas projects it every frame. */
export interface SceneLabel {
  id: string;
  pos: Vec3;
  text: string;
  /** Which part of the text sits on the anchor: its centre, its start (text runs right) or its end (text runs left). */
  align: 'center' | 'start' | 'end';
}

/** Axis titles, shown as a key in the viewport corner rather than pinned in the scene. */
export interface AxisTitles {
  x: string;
  z: string;
  y: string;
}

/**
 * Tick labels for the instrument frame. x runs along the front edge, z along the right edge and
 * y up the back-right post: the corners the default camera sees unobstructed. Height ticks at
 * the floor are dropped because the last expiry label already sits there.
 */
export function fieldLabels({ xTicks, zTicks, yTicks }: LabelsProps): SceneLabel[] {
  const out: SceneLabel[] = [];
  const seen = new Set<string>();
  const add = (l: SceneLabel): void => {
    if (!l.text || seen.has(l.id)) return;
    seen.add(l.id);
    out.push(l);
  };
  for (const t of xTicks) add({ id: `x:${t.label}`, pos: [toX(t.at), 0, Z1 + 0.13], text: t.label, align: 'center' });
  for (const t of zTicks) add({ id: `z:${t.label}`, pos: [X1 + 0.12, 0, toZ(t.at)], text: t.label, align: 'start' });
  for (const t of yTicks) if (t.at > 0.06) add({ id: `y:${t.label}`, pos: [X1 + 0.08, t.at * FIELD_H, Z0], text: t.label, align: 'start' });
  return out;
}

/** Keep labels from colliding: drop ticks closer than `gap` (in axis units) to the previous kept one. */
export function thinTicks(ticks: AxisTick[], gap: number): AxisTick[] {
  const out: AxisTick[] = [];
  for (const t of [...ticks].sort((a, b) => a.at - b.at)) {
    if (!out.length || t.at - out[out.length - 1].at >= gap) out.push(t);
  }
  return out;
}
