import { OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import { PerspectiveCamera, Vector3 } from 'three';
import { ErrorBoundary, webglAvailable } from '../components/ErrorBoundary';
import type { AxisTitles, SceneLabel } from './FieldDecor';
import { FIELD_D, FIELD_H, FIELD_W } from './mapping';
import './threeConsole';

/** Corners of the field plus room for tick labels; the camera keeps all of them in frame. */
const FIT_POINTS: Vector3[] = (() => {
  const pts: Vector3[] = [];
  for (const x of [-FIELD_W / 2 - 0.08, FIELD_W / 2 + 0.42]) for (const y of [0, FIELD_H]) for (const z of [-FIELD_D / 2, FIELD_D / 2 + 0.22]) pts.push(new Vector3(x, y, z));
  return pts;
})();

interface OrbitLike {
  minDistance: number;
  maxDistance: number;
  update: () => void;
}

const isOrbit = (c: unknown): c is OrbitLike => typeof c === 'object' && c !== null && 'maxDistance' in c && 'update' in c;

/**
 * Frame the field on every resize: widen the field of view on tall viewports, then move the camera
 * along its current orbit direction to the nearest distance that keeps the whole field and its
 * labels on screen. The orbit angle the user chose is kept.
 */
function FitCamera({ base, target }: { base: number; target: [number, number, number] }) {
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  const width = useThree((s) => s.size.width);
  const height = useThree((s) => s.size.height);
  useEffect(() => {
    if (!(camera instanceof PerspectiveCamera) || height === 0 || width === 0) return;
    const aspect = width / height;
    camera.aspect = aspect;
    camera.fov = aspect < 1.4 ? Math.min(58, base * Math.pow(1.4 / aspect, 0.75)) : base;
    camera.updateProjectionMatrix();
    const t = new Vector3(...target);
    const dir = camera.position.clone().sub(t);
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    const v = new Vector3();
    const fits = (d: number): boolean => {
      camera.position.copy(t).addScaledVector(dir, d);
      camera.lookAt(t);
      camera.updateMatrixWorld();
      for (const p of FIT_POINTS) {
        v.copy(p).project(camera);
        if (v.z > 1 || Math.abs(v.x) > 0.9 || Math.abs(v.y) > 0.88) return false;
      }
      return true;
    };
    let lo = 1;
    let hi = 14;
    if (fits(hi)) {
      for (let i = 0; i < 22; i++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) hi = mid;
        else lo = mid;
      }
    }
    camera.position.copy(t).addScaledVector(dir, hi);
    camera.lookAt(t);
    if (isOrbit(controls)) {
      controls.minDistance = Math.min(1.6, hi * 0.45);
      controls.maxDistance = Math.max(8, hi * 1.8);
      controls.update();
    }
  }, [camera, controls, width, height, base, target]);
  return null;
}

const ALIGN: Record<SceneLabel['align'], string> = {
  center: 'translate(-50%, -50%)',
  start: 'translate(0, -50%)',
  end: 'translate(-100%, -50%)',
};

interface LabelDims {
  text: string;
  w: number;
  h: number;
}

/**
 * Moves the overlay's label spans to their projected anchors every frame: one plain DOM layer
 * outside the canvas instead of a React root per label. Labels are placed in array order and a
 * label whose box would overlap one already placed is hidden, so perspective-compressed axes thin
 * themselves as the camera orbits. Style writes happen only when a position changes.
 */
function LabelProjector({ labels, els }: { labels: SceneLabel[]; els: Map<string, HTMLSpanElement> }) {
  const [v] = useState(() => new Vector3());
  const [last] = useState(() => new WeakMap<HTMLElement, string>());
  const [dims] = useState(() => new WeakMap<HTMLElement, LabelDims>());
  const [boxes] = useState<number[]>(() => []);
  useFrame(({ camera, size }) => {
    boxes.length = 0;
    for (const l of labels) {
      const el = els.get(l.id);
      if (!el) continue;
      v.set(l.pos[0], l.pos[1], l.pos[2]).project(camera);
      let visible = v.z > -1 && v.z < 1;
      const x = (v.x + 1) * 0.5 * size.width;
      const y = (1 - v.y) * 0.5 * size.height;
      if (visible) {
        let d = dims.get(el);
        if (!d || d.text !== l.text) {
          d = { text: l.text, w: el.offsetWidth, h: el.offsetHeight };
          dims.set(el, d);
        }
        const left = l.align === 'center' ? x - d.w / 2 : l.align === 'start' ? x : x - d.w;
        const top = y - d.h / 2;
        const right = left + d.w;
        const bottom = top + d.h;
        for (let i = 0; i < boxes.length; i += 4) {
          if (left < boxes[i + 2] + 4 && right > boxes[i] - 4 && top < boxes[i + 3] + 1 && bottom > boxes[i + 1] - 1) {
            visible = false;
            break;
          }
        }
        if (visible) boxes.push(left, top, right, bottom);
      }
      const t = visible ? `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) ${ALIGN[l.align]}` : 'hidden';
      if (last.get(el) === t) continue;
      last.set(el, t);
      if (visible) el.style.transform = t;
      el.style.visibility = visible ? 'visible' : 'hidden';
    }
  });
  return null;
}

function SceneFallback({ title, detail, onRetry }: { title: string; detail: string; onRetry?: () => void }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 p-6 text-center">
      <div className="title">{title}</div>
      <p className="label max-w-xs">{detail}</p>
      {onRetry && (
        <button type="button" className="btn mt-1" onClick={onRetry}>
          Restart 3D view
        </button>
      )}
    </div>
  );
}

/** Turns the viewport into a keyboard widget: focusable, with its own keys and a polite spoken read-out. */
export interface SceneKeyboard {
  /** Accessible name of the focusable viewport, including the keys it answers to. */
  label: string;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  onFocus?: (e: FocusEvent<HTMLDivElement>) => void;
  onBlur?: () => void;
  /** Read-out for screen readers, announced whenever it changes. */
  announce: string;
}

interface SceneCanvasProps {
  label: string;
  children: ReactNode;
  keyboard?: SceneKeyboard;
  /** DOM labels pinned to scene points (axis ticks). */
  labels?: SceneLabel[];
  /** Axis key shown in the viewport's top-left corner. */
  axes?: AxisTitles;
  camera?: [number, number, number];
  target?: [number, number, number];
  fov?: number;
}

const DEFAULT_CAMERA: [number, number, number] = [2.45, 1.62, 2.6];
const DEFAULT_TARGET: [number, number, number] = [0.1, 0.3, 0];

/**
 * WebGL viewport with orbit controls, guarded by an error boundary, a
 * capability check and context-loss recovery. Sizing follows the parent
 * through R3F's ResizeObserver; the camera re-frames the field on resize.
 */
export function SceneCanvas({ label, children, keyboard, labels, axes, camera = DEFAULT_CAMERA, target = DEFAULT_TARGET, fov = 33 }: SceneCanvasProps) {
  const [supported] = useState(webglAvailable);
  const [els] = useState(() => new Map<string, HTMLSpanElement>());
  const [lost, setLost] = useState(false);
  const [epoch, setEpoch] = useState(0);
  if (!supported) return <SceneFallback title="3D view unavailable" detail="This browser could not create a WebGL context. Every 2D panel still works." />;
  if (lost)
    return (
      <SceneFallback
        title="Graphics context lost"
        detail="The GPU released the 3D view."
        onRetry={() => {
          setLost(false);
          setEpoch((e) => e + 1);
        }}
      />
    );
  const hasLabels = labels !== undefined && labels.length > 0;
  const widget: HTMLAttributes<HTMLDivElement> = keyboard
    ? {
        tabIndex: 0,
        role: 'application',
        'aria-roledescription': '3D surface',
        'aria-label': keyboard.label,
        onKeyDown: keyboard.onKeyDown,
        onFocus: keyboard.onFocus,
        onBlur: keyboard.onBlur,
      }
    : {};
  return (
    <ErrorBoundary fallback={(err, reset) => <SceneFallback title="3D view stopped" detail={err.message} onRetry={reset} />}>
      <div className="relative h-full w-full rounded-[6px] focus-visible:-outline-offset-2" {...widget}>
        <Canvas
          key={epoch}
          flat
          dpr={[1, 2]}
          camera={{ position: camera, fov, near: 0.05, far: 80 }}
          gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
          role={keyboard ? undefined : 'img'}
          aria-label={keyboard ? undefined : label}
          aria-hidden={keyboard ? true : undefined}
          onCreated={({ gl }) => {
            gl.domElement.addEventListener(
              'webglcontextlost',
              (e) => {
                e.preventDefault();
                setLost(true);
              },
              { once: true },
            );
          }}
        >
          <OrbitControls makeDefault enableDamping dampingFactor={0.09} target={target} maxPolarAngle={Math.PI * 0.495} enablePan={false} rotateSpeed={0.65} zoomSpeed={0.7} />
          <FitCamera base={fov} target={target} />
          {hasLabels && <LabelProjector labels={labels} els={els} />}
          {children}
        </Canvas>
        {hasLabels && (
          <div className="scene-label-wrap absolute inset-0 overflow-hidden" aria-hidden="true">
            {labels.map((l) => (
              <span
                key={l.id}
                ref={(el) => {
                  if (el) els.set(l.id, el);
                  else els.delete(l.id);
                }}
                className="scene-anchor scene-label"
              >
                {l.text}
              </span>
            ))}
          </div>
        )}
        {axes && (
          <dl className="scene-key scene-label-wrap absolute top-2 left-3" aria-hidden="true">
            <dt>Across</dt>
            <dd>{axes.x}</dd>
            <dt>Depth</dt>
            <dd>{axes.z}</dd>
            <dt>Height</dt>
            <dd>{axes.y}</dd>
          </dl>
        )}
        {keyboard && (
          <p className="sr-only" aria-live="polite" aria-atomic="true">
            {keyboard.announce}
          </p>
        )}
      </div>
    </ErrorBoundary>
  );
}
