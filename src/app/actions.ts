import { exampleCsv, parseChainCsv } from '../quant/csv';
import { downloadText, exportAll, importAll } from '../store/exchange';
import { useAlgo } from '../store/algo';
import { useMarket } from '../store/market';
import { useStrategy } from '../store/strategy';
import { toast } from '../store/toasts';

export type FileKind = 'json' | 'csv';

const pickers: Partial<Record<FileKind, () => void>> = {};

export function registerPicker(kind: FileKind, open: (() => void) | null): void {
  if (open) pickers[kind] = open;
  else delete pickers[kind];
}

/** Open the shared file picker (must run inside a user gesture). */
export function pickFile(kind: FileKind): void {
  pickers[kind]?.();
}

export function importChainCsv(text: string, name: string): void {
  const res = parseChainCsv(text);
  if (!res.rows.length) {
    toast(res.warnings[0] ?? `${name} has no option rows`, 'negative');
    return;
  }
  useMarket.getState().loadCsv(res.rows, name);
  const extra = res.warnings.length ? `, ${res.warnings.length} row warnings` : '';
  toast(`Loaded ${res.rows.length.toLocaleString('en-US')} quotes from ${name}${extra}`, res.warnings.length ? 'warning' : 'positive');
}

export async function importWorkspace(text: string, name: string): Promise<void> {
  try {
    const s = await importAll(text);
    await Promise.all([useStrategy.getState().refreshPortfolios(), useAlgo.getState().refreshHistory()]);
    const parts = [`${s.portfolios} portfolios`, `${s.strategies} strategies`, `${s.runs} runs`];
    toast(`Imported ${parts.join(', ')} from ${name}${s.skipped ? ` (${s.skipped} skipped)` : ''}`, s.skipped ? 'warning' : 'positive');
  } catch (e) {
    toast(`Import failed: ${e instanceof Error ? e.message : String(e)}`, 'negative');
  }
}

export async function exportWorkspace(): Promise<void> {
  try {
    const data = await exportAll();
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(JSON.stringify(data, null, 2), `stratum-${stamp}.json`);
    toast(`Exported ${data.portfolios.length} portfolios and ${data.runs.length} runs`, 'positive');
  } catch (e) {
    toast(`Export failed: ${e instanceof Error ? e.message : String(e)}`, 'negative');
  }
}

export function downloadExampleCsv(): void {
  downloadText(exampleCsv(), 'stratum-example-chain.csv', 'text/csv');
}
