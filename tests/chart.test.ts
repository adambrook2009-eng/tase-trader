import { describe, expect, it } from 'vitest';
import type { Bar, Quote } from '../src/shared/types';
import { buildCandles, israelOffsetMs, toChartTime } from '../src/web/lib/bars';
import { distToSegment, extendLine } from '../src/web/components/chart/drawings';
import { DEFAULT_INSTRUMENTS } from '../src/server/market-stream/instruments';
import { bollinger, ema, heikinAshi, macd, rsi, sma, vwap } from '../src/web/lib/indicators';

const close = (xs: (number | null)[], ys: number[]) => xs.forEach((x, i) => expect(x).toBeCloseTo(ys[i]!, 9));

describe('indicators', () => {
  it('SMA / EMA', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2)).toEqual([null, null]);
    close(e.slice(2), [2, 3, 4]); // seeded with SMA(1,2,3)=2, k=0.5
  });

  it('Bollinger bands are symmetric around the SMA', () => {
    const v = [10, 11, 12, 11, 10, 9, 10, 11];
    const bb = bollinger(v, 4, 2);
    for (let i = 3; i < v.length; i++) {
      expect(bb.upper[i]! - bb.mid[i]!).toBeCloseTo(bb.mid[i]! - bb.lower[i]!, 9);
      expect(bb.upper[i]!).toBeGreaterThan(bb.mid[i]!);
    }
    expect(bb.mid[2]).toBeNull();
  });

  it('RSI: 100 on a rising series, 0 on a falling one, bounded', () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(rsi(up, 14)[29]).toBe(100);
    const down = up.slice().reverse();
    expect(rsi(down, 14)[29]).toBeCloseTo(0, 9);
    const zig = Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i) * 5);
    for (const x of rsi(zig, 14)) if (x !== null) expect(x).toBeGreaterThanOrEqual(0), expect(x).toBeLessThanOrEqual(100);
    expect(rsi(zig, 14)[13]).toBeNull();
  });

  it('MACD histogram = MACD − signal', () => {
    const v = Array.from({ length: 80 }, (_, i) => 50 + i * 0.3 + Math.sin(i / 3) * 2);
    const m = macd(v);
    expect(m.macd[24]).toBeNull();
    expect(m.macd[25]).not.toBeNull();
    expect(m.signal[25 + 7]).toBeNull();
    expect(m.signal[25 + 8]).not.toBeNull();
    for (let i = 0; i < v.length; i++) if (m.hist[i] !== null) expect(m.hist[i]).toBeCloseTo(m.macd[i]! - m.signal[i]!, 9);
  });

  it('VWAP resets each day', () => {
    const bars: Bar[] = [
      { t: 0, o: 10, h: 10, l: 10, c: 10, v: 100 },
      { t: 60, o: 20, h: 20, l: 20, c: 20, v: 300 },
      { t: 86_400, o: 50, h: 50, l: 50, c: 50, v: 1 },
    ];
    expect(vwap(bars, (b) => String(Math.floor(b.t / 86_400)))).toEqual([10, 17.5, 50]);
  });

  it('Heikin-Ashi', () => {
    const ha = heikinAshi([
      { t: 1, o: 10, h: 12, l: 9, c: 11, v: 1 },
      { t: 2, o: 11, h: 13, l: 10, c: 12, v: 1 },
    ]);
    expect(ha[0]!.c).toBe(10.5);
    expect(ha[0]!.o).toBe(10.5);
    expect(ha[1]!.o).toBe(10.5);
    expect(ha[1]!.c).toBe(11.5);
    expect(ha[1]!.h).toBe(13);
  });
});

describe('instrument universe', () => {
  it('models all 35 TA-35 members (weights ≈ 100%) and the TA-90 stocks', () => {
    const ta35 = DEFAULT_INSTRUMENTS.filter((i) => i.indices.includes('TA-35'));
    expect(ta35).toHaveLength(35);
    expect(ta35.reduce((a, i) => a + i.indexWeight, 0)).toBeCloseTo(100, 0);
    const ta90 = DEFAULT_INSTRUMENTS.filter((i) => i.indices.includes('TA-90'));
    expect(ta90.length).toBeGreaterThanOrEqual(60);
    expect(ta90.every((i) => i.volatilityClass === 'TA90' && i.tradingGroup === 'A' && (i.marketCapB ?? 0) > 0)).toBe(true);
    expect(new Set(DEFAULT_INSTRUMENTS.map((i) => i.symbol)).size).toBe(DEFAULT_INSTRUMENTS.length);
  });
});

describe('candles', () => {
  const at = (iso: string) => Date.parse(iso);
  const m = (iso: string, o: number, c: number, v = 10): Bar => ({ t: at(iso), o, h: Math.max(o, c), l: Math.min(o, c), c, v });

  it('chart time is Israel wall clock (IST winter, IDT summer)', () => {
    expect(israelOffsetMs(at('2026-12-04T08:00:00Z'))).toBe(2 * 3_600_000);
    expect(israelOffsetMs(at('2026-07-01T08:00:00Z'))).toBe(3 * 3_600_000);
    expect(toChartTime(at('2026-12-04T08:00:00Z'))).toBe(Date.parse('2026-12-04T10:00:00Z') / 1000);
  });

  it('aggregates 1-minute bars into 5-minute candles', () => {
    const bars = [m('2026-12-04T08:00:00Z', 10, 11, 5), m('2026-12-04T08:01:00Z', 11, 9, 7), m('2026-12-04T08:04:00Z', 9, 10, 1), m('2026-12-04T08:05:00Z', 10, 12, 2)];
    const c = buildCandles('5m', bars, [], undefined, null);
    expect(c).toHaveLength(2);
    expect(c[0]).toEqual({ t: Date.parse('2026-12-04T10:00:00Z') / 1000, o: 10, h: 11, l: 9, c: 10, v: 13 });
    expect(c[1]!.o).toBe(10);
  });

  it('daily: appends the live candle from the quote; weekly buckets by Monday', () => {
    const daily: Bar[] = [
      { t: Date.UTC(2026, 10, 30), o: 1, h: 2, l: 1, c: 2, v: 1 }, // Mon 30 Nov
      { t: Date.UTC(2026, 11, 1), o: 2, h: 3, l: 2, c: 3, v: 1 },
      { t: Date.UTC(2026, 11, 3), o: 3, h: 4, l: 3, c: 4, v: 1 }, // Thu
    ];
    const quote = { open: 4, high: 6, low: 3.5, last: 5, closingPrice: null, volume: 9 } as unknown as Quote;
    const d = buildCandles('1D', [], daily, quote, '2026-12-07'); // Monday 7 Dec (TASE trades Mon–Fri since 2026)
    expect(d).toHaveLength(4);
    expect(d[3]).toEqual({ t: Date.UTC(2026, 11, 7) / 1000, o: 4, h: 6, l: 3.5, c: 5, v: 9 });
    const w = buildCandles('1W', [], daily, quote, '2026-12-07');
    expect(w).toHaveLength(2);
    expect(w[0]).toEqual({ t: Date.UTC(2026, 10, 30) / 1000, o: 1, h: 4, l: 1, c: 4, v: 3 });
    expect(w[1]!.o).toBe(4);
  });

  it('extendLine pushes a ray past the plot edges', () => {
    const r = extendLine({ x: 10, y: 10 }, { x: 20, y: 20 }, 100, 100, false);
    expect(r.a).toEqual({ x: 10, y: 10 });
    expect(r.b.x).toBeGreaterThan(100);
    const e = extendLine({ x: 10, y: 10 }, { x: 20, y: 20 }, 100, 100, true);
    expect(e.a.x).toBeLessThan(0);
  });

  it('distToSegment (hit testing)', () => {
    expect(distToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
    expect(distToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
    expect(distToSegment({ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBeCloseTo(Math.SQRT2, 9);
  });
});
