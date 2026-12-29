import { useMemo } from 'react';
import { niceTicks } from '../design/format';
import { usePrefersReducedMotion } from '../design/hooks';
import { usePalette } from '../design/palette';
import { FieldFrame, fieldLabels, type AxisTick } from './FieldDecor';
import { HeightField } from './HeightField';
import { FIELD_D, FIELD_H, FIELD_W, contourStep, toY, type FieldMode } from './mapping';
import { SceneCanvas } from './SceneCanvas';
import { surfaceColors } from './surfaceMaterial';

export interface TerrainProps {
  label: string;
  nx: number;
  nt: number;
  values: ArrayLike<number>;
  mode: FieldMode;
  lo: number;
  hi: number;
  xTicks: AxisTick[];
  zTicks: AxisTick[];
  yFormat: (v: number) => string;
  xTitle: string;
  zTitle: string;
  yTitle: string;
  /** Column (0..1) drawn as the reference ridge, e.g. current spot. */
  markU?: number | null;
  /** Row (0..1) drawn as the focus line, e.g. the selected horizon. */
  focusV?: number | null;
  hover?: [number, number] | null;
  onHover?: (uv: [number, number] | null) => void;
}

/** A general height field (payoff, stress topology, replayed surface) on the shared instrument frame. */
export function Terrain(props: TerrainProps) {
  const { label, nx, nt, values, mode, lo, hi, xTicks, zTicks, yFormat, xTitle, zTitle, yTitle, markU = null, focusV = null, hover = null, onHover } = props;
  const p = usePalette();
  const reduced = usePrefersReducedMotion();
  const colors = useMemo(() => surfaceColors(p), [p]);
  const yTicks = useMemo<AxisTick[]>(
    () => niceTicks(lo, hi, 4).map((v) => ({ at: toY(v, mode, lo, hi) / FIELD_H, label: yFormat(v) })),
    // yFormat is a formatter; its identity does not matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lo, hi, mode],
  );
  const labels = useMemo(() => fieldLabels({ xTicks, zTicks, yTicks }), [xTicks, zTicks, yTicks]);
  const axes = useMemo(() => ({ x: xTitle, z: zTitle, y: yTitle }), [xTitle, zTitle, yTitle]);
  const minor = contourStep(hi - lo, 20);
  return (
    <SceneCanvas label={label} labels={labels} axes={axes}>
      <HeightField
        nx={nx}
        nt={nt}
        values={values}
        mode={mode}
        lo={lo}
        hi={hi}
        minor={minor}
        major={minor * 5}
        colors={colors}
        dark={p.dark}
        instant={reduced}
        atmU={markU}
        focusV={focusV}
        hover={hover}
        onHover={onHover}
      />
      <FieldFrame color={p.ink3} xTicks={xTicks} zTicks={zTicks} yTicks={yTicks} />
      <mesh position={[0, -0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[FIELD_W, FIELD_D]} />
        <meshBasicMaterial color={p.dark ? '#0b0d11' : '#e7e4dc'} transparent opacity={0.55} depthWrite={false} />
      </mesh>
    </SceneCanvas>
  );
}

/** Symmetric display range for signed fields (P&L), with a floor so a flat book still renders. */
export function symmetricRange(values: ArrayLike<number>, floor: number): number {
  let m = 0;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) m = Math.max(m, Math.abs(values[i]));
  return Math.max(m * 1.08, floor);
}
