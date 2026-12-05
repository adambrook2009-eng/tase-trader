/**
 * Candle aggregation for the chart. Chart times are "Israel wall-clock seconds" (epoch shifted by
 * the IST/IDT offset), because the chart library renders times in UTC. Daily bars use midnight UTC
 * of the trading date, which is the same wall-clock convention.
 */
import type { Bar, Quote } from '../../shared/types';

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '1D' | '1W';
export const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '1D', '1W'];
export const isIntraday = (tf: Timeframe) => tf !== '1D' && tf !== '1W';

/** Seconds per bar (used to extrapolate drawings beyond the data) */
export const TF_SECONDS: Record<Timeframe, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '1D': 86_400, '1W': 7 * 86_400 };

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Jerusalem',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
});
const offsetCache = new Map<number, number>();

/** IST/IDT offset from UTC in ms at `epochMs` */
export function israelOffsetMs(epochMs: number): number {
  const hour = Math.floor(epochMs / 3_600_000);
  const hit = offsetCache.get(hour);
  if (hit !== undefined) return hit;
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(hour * 3_600_000)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const off = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - hour * 3_600_000;
  offsetCache.set(hour, off);
  return off;
}

/** Epoch ms → chart time (Israel wall-clock seconds) */
export const toChartTime = (epochMs: number) => Math.floor((epochMs + israelOffsetMs(epochMs)) / 1000);

/** Chart bar: same as Bar but `t` is already in chart seconds */
export type ChartBar = Bar;

function merge(into: ChartBar, b: Bar): void {
  into.h = Math.max(into.h, b.h);
  into.l = Math.min(into.l, b.l);
  into.c = b.c;
  into.v += b.v;
}

function bucketize(bars: Bar[], keyOf: (b: Bar) => number): ChartBar[] {
  const out: ChartBar[] = [];
  for (const b of bars) {
    const t = keyOf(b);
    const last = out[out.length - 1];
    if (last && last.t === t) merge(last, b);
    else if (!last || t > last.t) out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}

/** Monday 00:00 (UTC wall clock) of the week containing day-midnight `sec` */
function weekStart(sec: number): number {
  const day = Math.floor(sec / 86_400);
  const weekday = (day + 4) % 7; // 1970-01-01 was a Thursday
  return (day - ((weekday + 6) % 7)) * 86_400;
}

/**
 * Build chart candles for a timeframe from 1-minute and daily bars (both epoch-based), plus the
 * live quote for today's daily candle.
 */
export function buildCandles(tf: Timeframe, intraday: Bar[], daily: Bar[], quote: Quote | undefined, today: string | null): ChartBar[] {
  if (isIntraday(tf)) {
    const size = TF_SECONDS[tf];
    return bucketize(intraday, (b) => {
      const sec = toChartTime(b.t);
      return Math.floor(sec / size) * size;
    });
  }
  const days: Bar[] = daily.map((b) => ({ ...b, t: Math.floor(b.t / 1000) }));
  if (quote && quote.open !== null && today) {
    const [y, m, d] = today.split('-').map(Number) as [number, number, number];
    const t = Date.UTC(y, m - 1, d) / 1000;
    const live = { t, o: quote.open, h: quote.high ?? quote.last, l: quote.low ?? quote.last, c: quote.closingPrice ?? quote.last, v: quote.volume };
    const last = days[days.length - 1];
    if (last && last.t === t) days[days.length - 1] = live;
    else if (!last || t > last.t) days.push(live);
  }
  return tf === '1D' ? days : bucketize(days, (b) => weekStart(b.t));
}

/** Day key of a chart-time candle (for VWAP resets) */
export const chartDay = (b: Bar) => String(Math.floor(b.t / 86_400));
