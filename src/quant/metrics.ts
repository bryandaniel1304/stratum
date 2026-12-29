/** Performance statistics for equity curves and trade logs. */
import { TRADING_DAYS } from './math';
import { MS_PER_DAY, MS_PER_YEAR } from './types';

export interface PerfMetrics {
  startEquity: number;
  endEquity: number;
  totalReturn: number;
  cagr: number;
  volAnnual: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  winRate: number;
  profitFactor: number;
  trades: number;
  avgTrade: number;
  maxMarginUtil: number;
}

/** Drawdown from running peak, as a fraction (≤ 0). */
export function drawdownSeries(equity: ArrayLike<number>): number[] {
  const out: number[] = Array.from({ length: equity.length }, () => 0);
  let peak = -Infinity;
  for (let i = 0; i < equity.length; i++) {
    peak = Math.max(peak, equity[i]);
    out[i] = peak > 0 ? equity[i] / peak - 1 : 0;
  }
  return out;
}

/** End-of-day equity values (last observation of each UTC day). */
export function dailyCloses(times: ArrayLike<number>, equity: ArrayLike<number>): number[] {
  const out: number[] = [];
  let day = -1;
  for (let i = 0; i < times.length; i++) {
    const d = Math.floor(times[i] / MS_PER_DAY);
    if (d !== day) {
      out.push(equity[i]);
      day = d;
    } else out[out.length - 1] = equity[i];
  }
  return out;
}

export function computeMetrics(
  times: ArrayLike<number>,
  equity: ArrayLike<number>,
  tradePnls: readonly number[],
  marginUtil: ArrayLike<number>,
  startEquity?: number,
): PerfMetrics {
  const n = equity.length;
  const start = startEquity ?? (n ? equity[0] : 0);
  const end = n ? equity[n - 1] : 0;
  const closes = dailyCloses(times, equity);
  if (startEquity !== undefined && closes.length) closes.unshift(startEquity);
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) if (closes[i - 1] > 0) rets.push(closes[i] / closes[i - 1] - 1);
  const m = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  let v = 0;
  let dn = 0;
  for (const r of rets) {
    v += (r - m) ** 2;
    if (r < 0) dn += r * r;
  }
  const sd = rets.length > 1 ? Math.sqrt(v / (rets.length - 1)) : 0;
  const dsd = rets.length > 0 ? Math.sqrt(dn / rets.length) : 0;
  const years = n > 1 ? Math.max((times[n - 1] - times[0]) / MS_PER_YEAR, 1 / 365) : 1;
  const totalReturn = start > 0 ? end / start - 1 : 0;
  const cagr = start > 0 && end > 0 ? Math.pow(end / start, 1 / years) - 1 : -1;
  const dd = drawdownSeries(equity);
  let maxDdPct = 0;
  let maxDd = 0;
  let peak = -Infinity;
  for (let i = 0; i < n; i++) {
    peak = Math.max(peak, equity[i]);
    maxDd = Math.min(maxDd, equity[i] - peak);
    maxDdPct = Math.min(maxDdPct, dd[i]);
  }
  const wins = tradePnls.filter((p) => p > 0);
  const losses = tradePnls.filter((p) => p < 0);
  const gp = wins.reduce((a, b) => a + b, 0);
  const gl = -losses.reduce((a, b) => a + b, 0);
  let mu = 0;
  for (let i = 0; i < marginUtil.length; i++) mu = Math.max(mu, marginUtil[i]);
  return {
    startEquity: start,
    endEquity: end,
    totalReturn,
    cagr,
    volAnnual: sd * Math.sqrt(TRADING_DAYS),
    sharpe: sd > 0 ? (m / sd) * Math.sqrt(TRADING_DAYS) : 0,
    sortino: dsd > 0 ? (m / dsd) * Math.sqrt(TRADING_DAYS) : 0,
    calmar: maxDdPct < 0 ? cagr / Math.abs(maxDdPct) : 0,
    maxDrawdown: maxDd,
    maxDrawdownPct: maxDdPct,
    winRate: tradePnls.length ? wins.length / tradePnls.length : 0,
    profitFactor: gl > 0 ? gp / gl : gp > 0 ? Infinity : 0,
    trades: tradePnls.length,
    avgTrade: tradePnls.length ? tradePnls.reduce((a, b) => a + b, 0) / tradePnls.length : 0,
    maxMarginUtil: mu,
  };
}
