import { ChevronDown, Command, Moon, Pause, Play, Search, StepForward, Sun, Volume2, VolumeX, Zap } from 'lucide-react';
import { useRef, useState } from 'react';
import { atmIvAt, usePosition } from '../app/derive';
import { tick } from '../audio/tactileSound';
import { num, smoney, spot as fmtSpot, utcClock, vol } from '../design/format';
import { REGIMES } from '../quant/regimes';
import type { FeedStatus, SpeedSetting } from '../quant/types';
import { useMarket } from '../store/market';
import { useUi } from '../store/ui';
import { Brand } from './Brand';
import { MarketMenu } from './MarketMenu';
import { Odometer } from './Odometer';
import { Popover } from './Popover';
import { Segmented } from './Segmented';

const STATUS: Record<FeedStatus, { color: string; text: string; pulse: boolean }> = {
  live: { color: 'var(--emerald)', text: 'Live', pulse: true },
  connecting: { color: 'var(--amber)', text: 'Connecting', pulse: true },
  paused: { color: 'var(--ink-3)', text: 'Paused', pulse: false },
  fallback: { color: 'var(--amber)', text: 'Fallback', pulse: false },
  offline: { color: 'var(--crimson)', text: 'Offline', pulse: false },
  static: { color: 'var(--cyan)', text: 'Static', pulse: false },
};

function Readout({ label, children, className = '' }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex shrink-0 flex-col leading-none ${className}`}>
      <span className="label mb-1 whitespace-nowrap">{label}</span>
      <span className="text-[15px] leading-5">{children}</span>
    </div>
  );
}

function Transport() {
  const speed = useMarket((s) => s.speed);
  const resume = useMarket((s) => s.resumeSpeed);
  const source = useMarket((s) => s.source);
  const regime = useMarket((s) => s.regime);
  const m = useMarket.getState();
  const paused = speed === 0;
  const event = source === 'synthetic' ? REGIMES[regime].event : null;
  if (source === 'csv') return null;
  return (
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        className="btn icon-btn"
        aria-label={paused ? 'Resume feed' : 'Pause feed'}
        title={paused ? 'Resume (Space)' : 'Pause (Space)'}
        onClick={() => {
          tick('press');
          m.togglePause();
        }}
      >
        {paused ? <Play size={15} /> : <Pause size={15} />}
      </button>
      {source === 'synthetic' && (
        <Segmented<Exclude<SpeedSetting, 0>>
          size="sm"
          label="Simulation speed"
          className="max-md:hidden"
          value={paused ? resume : (speed as Exclude<SpeedSetting, 0>)}
          options={[
            { value: 1, label: '1×', title: '1 market minute per second' },
            { value: 5, label: '5×' },
            { value: 20, label: '20×' },
          ]}
          onChange={(v) => m.setSpeed(v)}
        />
      )}
      {paused && (
        <button type="button" className="btn icon-btn" aria-label="Advance one tick" title="Advance one tick" onClick={() => m.stepOnce()}>
          <StepForward size={15} />
        </button>
      )}
      {event && (
        <button type="button" className="btn max-lg:hidden" onClick={() => m.triggerEvent()} title={`Fire the ${event.label} jump now`}>
          <Zap size={14} className="text-amber" />
          {event.label}
        </button>
      )}
    </div>
  );
}

export function TopBar() {
  const snapshot = useMarket((s) => s.snapshot);
  const feed = useMarket((s) => s.feed);
  const source = useMarket((s) => s.source);
  const currency = useMarket((s) => s.currency);
  const regime = useMarket((s) => s.regime);
  const theme = useUi((s) => s.theme);
  const muted = useUi((s) => s.muted);
  const { greeks } = usePosition();
  const [menu, setMenu] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  const status = STATUS[feed.status];
  const iv30 = snapshot ? atmIvAt(snapshot, 30) : Number.NaN;
  const sourceText =
    source === 'synthetic' ? REGIMES[regime].name : source === 'deribit' ? (feed.status === 'live' && feed.latencyMs !== null ? `Deribit ${currency} ${Math.round(feed.latencyMs)} ms` : `Deribit ${currency}`) : 'Imported chain';

  return (
    <header className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-line px-3 sm:gap-4 sm:px-4">
      <Brand />
      <div className="relative">
        <button
          ref={pill}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={menu}
          title={feed.message}
          onClick={() => setMenu((o) => !o)}
          className="flex h-9 items-center gap-2 rounded-[8px] border border-line bg-raise px-2.5 text-[13px] transition-colors hover:border-line-2"
        >
          <span className={`h-2 w-2 rounded-full ${status.pulse ? 'pulse-dot' : ''}`} style={{ background: status.color }} />
          <span className="font-medium text-ink">{snapshot?.underlying ?? '—'}</span>
          <span className="h-3.5 w-px bg-line-2 max-lg:hidden" />
          <span className="max-w-[180px] truncate text-ink-2 max-lg:hidden">{sourceText}</span>
          <span className="sr-only">Feed {status.text}</span>
          <ChevronDown size={14} className="text-ink-3" />
        </button>
        <Popover open={menu} onClose={() => setMenu(false)} anchor={pill} label="Market feed" className="top-[calc(100%+8px)] left-0">
          <MarketMenu onDone={() => setMenu(false)} />
        </Popover>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-6 overflow-hidden">
        <Readout label="Spot">
          <Odometer value={snapshot?.spot ?? 0} format={(v) => (snapshot ? fmtSpot(v) : '—')} style={{ color: 'var(--cyan)' }} />
        </Readout>
        <Readout label="ATM 30d" className="max-sm:hidden">
          <Odometer value={iv30} format={(v) => vol(v, 2)} style={{ color: 'var(--amber)' }} />
        </Readout>
        <Readout label="Realised" className="max-lg:hidden">
          <Odometer value={snapshot?.realizedVol ?? 0} format={(v) => vol(v, 1)} />
        </Readout>
        {greeks && (
          <Readout label="Position P&L" className="max-md:hidden">
            <Odometer value={greeks.pnl} format={(v) => smoney(v, 0)} style={{ color: greeks.pnl >= 0 ? 'var(--emerald)' : 'var(--crimson)' }} />
          </Readout>
        )}
        {greeks && (
          <Readout label="Net Δ" className="max-xl:hidden">
            <Odometer value={greeks.delta} format={(v) => num(v, 0)} />
          </Readout>
        )}
      </div>

      <Transport />

      <div className="flex flex-col items-end leading-none max-lg:hidden">
        <span className="num text-[13px] text-ink">{snapshot ? utcClock(snapshot.t) : '--:--:--'}</span>
        <span className="label mt-1">{snapshot ? (snapshot.sessionOpen ? new Date(snapshot.t).toISOString().slice(0, 10) : 'Session closed') : 'Waiting for data'}</span>
      </div>

      <div className="flex items-center gap-1">
        <button type="button" className="btn btn-ghost h-9 gap-2 px-2.5 max-sm:h-11 max-sm:w-11 max-sm:px-0" onClick={() => useUi.getState().setPaletteOpen(true)} aria-label="Open command palette">
          <Command size={14} className="max-sm:hidden" />
          <Search size={17} className="sm:hidden" />
          <span className="kbd max-sm:hidden">K</span>
        </button>
        {/* On phones theme and sound live in the command palette to keep the bar to one row. */}
        <button
          type="button"
          className="btn btn-ghost icon-btn max-sm:hidden"
          aria-label={theme === 'obsidian' ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={() => {
            tick('toggle');
            useUi.getState().toggleTheme();
          }}
        >
          {theme === 'obsidian' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
        <button type="button" className="btn btn-ghost icon-btn max-sm:hidden" aria-label={muted ? 'Unmute control sounds' : 'Mute control sounds'} aria-pressed={muted} onClick={() => useUi.getState().setMuted(!muted)}>
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
      </div>
    </header>
  );
}
