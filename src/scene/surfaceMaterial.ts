/**
 * Machined-metal surface shader: lambert + blinn-phong + fresnel rim in view
 * space, engraved iso-lines from screen-space derivatives (minor and major
 * spacing in data units), a laser crosshair at the hovered grid lines and a
 * pulsing crimson overlay where the arbitrage flag is set.
 */
import { Color, DoubleSide, ShaderMaterial, Vector2, Vector3 } from 'three';
import type { Palette } from '../design/palette';

const vertex = /* glsl */ `
attribute float aValue;
attribute float aArb;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec2 vUv;
varying float vValue;
varying float vArb;
void main() {
  vUv = uv;
  vValue = aValue;
  vArb = aArb;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  vNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mv;
}
`;

const fragment = /* glsl */ `
uniform vec3 uLo;
uniform vec3 uMid;
uniform vec3 uHi;
uniform vec3 uPos;
uniform vec3 uNeg;
uniform vec3 uNeutral;
uniform vec3 uLine;
uniform vec3 uCross;
uniform vec3 uArb;
uniform vec3 uRim;
uniform vec3 uFocusColor;
uniform float uAtm;
uniform float uFocusV;
uniform float uMode;
uniform float uMin;
uniform float uMax;
uniform float uMinor;
uniform float uMajor;
uniform float uLineAlpha;
uniform vec2 uHover;
uniform vec2 uGrid;
uniform float uTime;
uniform float uArbOn;
uniform vec3 uLightDir;
uniform float uSpec;
varying vec3 vNormal;
varying vec3 vViewPos;
varying vec2 vUv;
varying float vValue;
varying float vArb;

float isoLine(float value, float spacing, float widthPx) {
  float f = value / spacing;
  float fw = max(fwidth(f), 1e-5);
  float d = abs(fract(f - 0.5) - 0.5) / fw;
  return 1.0 - smoothstep(widthPx * 0.5, widthPx * 0.5 + 1.0, d);
}

float crossLine(float coord, float target, float widthPx) {
  float fw = max(fwidth(coord), 1e-6);
  float d = abs(coord - target) / fw;
  return 1.0 - smoothstep(widthPx * 0.5, widthPx * 0.5 + 1.0, d);
}

vec3 sequential(float t) {
  t = clamp(t, 0.0, 1.0);
  return t < 0.5 ? mix(uLo, uMid, t * 2.0) : mix(uMid, uHi, (t - 0.5) * 2.0);
}

vec3 diverging(float s) {
  s = clamp(s, -1.0, 1.0);
  return s >= 0.0 ? mix(uNeutral, uPos, pow(s, 0.65)) : mix(uNeutral, uNeg, pow(-s, 0.65));
}

void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec3 v = normalize(-vViewPos);
  vec3 l = normalize(uLightDir);
  float range = max(uMax - uMin, 1e-9);
  vec3 base = uMode < 0.5 ? sequential((vValue - uMin) / range) : diverging(vValue / max(max(abs(uMin), abs(uMax)), 1e-9));

  float diff = max(dot(n, l), 0.0);
  vec3 h = normalize(l + v);
  float spec = pow(max(dot(n, h), 0.0), 56.0);
  float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 col = base * (0.34 + 0.66 * diff) + uSpec * spec * vec3(1.0) + fres * 0.22 * uRim;

  // Faint machining grid along the mesh, then engraved iso-lines.
  float grid = max(crossLine(fract(vUv.x * uGrid.x / 6.0 + 0.5), 0.5, 0.75), crossLine(fract(vUv.y * uGrid.y / 6.0 + 0.5), 0.5, 0.75));
  col = mix(col, uLine, grid * 0.08 * uLineAlpha);
  float minor = isoLine(vValue, uMinor, 1.0);
  float major = isoLine(vValue, uMajor, 1.6);
  col = mix(col, uLine, max(minor * 0.28, major * 0.62) * uLineAlpha);
  if (uMode > 0.5) {
    float zero = crossLine(vValue, 0.0, 1.8);
    col = mix(col, uCross, zero * 0.85);
  }

  // ATM forward ridge and the focused expiry slice.
  if (uAtm >= 0.0) col = mix(col, uCross, crossLine(vUv.x, uAtm, 1.1) * 0.45);
  if (uFocusV >= 0.0) col = mix(col, uFocusColor, crossLine(vUv.y, uFocusV, 2.0) * 0.9);

  // Arbitrage: pulsing crimson wash.
  float pulse = 0.5 + 0.5 * sin(uTime * 4.2);
  col = mix(col, uArb, clamp(vArb, 0.0, 1.0) * uArbOn * (0.35 + 0.45 * pulse));

  // Laser crosshair through the hovered strike column and expiry row.
  if (uHover.x >= 0.0) {
    float cu = crossLine(vUv.x, uHover.x, 1.6);
    float cv = crossLine(vUv.y, uHover.y, 1.6);
    float glow = exp(-abs(vUv.x - uHover.x) * 90.0) + exp(-abs(vUv.y - uHover.y) * 90.0);
    col += uCross * (max(cu, cv) * 0.9 + glow * 0.12);
  }

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface SurfaceColors {
  lo: string;
  mid: string;
  hi: string;
  pos: string;
  neg: string;
  neutral: string;
  line: string;
  cross: string;
  arb: string;
  rim: string;
  focus: string;
}

export function createSurfaceMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    side: DoubleSide,
    toneMapped: false,
    uniforms: {
      uLo: { value: new Color() },
      uMid: { value: new Color() },
      uHi: { value: new Color() },
      uPos: { value: new Color() },
      uNeg: { value: new Color() },
      uNeutral: { value: new Color() },
      uLine: { value: new Color() },
      uCross: { value: new Color() },
      uArb: { value: new Color() },
      uRim: { value: new Color() },
      uFocusColor: { value: new Color() },
      uAtm: { value: -1 },
      uFocusV: { value: -1 },
      uMode: { value: 0 },
      uMin: { value: 0 },
      uMax: { value: 1 },
      uMinor: { value: 0.01 },
      uMajor: { value: 0.05 },
      uLineAlpha: { value: 1 },
      uHover: { value: new Vector2(-1, -1) },
      uGrid: { value: new Vector2(64, 40) },
      uTime: { value: 0 },
      uArbOn: { value: 1 },
      uLightDir: { value: new Vector3(0.45, 0.85, 0.55).normalize() },
      uSpec: { value: 0.32 },
    },
  });
}

export function setSurfaceColors(m: ShaderMaterial, c: SurfaceColors, dark: boolean): void {
  const u = m.uniforms;
  (u.uLo.value as Color).set(c.lo);
  (u.uMid.value as Color).set(c.mid);
  (u.uHi.value as Color).set(c.hi);
  (u.uPos.value as Color).set(c.pos);
  (u.uNeg.value as Color).set(c.neg);
  (u.uNeutral.value as Color).set(c.neutral);
  (u.uLine.value as Color).set(c.line);
  (u.uCross.value as Color).set(c.cross);
  (u.uArb.value as Color).set(c.arb);
  (u.uRim.value as Color).set(c.rim);
  (u.uFocusColor.value as Color).set(c.focus);
  u.uLineAlpha.value = dark ? 1 : 0.8;
  u.uSpec.value = dark ? 0.3 : 0.18;
}

/** Surface colours for the current theme (hex only: three.js ignores CSS alpha). */
export function surfaceColors(p: Palette): SurfaceColors {
  return {
    lo: p.surfaceLo,
    mid: p.surfaceMid,
    hi: p.surfaceHi,
    pos: p.emerald,
    neg: p.crimson,
    neutral: p.dark ? '#262b35' : '#dcd9d1',
    line: p.dark ? '#d5dbe5' : '#2a2d33',
    cross: p.cyan,
    arb: p.crimson,
    rim: p.dark ? p.cyan : '#ffffff',
    focus: p.amber,
  };
}
