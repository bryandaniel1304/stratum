import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { BufferAttribute, BufferGeometry, type Vector2 } from 'three';
import { toX, toY, toZ, type FieldMode } from './mapping';
import { createSurfaceMaterial, setSurfaceColors, type SurfaceColors } from './surfaceMaterial';

export interface HeightFieldProps {
  nx: number;
  nt: number;
  /** Row-major values (row = depth index). */
  values: ArrayLike<number>;
  arb?: ArrayLike<number> | null;
  mode: FieldMode;
  lo: number;
  hi: number;
  minor: number;
  major: number;
  colors: SurfaceColors;
  dark: boolean;
  hover?: [number, number] | null;
  arbOn?: boolean;
  instant?: boolean;
  /** Column (0..1) to mark with the ATM ridge line. */
  atmU?: number | null;
  /** Row (0..1) to mark as the focused slice. */
  focusV?: number | null;
  onHover?: (uv: [number, number] | null) => void;
  /** Click without drag. */
  onPick?: (uv: [number, number]) => void;
}

/**
 * A CPU-displaced grid (so pointer raycasts hit the visible surface) that
 * morphs toward each new data set at 60 fps, shaded by the surface material.
 */
export function HeightField({ nx, nt, values, arb, mode, lo, hi, minor, major, colors, dark, hover, arbOn = true, instant = false, atmU = null, focusV = null, onHover, onPick }: HeightFieldProps) {
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    const n = nx * nt;
    const pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    for (let j = 0; j < nt; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const u = i / (nx - 1);
        const v = j / (nt - 1);
        pos[k * 3] = toX(u);
        pos[k * 3 + 2] = toZ(v);
        uv[k * 2] = u;
        uv[k * 2 + 1] = v;
      }
    }
    const index: number[] = [];
    for (let j = 0; j < nt - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i;
        const b = a + 1;
        const c = a + nx;
        const d = c + 1;
        index.push(a, b, c, b, d, c);
      }
    }
    g.setIndex(index);
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setAttribute('aValue', new BufferAttribute(new Float32Array(n), 1));
    g.setAttribute('aArb', new BufferAttribute(new Float32Array(n), 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }, [nx, nt]);
  const material = useMemo(() => createSurfaceMaterial(), []);
  const target = useRef({ values, arb, mode, lo, hi });
  target.current = { values, arb, mode, lo, hi };

  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  useEffect(() => {
    setSurfaceColors(material, colors, dark);
  }, [material, colors, dark]);
  useEffect(() => {
    const u = material.uniforms;
    u.uMode.value = mode === 'diverging' ? 1 : 0;
    u.uMinor.value = minor;
    u.uMajor.value = major;
    u.uArbOn.value = arbOn ? 1 : 0;
    (u.uGrid.value as Vector2).set(nx - 1, nt - 1);
  }, [material, mode, minor, major, arbOn, nx, nt]);
  useEffect(() => {
    (material.uniforms.uHover.value as Vector2).set(hover ? hover[0] : -1, hover ? hover[1] : -1);
  }, [material, hover]);
  useEffect(() => {
    material.uniforms.uAtm.value = atmU ?? -1;
    material.uniforms.uFocusV.value = focusV ?? -1;
  }, [material, atmU, focusV]);

  useFrame((_, dt) => {
    const t = target.current;
    const n = nx * nt;
    if (t.values.length < n) return;
    const posAttr = geometry.getAttribute('position') as BufferAttribute;
    const valAttr = geometry.getAttribute('aValue') as BufferAttribute;
    const arbAttr = geometry.getAttribute('aArb') as BufferAttribute;
    const pos = posAttr.array as Float32Array;
    const val = valAttr.array as Float32Array;
    const arbArr = arbAttr.array as Float32Array;
    // Exponential approach (~90 ms time constant); the first frames rise from the floor.
    const k = instant ? 1 : 1 - Math.exp(-Math.min(dt, 0.25) * 11);
    let moved = 0;
    for (let i = 0; i < n; i++) {
      const raw = t.values[i];
      const tv = Number.isFinite(raw) ? raw : 0;
      const ty = toY(tv, t.mode, t.lo, t.hi);
      const dy = ty - pos[i * 3 + 1];
      const dv = tv - val[i];
      if (Math.abs(dy) > 1e-5 || Math.abs(dv) > 1e-9) {
        pos[i * 3 + 1] += dy * k;
        val[i] += dv * k;
        moved++;
      }
      arbArr[i] = t.arb ? t.arb[i] : 0;
    }
    arbAttr.needsUpdate = true;
    const u = material.uniforms;
    u.uTime.value += dt;
    u.uMin.value += (t.lo - u.uMin.value) * k;
    u.uMax.value += (t.hi - u.uMax.value) * k;
    if (moved) {
      posAttr.needsUpdate = true;
      valAttr.needsUpdate = true;
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();
    }
  });

  const handle = (e: ThreeEvent<PointerEvent>): void => {
    if (!onHover || !e.uv) return;
    e.stopPropagation();
    onHover([e.uv.x, e.uv.y]);
  };

  const pick = (e: ThreeEvent<MouseEvent>): void => {
    if (!onPick || !e.uv || e.delta > 6) return;
    e.stopPropagation();
    onPick([e.uv.x, e.uv.y]);
  };

  return (
    <mesh geometry={geometry} material={material} onPointerMove={handle} onPointerOut={() => onHover?.(null)} onClick={pick} />
  );
}
