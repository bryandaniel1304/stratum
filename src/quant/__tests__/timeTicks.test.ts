import { describe, expect, it } from 'vitest';
import { timeTicks } from '../../design/format';

const iso = (ts: number[]): string[] => ts.map((t) => new Date(t).toISOString().slice(0, 10));

describe('timeTicks', () => {
  it('ticks a quarter on month starts', () => {
    expect(iso(timeTicks(Date.UTC(2026, 0, 19, 13), Date.UTC(2026, 3, 19), 3))).toEqual(['2026-02-01', '2026-03-01', '2026-04-01']);
  });

  it('includes an exact month start and steps by half-years over 18 months', () => {
    expect(iso(timeTicks(Date.UTC(2026, 0, 1), Date.UTC(2027, 6, 1), 4))).toEqual(['2026-01-01', '2026-07-01', '2027-01-01', '2027-07-01']);
  });

  it('uses UTC midnights inside the range for short spans', () => {
    const t0 = Date.UTC(2026, 0, 19, 13);
    const t1 = Date.UTC(2026, 1, 2);
    const ts = timeTicks(t0, t1, 3);
    expect(ts.length).toBeGreaterThanOrEqual(2);
    expect(ts.length).toBeLessThanOrEqual(5);
    for (const t of ts) {
      expect(t % 86_400_000).toBe(0);
      expect(t).toBeGreaterThanOrEqual(t0);
      expect(t).toBeLessThanOrEqual(t1);
    }
  });
});
