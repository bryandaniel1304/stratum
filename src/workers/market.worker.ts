/**
 * Market worker: owns the active feed, calibrates the SVI surface, computes
 * dealer positioning and builds the 3D mesh, then posts one frame per tick
 * (4 Hz). Dial shocks, layer and convention changes rebuild the mesh from
 * the last frame immediately, so the surface responds within a frame.
 */
import { DeribitFeed, type DeribitCurrency } from '../feeds/deribit';
import { REGIME_CONVENTION, SyntheticFeed } from '../feeds/synthetic';
import { snapshotFromRows } from '../quant/csv';
import { jumpVariance } from '../quant/heston';
import { computePositioning, type DealerConvention, type PositioningReport } from '../quant/positioning';
import { REGIMES, type RegimeSpec } from '../quant/regimes';
import { fitSurface } from '../quant/surfaceFit';
import { buildSurfaceMesh, type SurfaceLayer, type SurfaceMesh } from '../quant/surfaceMesh';
import { NO_SHOCK, type SurfaceShock } from '../quant/svi';
import type { FeedSource, FeedStatus, FittedSurface, MarketSnapshot, RegimeId, SpeedSetting, TapeTrade } from '../quant/types';
import type { FeedInfo, FramePerf, MarketCommand, MarketEvent, MarketInit } from './protocol';

const TICK_MS = 250;
/** 1x speed = one market minute per real second. */
const MARKET_MS_PER_MS = 60;
const RETRY_MS = 15_000;
const FALLBACK_SPOT: Record<DeribitCurrency, number> = { BTC: 95_000, ETH: 3_400 };
const FALLBACK_IV: Record<DeribitCurrency, number> = { BTC: 0.52, ETH: 0.66 };

let seed = 20_261_215;
let regime: RegimeId = 'calm';
let speed: SpeedSetting = 1;
let convention: DealerConvention = 'classic';
let layer: SurfaceLayer = 'svi';
let shock: SurfaceShock = NO_SHOCK;
let mode: FeedSource = 'synthetic';
let currency: DeribitCurrency = 'BTC';

let synth: SyntheticFeed | null = null;
let deribit: DeribitFeed | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

let snapshot: MarketSnapshot | null = null;
let surface: FittedSurface | null = null;
let positioning: PositioningReport | null = null;
let feed: FeedInfo = { source: 'synthetic', status: 'connecting', message: 'Starting', latencyMs: null, updatedAt: 0 };
let pendingTape: TapeTrade[] = [];
let pendingNotices: string[] = [];
let lastTick = 0;
let loop: ReturnType<typeof setInterval> | null = null;

function post(msg: MarketEvent, transfer: Transferable[] = []): void {
  self.postMessage(msg, { transfer });
}

function meshTransfer(m: SurfaceMesh | null): Transferable[] {
  if (!m) return [];
  return [m.T.buffer, m.F.buffer, m.theta.buffer, m.value.buffer, m.iv.buffer, m.arb.buffer, m.points.buffer];
}

function setFeed(source: FeedSource, status: FeedStatus, message: string, latencyMs: number | null = null): void {
  feed = { source, status, message, latencyMs, updatedAt: Date.now() };
  post({ type: 'feed', feed });
}

/** Calm-carry dynamics rescaled to a crypto-like ATM vol (Deribit fallback). */
function anchoredSpec(atmIv: number): RegimeSpec {
  const base = REGIMES.calm;
  const v = Math.max((atmIv * atmIv) / base.vrp - jumpVariance(base.heston), 0.01);
  const scale = Math.sqrt(v / base.heston.theta);
  return {
    ...base,
    name: 'Anchored fallback',
    r: 0,
    q: 0,
    v0: v,
    drift: 0,
    heston: { ...base.heston, theta: v, xi: base.heston.xi * scale, muJ: base.heston.muJ * scale, sigmaJ: base.heston.sigmaJ * scale },
  };
}

function newSynthetic(): SyntheticFeed {
  return new SyntheticFeed({ regime, seed });
}

/** Fit, position and mesh a new snapshot, then post the frame. */
function publish(next: MarketSnapshot, tape: TapeTrade[], feedMs: number): void {
  const t0 = performance.now();
  const sameUniverse = surface !== null && snapshot !== null && snapshot.source === next.source && snapshot.underlying === next.underlying;
  surface = fitSurface(next, sameUniverse ? surface : null);
  const t1 = performance.now();
  positioning = computePositioning(next, { convention });
  const t2 = performance.now();
  const mesh = buildSurfaceMesh(next, surface, { layer, shock, convention });
  const t3 = performance.now();
  snapshot = next;
  const perf: FramePerf = { feedMs, fitMs: t1 - t0, positioningMs: t2 - t1, meshMs: t3 - t2 };
  feed = { ...feed, updatedAt: Date.now() };
  const notices = pendingNotices;
  pendingNotices = [];
  const allTape = pendingTape.length ? [...pendingTape, ...tape] : tape;
  pendingTape = [];
  post({ type: 'frame', snapshot: next, surface, positioning, mesh, tape: allTape, feed, perf, notices }, meshTransfer(mesh));
}

/** Rebuild only what depends on view parameters. */
function republishView(withPositioning: boolean): void {
  if (!snapshot || !surface) return;
  if (withPositioning) positioning = computePositioning(snapshot, { convention });
  const mesh = buildSurfaceMesh(snapshot, surface, { layer, shock, convention });
  post({ type: 'mesh', mesh, positioning: withPositioning ? positioning : null }, meshTransfer(mesh));
}

function syntheticStep(marketMs: number): void {
  if (!synth) return;
  const a = performance.now();
  const tk = synth.tick(marketMs);
  for (const label of tk.events) pendingNotices.push(`${label}: event fired`);
  publish(tk.snapshot, tk.tape, performance.now() - a);
}

function onTimer(): void {
  const now = performance.now();
  const dt = Math.min(now - lastTick, 1000);
  lastTick = now;
  if (mode === 'synthetic' || (mode === 'deribit' && feed.status === 'fallback')) {
    if (speed > 0) syntheticStep(dt * MARKET_MS_PER_MS * speed);
  }
}

function stopDeribit(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  deribit?.stop();
  deribit = null;
}

/** Starts (or retries) the live feed; a running fallback market keeps going until live data arrives. */
function startDeribit(): void {
  stopDeribit();
  const ccy = currency;
  const d = new DeribitFeed(ccy, {
    onSnapshot: (s) => {
      if (deribit !== d) return;
      // A running synthetic market means this is a recovery from fallback.
      if (synth) pendingNotices.push(`Deribit ${ccy} live data restored`);
      synth = null;
      feed = { ...feed, source: 'deribit', status: 'live' };
      publish(s, [], 0);
    },
    onTrades: (t) => {
      if (deribit !== d || feed.status !== 'live') return;
      post({ type: 'tape', tape: t });
    },
    onStatus: (status, message, latencyMs) => {
      if (deribit !== d) return;
      // While a fallback market runs, keep showing "fallback" until live data arrives.
      if (status === 'connecting' && feed.status === 'fallback') return;
      setFeed('deribit', status, message, latencyMs);
    },
    onFailure: (message, last) => {
      if (deribit !== d) return;
      const spot = last?.spot ?? FALLBACK_SPOT[ccy];
      const iv = last?.atmIv ?? FALLBACK_IV[ccy];
      if (feed.status !== 'fallback') {
        synth = new SyntheticFeed({ regime: 'calm', seed, spot0: spot, spec: anchoredSpec(iv), underlying: ccy, multiplier: 1 });
        pendingNotices.push(`${message}. Switched to a synthetic ${ccy} market.`);
        snapshot = null;
        surface = null;
        syntheticStep(0);
      }
      setFeed('deribit', 'fallback', `${message}. Synthetic ${ccy} market anchored at ${Math.round(spot).toLocaleString('en-US')}, ${Math.round(iv * 100)}% ATM vol. Retrying in 15 s.`);
      deribit = null;
      retryTimer = setTimeout(() => {
        if (mode === 'deribit') startDeribit();
      }, RETRY_MS);
    },
  });
  deribit = d;
  d.start();
}

function setSource(source: 'synthetic' | 'deribit', ccy: DeribitCurrency): void {
  currency = ccy;
  snapshot = null;
  surface = null;
  if (source === 'deribit') {
    mode = 'deribit';
    synth = null;
    feed = { source: 'deribit', status: 'connecting', message: '', latencyMs: null, updatedAt: Date.now() };
    startDeribit();
  } else {
    stopDeribit();
    mode = 'synthetic';
    synth = newSynthetic();
    setFeed('synthetic', speed > 0 ? 'live' : 'paused', 'Synthetic Heston + jump market');
    syntheticStep(0);
  }
}

function handle(cmd: MarketCommand): void {
  switch (cmd.type) {
    case 'init': {
      const i: MarketInit = cmd.init;
      seed = i.seed;
      regime = i.regime;
      speed = i.speed;
      convention = i.convention;
      layer = i.layer;
      currency = i.currency;
      setSource(i.source, i.currency);
      lastTick = performance.now();
      if (!loop) loop = setInterval(onTimer, TICK_MS);
      break;
    }
    case 'setSource':
      setSource(cmd.source, cmd.currency);
      break;
    case 'setRegime':
      regime = cmd.regime;
      convention = REGIME_CONVENTION[cmd.regime];
      if (mode === 'synthetic' && synth) {
        synth.setRegime(cmd.regime);
        pendingNotices.push(`${REGIMES[cmd.regime].name} regime`);
        syntheticStep(0);
      }
      break;
    case 'setSpeed':
      speed = cmd.speed;
      if (mode === 'synthetic') setFeed('synthetic', speed > 0 ? 'live' : 'paused', speed > 0 ? `Synthetic market at ${speed}x` : 'Paused');
      break;
    case 'step':
      if (synth && (mode === 'synthetic' || feed.status === 'fallback')) syntheticStep(60_000);
      break;
    case 'triggerEvent':
      if (synth) {
        const ok = synth.triggerEvent();
        post({ type: 'notice', message: ok ? 'Event brought forward to the next minute' : 'No scheduled event in this regime' });
      }
      break;
    case 'reseed':
      seed = cmd.seed;
      if (mode === 'synthetic') {
        synth = newSynthetic();
        snapshot = null;
        surface = null;
        syntheticStep(0);
      }
      break;
    case 'setConvention':
      convention = cmd.convention;
      republishView(true);
      break;
    case 'setLayer':
      layer = cmd.layer;
      republishView(false);
      break;
    case 'setShock':
      shock = cmd.shock;
      republishView(false);
      break;
    case 'loadCsv': {
      const snap = snapshotFromRows(cmd.rows);
      if (!snap) {
        post({ type: 'error', message: 'The CSV has no usable option chain (need spot, expiry, strike, type and a price or IV).' });
        return;
      }
      stopDeribit();
      synth = null;
      mode = 'csv';
      snapshot = null;
      surface = null;
      setFeed('csv', 'static', `Imported chain: ${cmd.label}`);
      publish(snap, [], 0);
      break;
    }
  }
}

self.onmessage = (e: MessageEvent<MarketCommand>) => {
  try {
    handle(e.data);
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
