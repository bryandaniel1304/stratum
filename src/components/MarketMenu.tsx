import { Check, Download, FileUp, Shuffle, Zap } from 'lucide-react';
import { downloadExampleCsv, pickFile } from '../app/actions';
import { tick } from '../audio/tactileSound';
import { REGIME_ORDER, REGIMES } from '../quant/regimes';
import type { RegimeId } from '../quant/types';
import { useMarket } from '../store/market';

function Choice({ label, detail, active, onSelect }: { label: string; detail: string; active: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={() => {
        tick('detent');
        onSelect();
      }}
      className={`flex w-full items-start gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors hover:bg-raise ${active ? 'bg-raise' : ''}`}
    >
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${active ? 'border-cyan bg-cyan/15 text-cyan' : 'border-line-2'}`}>{active && <Check size={11} strokeWidth={3} />}</span>
      <span className="min-w-0">
        <span className="block text-[13px] font-medium text-ink">{label}</span>
        <span className="block text-[12px] leading-4 text-ink-3">{detail}</span>
      </span>
    </button>
  );
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 90_000_000) + 10_000_000;
}

/** Feed source, synthetic regime and session controls. */
export function MarketMenu({ onDone }: { onDone: () => void }) {
  const source = useMarket((s) => s.source);
  const currency = useMarket((s) => s.currency);
  const regime = useMarket((s) => s.regime);
  const seed = useMarket((s) => s.seed);
  const m = useMarket.getState();
  const event = source === 'synthetic' ? REGIMES[regime].event : null;
  const chooseRegime = (id: RegimeId): void => {
    if (source !== 'synthetic') m.setSource('synthetic');
    m.setRegime(id);
  };
  return (
    <div className="max-h-[min(640px,calc(100dvh-90px))] w-[min(400px,calc(100vw-24px))] overflow-y-auto p-2">
      <div className="label px-2.5 pt-1.5 pb-1">Feed</div>
      <div role="radiogroup" aria-label="Feed source">
        <Choice label="Synthetic market" detail="Heston with Merton jumps, full multi-expiry chain, works offline" active={source === 'synthetic'} onSelect={() => m.setSource('synthetic')} />
        <Choice label="Deribit BTC" detail="Public WebSocket: mark IV, Greeks, open interest" active={source === 'deribit' && currency === 'BTC'} onSelect={() => m.setSource('deribit', 'BTC')} />
        <Choice label="Deribit ETH" detail="Public WebSocket: mark IV, Greeks, open interest" active={source === 'deribit' && currency === 'ETH'} onSelect={() => m.setSource('deribit', 'ETH')} />
        <Choice label="Imported chain" detail="A CSV snapshot you load; the clock stays still" active={source === 'csv'} onSelect={() => pickFile('csv')} />
      </div>
      <div className="flex flex-wrap gap-2 px-2.5 py-2">
        <button
          type="button"
          className="btn"
          onClick={() => {
            pickFile('csv');
            onDone();
          }}
        >
          <FileUp size={14} /> Import chain CSV
        </button>
        <button type="button" className="btn btn-ghost" onClick={downloadExampleCsv}>
          <Download size={14} /> Example file
        </button>
      </div>
      <div className="mx-2.5 my-1 h-px bg-line" />
      <div className="label px-2.5 pt-1.5 pb-1">Synthetic regime</div>
      <div role="radiogroup" aria-label="Synthetic regime">
        {REGIME_ORDER.map((id) => (
          <Choice key={id} label={REGIMES[id].name} detail={REGIMES[id].blurb} active={source === 'synthetic' && regime === id} onSelect={() => chooseRegime(id)} />
        ))}
      </div>
      <div className="mx-2.5 my-1 h-px bg-line" />
      <div className="flex flex-wrap items-center gap-2 px-2.5 py-2">
        <span className="label">
          Seed <span className="num text-ink-2">{seed}</span>
        </span>
        <button type="button" className="btn btn-ghost ml-auto" onClick={() => m.reseed(randomSeed())}>
          <Shuffle size={14} /> New seed
        </button>
        {event && (
          <button
            type="button"
            className="btn"
            onClick={() => {
              m.triggerEvent();
              onDone();
            }}
          >
            <Zap size={14} className="text-amber" /> Trigger {event.label}
          </button>
        )}
      </div>
    </div>
  );
}
