/**
 * Tactile feedback: tiny synthesized clicks for detents, presses and toggles
 * (Web Audio, no samples). The context starts on the first user gesture.
 */
export type TickKind = 'detent' | 'fine' | 'press' | 'toggle' | 'limit' | 'error';

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let noise: AudioBuffer | null = null;
let muted = false;
let lastAt = 0;

export function setSoundMuted(m: boolean): void {
  muted = m;
}

function ensure(): AudioContext | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;
  if (!ctx) {
    ctx = new window.AudioContext({ latencyHint: 'interactive' });
    out = ctx.createGain();
    out.gain.value = 0.32;
    out.connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 0.03);
    noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noise.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < len; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      data[i] = (seed / 4294967296) * 2 - 1;
    }
  }
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function blip(c: AudioContext, dest: AudioNode, freq: number, dur: number, gain: number, type: OscillatorType = 'sine'): void {
  const t = c.currentTime;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(freq * 0.6, t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + dur + 0.01);
}

function burst(c: AudioContext, dest: AudioNode, center: number, dur: number, gain: number): void {
  if (!noise) return;
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noise;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = center;
  bp.Q.value = 3.5;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp).connect(g).connect(dest);
  src.start(t);
  src.stop(t + dur + 0.01);
}

export function tick(kind: TickKind = 'detent'): void {
  if (muted) return;
  const now = performance.now();
  // Fast drags cross many detents per frame; one click per 22 ms reads as texture, not buzz.
  if ((kind === 'detent' || kind === 'fine') && now - lastAt < 22) return;
  lastAt = now;
  const c = ensure();
  if (!c || !out) return;
  switch (kind) {
    case 'detent':
      burst(c, out, 3400, 0.012, 0.5);
      blip(c, out, 1900, 0.014, 0.08);
      break;
    case 'fine':
      burst(c, out, 5200, 0.008, 0.28);
      break;
    case 'press':
      burst(c, out, 1400, 0.02, 0.45);
      blip(c, out, 220, 0.05, 0.22, 'triangle');
      break;
    case 'toggle':
      burst(c, out, 2600, 0.015, 0.4);
      blip(c, out, 880, 0.03, 0.1, 'triangle');
      break;
    case 'limit':
      blip(c, out, 140, 0.06, 0.2, 'square');
      break;
    case 'error':
      blip(c, out, 120, 0.12, 0.18, 'sawtooth');
      break;
  }
}
