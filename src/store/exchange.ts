/** JSON export / import of everything STRATUM keeps in IndexedDB. */
import type { Leg } from '../quant/portfolio';
import { db, safe, type PrefRow, type SavedPortfolio, type SavedRun, type SavedStrategy } from './db';

export interface StratumExport {
  app: 'stratum';
  version: 1;
  exportedAt: string;
  portfolios: SavedPortfolio[];
  strategies: SavedStrategy[];
  runs: SavedRun[];
  prefs: PrefRow[];
}

export async function exportAll(): Promise<StratumExport> {
  const [portfolios, strategies, runs, prefs] = await Promise.all([
    safe(() => db.portfolios.toArray(), [] as SavedPortfolio[]),
    safe(() => db.strategies.toArray(), [] as SavedStrategy[]),
    safe(() => db.runs.toArray(), [] as SavedRun[]),
    safe(() => db.prefs.toArray(), [] as PrefRow[]),
  ]);
  return { app: 'stratum', version: 1, exportedAt: new Date().toISOString(), portfolios, strategies, runs, prefs };
}

export function downloadText(text: string, filename: string, type = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Shape check for a leg read back from storage or an imported file. */
export function isLeg(l: unknown): l is Leg {
  return isObj(l) && isStr(l.id) && isStr(l.expiryId) && isNum(l.expiryMs) && isNum(l.strike) && (l.right === 'C' || l.right === 'P') && isNum(l.qty) && isNum(l.entryPrice) && isNum(l.entryIv) && isNum(l.multiplier);
}

export interface ImportSummary {
  portfolios: number;
  strategies: number;
  runs: number;
  prefs: number;
  skipped: number;
}

/** Validates every record before writing; malformed ones are skipped, never partially written. */
export async function importAll(text: string): Promise<ImportSummary> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not JSON.');
  }
  if (!isObj(raw) || raw.app !== 'stratum' || raw.version !== 1) throw new Error('That file is not a STRATUM export (version 1).');
  let skipped = 0;
  const pick = <T>(list: unknown, ok: (x: unknown) => boolean): T[] => {
    if (!Array.isArray(list)) return [];
    const good = list.filter(ok) as T[];
    skipped += list.length - good.length;
    return good;
  };
  const portfolios = pick<SavedPortfolio>(raw.portfolios, (p) => isObj(p) && isStr(p.id) && isStr(p.name) && isStr(p.underlying) && Array.isArray(p.legs) && p.legs.every(isLeg) && isNum(p.updatedAt));
  const strategies = pick<SavedStrategy>(raw.strategies, (s) => isObj(s) && isStr(s.id) && isStr(s.source) && isObj(s.params) && Object.values(s.params).every(isNum));
  const runs = pick<SavedRun>(raw.runs, (r) => isObj(r) && isStr(r.id) && isNum(r.createdAt) && isObj(r.result) && Array.isArray((r.result as Record<string, unknown>).equity) && isObj(r.config));
  const prefs = pick<PrefRow>(raw.prefs, (p) => isObj(p) && isStr(p.key));
  await db.transaction('rw', [db.portfolios, db.strategies, db.runs, db.prefs], async () => {
    await db.portfolios.bulkPut(portfolios);
    await db.strategies.bulkPut(strategies);
    await db.runs.bulkPut(runs);
    await db.prefs.bulkPut(prefs);
  });
  return { portfolios: portfolios.length, strategies: strategies.length, runs: runs.length, prefs: prefs.length, skipped };
}
