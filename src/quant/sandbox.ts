/**
 * Strategy rule sandbox: static validation + compilation of user-editable
 * `onTick(ctx)` hooks, and schema validation of the actions they return.
 *
 * Layers: (1) comments/strings are stripped and the remaining source is
 * scanned for forbidden identifiers (network, storage, globals, reflection,
 * dynamic code); (2) the hook is compiled in strict mode with those globals
 * shadowed by `undefined`, a seeded `Math.random` and no `Date`; (3) every
 * returned action is schema-checked; (4) the hosting worker strips network /
 * storage globals and can be terminated on a wall-clock budget.
 * This keeps strategies deterministic and side-effect free; it is a guard
 * rail for your own code, not a boundary against hostile code.
 */
import type { OptionRight } from './bsm';

export interface StrategyOrder {
  expiry: string;
  strike: number;
  right: OptionRight;
  qty: number;
  tag?: string;
}

export interface StrategyAction {
  orders?: StrategyOrder[];
  close?: string[] | 'all';
  hedgeTo?: number | null;
  reason?: string;
}

export interface StrategyPosition {
  tag: string;
  expiry: string;
  expiryMs: number;
  dte: number;
  strike: number;
  right: OptionRight;
  qty: number;
  entry: number;
  mark: number;
  iv: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  pnl: number;
}

export interface StrategyQuote {
  bid: number;
  ask: number;
  mid: number;
  iv: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
}

export interface StrategyContext {
  step: number;
  time: number;
  spot: number;
  isOpen: boolean;
  isClose: boolean;
  weekday: number;
  multiplier: number;
  params: Readonly<Record<string, number>>;
  state: Record<string, unknown>;
  positions: readonly StrategyPosition[];
  portfolio: { delta: number; gamma: number; vega: number; theta: number; equity: number; cash: number; shares: number; margin: number };
  expiries: () => { id: string; dte: number; T: number }[];
  expiry: (dte: number, minDte?: number) => string | null;
  zeroDte: () => string | null;
  atm: (expiry: string) => number;
  strike: (expiry: string, target: number) => number;
  strikeForDelta: (expiry: string, right: OptionRight, delta: number) => number;
  quote: (expiry: string, strike: number, right: OptionRight) => StrategyQuote | null;
  atmIv: (expiry: string) => number;
  rr25: (expiry: string) => number;
  realizedVol: (steps: number) => number;
  history: (n: number) => number[];
  byTag: (tag: string) => StrategyPosition[];
  log: (...args: unknown[]) => void;
}

export type StrategyFn = (ctx: StrategyContext) => unknown;

const FORBIDDEN = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'importScripts',
  'postMessage',
  'self',
  'globalThis',
  'window',
  'document',
  'indexedDB',
  'caches',
  'localStorage',
  'sessionStorage',
  'navigator',
  'location',
  'eval',
  'Function',
  'constructor',
  '__proto__',
  'prototype',
  'Reflect',
  'Proxy',
  'import',
  'require',
  'process',
  'Worker',
  'SharedArrayBuffer',
  'Atomics',
  'setTimeout',
  'setInterval',
  'queueMicrotask',
  'WebAssembly',
  'Date',
  'performance',
  'crypto',
  'with',
];

// Reserved words and `eval` (illegal as a strict-mode parameter) are blocked statically instead.
const SHADOWED = FORBIDDEN.filter((n) => !['constructor', '__proto__', 'prototype', 'import', 'with', 'eval'].includes(n));

export interface ValidationIssue {
  message: string;
  line: number | null;
}

/** Removes comments and string/template literal bodies (keeps line structure). */
export function stripLiterals(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
    } else if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out += q;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        else if (src[i] === '\n') out += '\n';
        i++;
      }
      out += q;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function validateSource(src: string): ValidationIssue | null {
  if (src.length > 40_000) return { message: 'Strategy source is longer than 40,000 characters.', line: null };
  const code = stripLiterals(src);
  const lines = code.split('\n');
  for (let li = 0; li < lines.length; li++) {
    for (const word of FORBIDDEN) {
      const re = new RegExp(`(^|[^A-Za-z0-9_$.])${word.replace(/\$/g, '\\$')}(?![A-Za-z0-9_$])|\\.${word}(?![A-Za-z0-9_$])`);
      if (re.test(lines[li])) {
        return { message: `“${word}” is not available inside a strategy hook.`, line: li + 1 };
      }
    }
  }
  if (!/function\s+onTick\s*\(/.test(code)) return { message: 'Define a function named onTick(ctx).', line: null };
  return null;
}

export type CompileResult = { ok: true; fn: StrategyFn } | { ok: false; error: ValidationIssue };

/** Compiles a validated hook. `random` replaces Math.random for determinism. */
export function compileStrategy(src: string, random: () => number): CompileResult {
  const issue = validateSource(src);
  if (issue) return { ok: false, error: issue };
  const safeMath: Record<string, unknown> = {};
  for (const k of Object.getOwnPropertyNames(Math)) safeMath[k] = (Math as unknown as Record<string, unknown>)[k];
  safeMath.random = random;
  Object.freeze(safeMath);
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const factory = new Function(
      'Math',
      ...SHADOWED,
      `"use strict";\n${src}\n;return typeof onTick === "function" ? onTick : null;`,
    ) as (...args: unknown[]) => StrategyFn | null;
    const fn = factory(safeMath, ...SHADOWED.map(() => undefined));
    if (!fn) return { ok: false, error: { message: 'onTick is not a function.', line: null } };
    return { ok: true, fn };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: { message: `Syntax error: ${msg}`, line: null } };
  }
}

const isFiniteNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Validates and normalises a returned action. Throws with a readable message on schema errors. */
export function normaliseAction(raw: unknown, listedExpiries: ReadonlySet<string>): StrategyAction {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('onTick must return an object (or nothing).');
  const a = raw as Record<string, unknown>;
  const out: StrategyAction = {};
  if (a.orders !== undefined) {
    if (!Array.isArray(a.orders)) throw new Error('orders must be an array.');
    if (a.orders.length > 24) throw new Error('At most 24 orders per tick.');
    out.orders = a.orders.map((o: unknown, i: number) => {
      if (!o || typeof o !== 'object') throw new Error(`orders[${i}] must be an object.`);
      const r = o as Record<string, unknown>;
      if (typeof r.expiry !== 'string' || !listedExpiries.has(r.expiry)) throw new Error(`orders[${i}].expiry is not a listed expiry.`);
      if (!isFiniteNum(r.strike) || r.strike <= 0) throw new Error(`orders[${i}].strike must be a positive number.`);
      if (r.right !== 'C' && r.right !== 'P') throw new Error(`orders[${i}].right must be "C" or "P".`);
      if (!isFiniteNum(r.qty) || !Number.isInteger(r.qty) || r.qty === 0 || Math.abs(r.qty) > 1000) {
        throw new Error(`orders[${i}].qty must be a non-zero integer within ±1000.`);
      }
      const tag = r.tag === undefined ? 'default' : String(r.tag).slice(0, 32);
      return { expiry: r.expiry, strike: r.strike, right: r.right, qty: r.qty, tag };
    });
  }
  if (a.close !== undefined) {
    if (a.close === 'all') out.close = 'all';
    else if (Array.isArray(a.close) && a.close.every((t) => typeof t === 'string')) out.close = a.close as string[];
    else throw new Error('close must be "all" or an array of tags.');
  }
  if (a.hedgeTo !== undefined && a.hedgeTo !== null) {
    if (!isFiniteNum(a.hedgeTo)) throw new Error('hedgeTo must be a finite number or null.');
    out.hedgeTo = a.hedgeTo;
  }
  if (a.reason !== undefined) out.reason = String(a.reason).slice(0, 120);
  return out;
}
