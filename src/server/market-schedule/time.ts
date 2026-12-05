/**
 * Time-zone helpers built on Intl only (no tz database dependency).
 * Correctly handles Israel's DST transitions (IST +02:00 / IDT +03:00).
 */

export const TASE_TIMEZONE = 'Asia/Jerusalem';

export interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0 = Sunday
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
}

export function getZonedParts(epochMs: number, tz: string = TASE_TIMEZONE): ZonedParts {
  const out: Partial<ZonedParts> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(epochMs))) {
    switch (p.type) {
      case 'year': out.year = Number(p.value); break;
      case 'month': out.month = Number(p.value); break;
      case 'day': out.day = Number(p.value); break;
      case 'hour': out.hour = Number(p.value) % 24; break;
      case 'minute': out.minute = Number(p.value); break;
      case 'second': out.second = Number(p.value); break;
      case 'weekday': out.weekday = WEEKDAYS[p.value] ?? 0; break;
      default: break;
    }
  }
  return out as ZonedParts;
}

function offsetMs(epochMs: number, tz: string): number {
  const p = getZonedParts(epochMs, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** Convert a wall-clock time in `tz` to an epoch instant. */
export function zonedTimeToEpoch(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tz: string = TASE_TIMEZONE,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const off1 = offsetMs(guess, tz);
  let ts = guess - off1;
  const off2 = offsetMs(ts, tz);
  if (off2 !== off1) ts = guess - off2;
  return ts;
}

/** Parse "YYYY-MM-DD" + "HH:mm[:ss]" in `tz` to epoch ms. */
export function istToEpoch(date: string, time = '00:00', tz: string = TASE_TIMEZONE): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm, ss] = time.split(':').map(Number) as [number, number, number | undefined];
  return zonedTimeToEpoch(y, m, d, hh, mm, ss ?? 0, tz);
}

const pad = (n: number) => String(n).padStart(2, '0');

export function dateKey(p: Pick<ZonedParts, 'year' | 'month' | 'day'>): string {
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function timeString(p: Pick<ZonedParts, 'hour' | 'minute' | 'second'>): string {
  return `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** Add whole days to a YYYY-MM-DD key (pure calendar arithmetic). */
export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dateKey({ year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() });
}

/** Weekday (0=Sun) of a YYYY-MM-DD calendar date. */
export function weekdayOf(key: string): number {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
