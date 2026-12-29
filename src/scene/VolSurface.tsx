import { Line } from '@react-three/drei';
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { BufferAttribute, BufferGeometry, DoubleSide } from 'three';
import { tick } from '../audio/tactileSound';
import { niceTicks, num, strike as fmtStrike, vol } from '../design/format';
import { usePrefersReducedMotion } from '../design/hooks';
import { usePalette } from '../design/palette';
import { SURFACE_LAYERS, type MeshRow, type SurfaceMesh } from '../quant/surfaceMesh';
import type { MarketSnapshot } from '../quant/types';
import { useMarket } from '../store/market';
import { useUi, type SurfaceHover } from '../store/ui';
import { FieldFrame, fieldLabels, thinTicks, type AxisTick } from './FieldDecor';
import { HeightField } from './HeightField';
import { FIELD_D, FIELD_H, FIELD_W, adaptRange, contourStep, sampleGrid, sampleRow, toX, toY, toZ, type FieldMode } from './mapping';
import { axisValue, formatLayerValue, layerUnit, type LayerUnit } from './layers';
import { SceneCanvas } from './SceneCanvas';
import { surfaceColors } from './surfaceMaterial';

interface DisplayRange {
  lo: number;
  hi: number;
  mode: FieldMode;
  unit: LayerUnit;
}

/** Height scale with hysteresis so dial shocks read as real moves rather than re-normalised shapes. */
function useDisplayRange(mesh: SurfaceMesh | null): DisplayRange {
  const memo = useRef<{ layer: string; hi: number } | null>(null);
  return useMemo(() => {
    if (!mesh) return { lo: 0, hi: 1, mode: 'sequential', unit: 'vol' };
    const unit = layerUnit(mesh.layer);
    const diverging = unit === 'usd';
    const top = diverging ? Math.max(Math.abs(mesh.min), Math.abs(mesh.max)) : mesh.max;
    const keep = memo.current?.layer === mesh.layer ? memo.current.hi : null;
    const hi = adaptRange(keep, top, unit === 'vol' ? 0.1 : 1e-9);
    memo.current = { layer: mesh.layer, hi };
    return diverging ? { lo: -hi, hi, mode: 'diverging', unit } : { lo: 0, hi, mode: 'sequential', unit };
  }, [mesh]);
}

function nearest(arr: readonly number[], x: number): number {
  let best = arr[0];
  for (const a of arr) if (Math.abs(a - x) < Math.abs(best - x)) best = a;
  return best;
}

interface Snap {
  u: number;
  v: number;
  hover: SurfaceHover;
}

/** Snap a raw surface hit to the nearest listed expiry and its nearest listed strike. */
function snapHover(mesh: SurfaceMesh, snapshot: MarketSnapshot | null, u: number, v: number): Snap | null {
  if (!mesh.rows.length) return null;
  let row = mesh.rows[0];
  for (const r of mesh.rows) if (Math.abs(r.v - v) < Math.abs(row.v - v)) row = r;
  const j = row.v * (mesh.nt - 1);
  const F = sampleRow(mesh.F, j);
  const sd = Math.sqrt(Math.max(sampleRow(mesh.theta, j), 1e-10));
  const span = mesh.zMax - mesh.zMin;
  let K = F * Math.exp((mesh.zMin + span * u) * sd);
  const e = snapshot?.expiries.find((x) => x.id === row.id);
  if (e?.strikes.length) K = nearest(e.strikes, K);
  const us = Math.min(1, Math.max(0, (Math.log(K / F) / sd - mesh.zMin) / span));
  const i = us * (mesh.nx - 1);
  return {
    u: us,
    v: row.v,
    hover: {
      i,
      j,
      strike: K,
      T: row.T,
      expiryId: row.id,
      expiryLabel: row.label,
      iv: sampleGrid(mesh.iv, mesh.nx, mesh.nt, i, j),
      value: sampleGrid(mesh.value, mesh.nx, mesh.nt, i, j),
      arb: sampleGrid(mesh.arb, mesh.nx, mesh.nt, i, j) > 0.25,
    },
  };
}

/** A keyboard crosshair position: an expiry and one of its listed strikes. */
interface KeyTarget {
  expiryId: string;
  strike: number;
}

/** Position across the field (0..1) of strike K on an expiry row. */
function uOfStrike(mesh: SurfaceMesh, row: MeshRow, K: number): number {
  const j = row.v * (mesh.nt - 1);
  const F = sampleRow(mesh.F, j);
  const sd = Math.sqrt(Math.max(sampleRow(mesh.theta, j), 1e-10));
  return (Math.log(K / F) / sd - mesh.zMin) / (mesh.zMax - mesh.zMin);
}

/** Listed strikes of an expiry that sit inside the field, ascending. */
function rowStrikes(mesh: SurfaceMesh, snapshot: MarketSnapshot | null, row: MeshRow): number[] {
  const e = snapshot?.expiries.find((x) => x.id === row.id);
  return (e?.strikes ?? [])
    .filter((K) => {
      const u = uOfStrike(mesh, row, K);
      return u >= 0 && u <= 1;
    })
    .sort((a, b) => a - b);
}

/** Where the keyboard crosshair starts: the pinned expiry, else the one nearest 30 days, at the money. */
function defaultTarget(mesh: SurfaceMesh, snapshot: MarketSnapshot | null, pinned: string | null): KeyTarget {
  const pinnedRow = mesh.rows.find((r) => r.id === pinned);
  let row = pinnedRow ?? mesh.rows[0];
  if (!pinnedRow) for (const r of mesh.rows) if (Math.abs(r.T - 30 / 365) < Math.abs(row.T - 30 / 365)) row = r;
  const F = sampleRow(mesh.F, row.v * (mesh.nt - 1));
  const ks = rowStrikes(mesh, snapshot, row);
  return { expiryId: row.id, strike: ks.length ? nearest(ks, F) : F };
}

function uvOf(mesh: SurfaceMesh, t: KeyTarget): [number, number] | null {
  const row = mesh.rows.find((r) => r.id === t.expiryId);
  return row ? [Math.min(1, Math.max(0, uOfStrike(mesh, row, t.strike))), row.v] : null;
}

/** One sentence for screen readers, matching the visible read-out under the surface. */
function describe(h: SurfaceHover, layer: SurfaceMesh['layer'], pinned: boolean): string {
  const days = Math.round(h.T * 365);
  const dte = h.T * 365 < 1 ? 'under 1 day' : `${num(days, 0)} ${days === 1 ? 'day' : 'days'}`;
  const parts = [`Strike ${fmtStrike(h.strike)}`, `${h.expiryLabel}, ${dte}`, `implied vol ${vol(h.iv, 2)}`];
  if (h.arb) parts.push('butterfly arbitrage here');
  if (layer !== 'market' && layer !== 'svi') parts.push(`${SURFACE_LAYERS.find((l) => l.id === layer)?.name ?? layer} ${formatLayerValue(h.value, layerUnit(layer))}`);
  if (pinned) parts.push('expiry pinned');
  return parts.join(', ');
}

const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', 'Enter']);

function MarketPoints({ mesh, lo, hi, color }: { mesh: SurfaceMesh; lo: number; hi: number; color: string }) {
  const geometry = useMemo(() => {
    const src = mesh.points;
    const out: number[] = [];
    const span = mesh.zMax - mesh.zMin;
    for (let p = 0; p + 2 < src.length; p += 3) {
      const u = (src[p] - mesh.zMin) / span;
      if (u < 0 || u > 1 || !Number.isFinite(src[p + 2])) continue;
      out.push(toX(u), toY(src[p + 2], 'sequential', lo, hi) + 0.006, toZ(src[p + 1]));
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
    return g;
  }, [mesh, lo, hi]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <points geometry={geometry}>
      <pointsMaterial color={color} size={3.5} sizeAttenuation={false} transparent opacity={0.95} depthWrite={false} />
    </points>
  );
}

function SlicePlane({ v, color }: { v: number; color: string }) {
  return (
    <mesh position={[0, FIELD_H / 2, toZ(v)]}>
      <planeGeometry args={[FIELD_W, FIELD_H]} />
      <meshBasicMaterial color={color} transparent opacity={0.075} side={DoubleSide} depthWrite={false} />
    </mesh>
  );
}

function HoverMarker({ x, y, z, color }: { x: number; y: number; z: number; color: string }) {
  return (
    <group>
      <mesh position={[x, y, z]}>
        <sphereGeometry args={[0.017, 18, 18]} />
        <meshBasicMaterial color={color} />
      </mesh>
      <Line points={[[x, 0, z], [x, y, z]]} color={color} lineWidth={1} transparent opacity={0.75} dashed dashSize={0.025} gapSize={0.018} />
    </group>
  );
}

const SIGMAS = [-2, -1, 0, 1, 2];

/** The live implied-volatility surface (or the selected derived layer). */
export function VolSurface() {
  const mesh = useMarket((s) => s.mesh);
  const snapshot = useMarket((s) => s.snapshot);
  const p = usePalette();
  const reduced = usePrefersReducedMotion();
  const showArb = useUi((s) => s.showArb);
  const showPoints = useUi((s) => s.showPoints);
  const focusExpiry = useUi((s) => s.focusExpiry);
  const setHover = useUi((s) => s.setHover);
  const setFocusExpiry = useUi((s) => s.setFocusExpiry);
  const range = useDisplayRange(mesh);
  const colors = useMemo(() => surfaceColors(p), [p]);
  const [cross, setCross] = useState<[number, number] | null>(null);
  const [marker, setMarker] = useState<SurfaceHover | null>(null);
  const raw = useRef<[number, number] | null>(null);
  const lastKey = useRef('');
  // Set while the keyboard drives the crosshair: it then holds a strike, not a screen position.
  const kb = useRef<KeyTarget | null>(null);
  const [announce, setAnnounce] = useState('');

  const apply = useCallback(
    (uv: [number, number] | null): Snap | null => {
      raw.current = uv;
      const { mesh: m, snapshot: snap } = useMarket.getState();
      const s = uv && m ? snapHover(m, snap, uv[0], uv[1]) : null;
      if (!s) {
        if (lastKey.current !== '') {
          lastKey.current = '';
          setCross(null);
          setMarker(null);
          setHover(null);
        }
        return null;
      }
      const key = `${s.hover.expiryId}:${s.hover.strike}`;
      if (key === lastKey.current) return s;
      lastKey.current = key;
      setCross([s.u, s.v]);
      setMarker(s.hover);
      setHover(s.hover);
      return s;
    },
    [setHover],
  );

  const onPointerHover = useCallback(
    (uv: [number, number] | null) => {
      kb.current = null;
      apply(uv);
    },
    [apply],
  );

  // Keep the read-out live while the pointer rests (or the keyboard holds a strike) and the market moves.
  useEffect(() => {
    if (!mesh) return;
    const uv = (kb.current ? uvOf(mesh, kb.current) : null) ?? raw.current;
    if (!uv) return;
    raw.current = uv;
    const s = snapHover(mesh, snapshot, uv[0], uv[1]);
    if (!s) return;
    lastKey.current = `${s.hover.expiryId}:${s.hover.strike}`;
    setCross([s.u, s.v]);
    setMarker(s.hover);
    setHover(s.hover);
  }, [mesh, snapshot, setHover]);

  useEffect(() => () => setHover(null), [setHover]);

  const pick = useCallback(
    (uv: [number, number]) => {
      const { mesh: m, snapshot: snap } = useMarket.getState();
      const s = m ? snapHover(m, snap, uv[0], uv[1]) : null;
      if (!s) return;
      tick('press');
      setFocusExpiry(useUi.getState().focusExpiry === s.hover.expiryId ? null : s.hover.expiryId);
    },
    [setFocusExpiry],
  );

  const place = useCallback(
    (t: KeyTarget): Snap | null => {
      const m = useMarket.getState().mesh;
      const uv = m ? uvOf(m, t) : null;
      if (!uv) return null;
      kb.current = t;
      return apply(uv);
    },
    [apply],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const { mesh: m, snapshot: snap } = useMarket.getState();
      if (!m || !m.rows.length) return;
      const pinned = useUi.getState().focusExpiry;
      if (e.key === 'Escape') {
        // Clears the crosshair; the app-wide Escape handler then unpins the expiry.
        const cleared = kb.current !== null;
        if (cleared) {
          kb.current = null;
          apply(null);
        }
        const msg = cleared ? (pinned ? 'Crosshair cleared, expiry unpinned' : 'Crosshair cleared') : pinned ? 'Expiry unpinned' : '';
        if (msg) setAnnounce(msg);
        return;
      }
      if (!NAV_KEYS.has(e.key)) return;
      e.preventDefault();
      const h = useUi.getState().hover;
      const cur: KeyTarget | null = kb.current ?? (h ? { expiryId: h.expiryId, strike: h.strike } : null);
      if (!cur) {
        const s = place(defaultTarget(m, snap, pinned));
        if (s) setAnnounce(describe(s.hover, m.layer, pinned === s.hover.expiryId));
        return;
      }
      if (e.key === 'Enter') {
        const uv = uvOf(m, cur);
        if (!uv) return;
        place(cur);
        pick(uv);
        const on = useUi.getState().focusExpiry === cur.expiryId;
        setAnnounce(on ? `${m.rows.find((r) => r.id === cur.expiryId)?.label ?? 'Expiry'} pinned` : 'Expiry unpinned');
        return;
      }
      const last = m.rows.length - 1;
      let ri = Math.max(0, m.rows.findIndex((r) => r.id === cur.expiryId));
      let K = cur.strike;
      const n = e.shiftKey ? 5 : 1;
      const ks0 = rowStrikes(m, snap, m.rows[ri]);
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (ks0.length) {
          let at = 0;
          for (let k = 1; k < ks0.length; k++) if (Math.abs(ks0[k] - K) < Math.abs(ks0[at] - K)) at = k;
          K = ks0[Math.min(ks0.length - 1, Math.max(0, at + (e.key === 'ArrowRight' ? n : -n)))];
        }
      } else if (e.key === 'Home' || e.key === 'End') {
        if (ks0.length) K = e.key === 'Home' ? ks0[0] : ks0[ks0.length - 1];
      } else {
        ri = e.key === 'PageUp' ? last : e.key === 'PageDown' ? 0 : Math.min(last, Math.max(0, ri + (e.key === 'ArrowUp' ? n : -n)));
        const ks = rowStrikes(m, snap, m.rows[ri]);
        if (ks.length) K = nearest(ks, K);
      }
      const next: KeyTarget = { expiryId: m.rows[ri].id, strike: K };
      if (next.expiryId === cur.expiryId && next.strike === cur.strike) {
        tick('limit');
        return;
      }
      const s = place(next);
      if (!s) return;
      tick('detent');
      setAnnounce(describe(s.hover, m.layer, pinned === s.hover.expiryId));
    },
    [apply, place, pick],
  );

  const onFocus = useCallback(
    (e: FocusEvent<HTMLDivElement>) => {
      // Keyboard focus only: a click gives focus too, and then the pointer owns the crosshair.
      if (e.target !== e.currentTarget || !e.currentTarget.matches(':focus-visible')) return;
      const { mesh: m, snapshot: snap } = useMarket.getState();
      if (!m || !m.rows.length) return;
      const h = useUi.getState().hover;
      const pinned = useUi.getState().focusExpiry;
      const s = place(h ? { expiryId: h.expiryId, strike: h.strike } : defaultTarget(m, snap, pinned));
      if (s) setAnnounce(describe(s.hover, m.layer, pinned === s.hover.expiryId));
    },
    [place],
  );

  const onBlur = useCallback(() => {
    if (!kb.current) return;
    kb.current = null;
    apply(null);
  }, [apply]);

  const ticks = useMemo(() => {
    if (!mesh) return { x: [] as AxisTick[], z: [] as AxisTick[], y: [] as AxisTick[] };
    const span = mesh.zMax - mesh.zMin;
    const x = SIGMAS.filter((z) => z >= mesh.zMin && z <= mesh.zMax).map((z) => ({ at: (z - mesh.zMin) / span, label: z === 0 ? 'ATM' : `${z > 0 ? '+' : '−'}${Math.abs(z)}σ` }));
    const z = thinTicks(
      mesh.rows.map((r) => ({ at: r.v, label: r.label })),
      0.085,
    );
    const y = niceTicks(range.lo, range.hi, 4).map((v) => ({ at: toY(v, range.mode, range.lo, range.hi) / FIELD_H, label: axisValue(v, range.unit) }));
    return { x, z, y };
  }, [mesh, range]);
  const labels = useMemo(() => fieldLabels({ xTicks: ticks.x, zTicks: ticks.z, yTicks: ticks.y }), [ticks]);

  if (!mesh) return <SceneCanvas label="Implied volatility surface (loading)">{null}</SceneCanvas>;

  const span = mesh.zMax - mesh.zMin;
  const atmU = (0 - mesh.zMin) / span;
  const focusV = mesh.rows.find((r) => r.id === focusExpiry)?.v ?? null;
  const sliceV = cross ? cross[1] : focusV;
  const minor = contourStep(range.hi - range.lo, 24);
  const pointsOn = showPoints && (mesh.layer === 'market' || mesh.layer === 'svi');
  const markerY = marker ? toY(sampleGrid(mesh.value, mesh.nx, mesh.nt, marker.i, marker.j), range.mode, range.lo, range.hi) : 0;
  const layerName = SURFACE_LAYERS.find((l) => l.id === mesh.layer)?.name ?? 'Surface';

  return (
    <SceneCanvas
      label={`${layerName} over moneyness and expiry. Drag to orbit, scroll to zoom, click the surface to pin an expiry.`}
      keyboard={{
        label: `${layerName} over moneyness and expiry. Left and right arrows step through strikes, up and down through expiries, Shift for five at a time. Page Up and Page Down jump to the longest and shortest expiry, Home and End to the outermost strikes. Enter pins the expiry, Escape clears.`,
        onKeyDown,
        onFocus,
        onBlur,
        announce,
      }}
      labels={labels}
      axes={{ x: 'Moneyness, ATM σ', z: 'Expiry', y: layerName }}
    >
      <HeightField
        nx={mesh.nx}
        nt={mesh.nt}
        values={mesh.value}
        arb={mesh.arb}
        mode={range.mode}
        lo={range.lo}
        hi={range.hi}
        minor={minor}
        major={minor * 5}
        colors={colors}
        dark={p.dark}
        hover={cross}
        arbOn={showArb}
        instant={reduced}
        atmU={atmU}
        focusV={focusV}
        onHover={onPointerHover}
        onPick={pick}
      />
      <FieldFrame color={p.ink3} xTicks={ticks.x} zTicks={ticks.z} yTicks={ticks.y} />
      {pointsOn && <MarketPoints mesh={mesh} lo={range.lo} hi={range.hi} color={p.cyan} />}
      {sliceV !== null && <SlicePlane v={sliceV} color={cross ? p.cyan : p.amber} />}
      {cross && marker && <HoverMarker x={toX(cross[0])} y={markerY} z={toZ(cross[1])} color={p.cyan} />}
      <mesh position={[0, -0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[FIELD_W, FIELD_D]} />
        <meshBasicMaterial color={p.dark ? '#0b0d11' : '#e7e4dc'} transparent opacity={0.55} depthWrite={false} />
      </mesh>
    </SceneCanvas>
  );
}
