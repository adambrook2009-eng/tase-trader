/**
 * TASE trading calendar: weekends, Jewish/Israeli holidays and half-days (e.g. Chol HaMoed).
 *
 * Holidays are derived from the Hebrew calendar via Intl ('en-u-ca-hebrew'), so the
 * calendar works for any year without a hard-coded table. The rule set approximates TASE
 * practice and MUST be verified against the official TASE annual calendar — any day can be
 * overridden or added via `HOLIDAY_CALENDAR_FILE` (see .env.example).
 */
import type { DayType } from '../../shared/types';
import { addDays, weekdayOf } from './time';

export type CalendarEntryType = 'CLOSED' | 'HALF_DAY' | 'FULL_DAY';

export interface CalendarEntry {
  date: string; // YYYY-MM-DD (IST)
  type: CalendarEntryType;
  name: string;
}

interface HebrewDate {
  day: number;
  month: string; // 'Tishri', 'Nisan', 'Adar', 'Adar II', ...
}

const hebrewFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', {
  timeZone: 'UTC',
  month: 'long',
  day: 'numeric',
});

function toHebrew(key: string): HebrewDate {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number];
  let day = 0;
  let month = '';
  for (const p of hebrewFmt.formatToParts(new Date(Date.UTC(y, m - 1, d, 12)))) {
    if (p.type === 'day') day = Number(p.value);
    if (p.type === 'month') month = p.value;
  }
  return { day, month };
}

type Rule = { month: string | string[]; day: number; type: CalendarEntryType; name: string };

/** Fixed Hebrew-date rules (approximation of TASE closures; verify yearly). */
const HEBREW_RULES: Rule[] = [
  { month: 'Elul', day: 29, type: 'CLOSED', name: 'Erev Rosh Hashana' },
  { month: 'Tishri', day: 1, type: 'CLOSED', name: 'Rosh Hashana' },
  { month: 'Tishri', day: 2, type: 'CLOSED', name: 'Rosh Hashana II' },
  { month: 'Tishri', day: 9, type: 'CLOSED', name: 'Erev Yom Kippur' },
  { month: 'Tishri', day: 10, type: 'CLOSED', name: 'Yom Kippur' },
  { month: 'Tishri', day: 14, type: 'CLOSED', name: 'Erev Sukkot' },
  { month: 'Tishri', day: 15, type: 'CLOSED', name: 'Sukkot' },
  ...[16, 17, 18, 19, 20].map<Rule>((day) => ({ month: 'Tishri', day, type: 'HALF_DAY', name: 'Chol HaMoed Sukkot' })),
  { month: 'Tishri', day: 21, type: 'CLOSED', name: 'Hoshana Raba / Erev Simchat Torah' },
  { month: 'Tishri', day: 22, type: 'CLOSED', name: 'Simchat Torah' },
  // Purim falls in Adar (regular year) or Adar II (leap year)
  { month: ['Adar', 'Adar II'], day: 14, type: 'CLOSED', name: 'Purim' },
  { month: 'Nisan', day: 14, type: 'CLOSED', name: 'Erev Pesach' },
  { month: 'Nisan', day: 15, type: 'CLOSED', name: 'Pesach' },
  ...[16, 17, 18, 19].map<Rule>((day) => ({ month: 'Nisan', day, type: 'HALF_DAY', name: 'Chol HaMoed Pesach' })),
  { month: 'Nisan', day: 20, type: 'CLOSED', name: 'Erev Shvi\'i shel Pesach' },
  { month: 'Nisan', day: 21, type: 'CLOSED', name: 'Shvi\'i shel Pesach' },
  { month: 'Sivan', day: 5, type: 'CLOSED', name: 'Erev Shavuot' },
  { month: 'Sivan', day: 6, type: 'CLOSED', name: 'Shavuot' },
  { month: 'Av', day: 9, type: 'CLOSED', name: 'Tisha B\'Av' },
];

/**
 * Generate the TASE holiday calendar for a Gregorian year.
 * Includes Yom Ha'atzmaut with the statutory Friday/Saturday/Monday shift rules.
 */
export function generateTaseHolidays(year: number): CalendarEntry[] {
  const out: CalendarEntry[] = [];
  let key = `${year}-01-01`;
  const end = `${year + 1}-01-01`;
  while (key < end) {
    const h = toHebrew(key);
    for (const r of HEBREW_RULES) {
      const months = Array.isArray(r.month) ? r.month : [r.month];
      if (r.day === h.day && months.includes(h.month)) out.push({ date: key, type: r.type, name: r.name });
    }
    // Yom Ha'atzmaut: 5 Iyar, moved to Thursday if Fri/Sat, to Tuesday if Monday
    if (h.month === 'Iyar' && h.day === 5) {
      const wd = weekdayOf(key);
      const shift = wd === 5 ? -1 : wd === 6 ? -2 : wd === 1 ? 1 : 0;
      out.push({ date: addDays(key, shift), type: 'CLOSED', name: 'Yom Ha\'atzmaut' });
    }
    key = addDays(key, 1);
  }
  return out;
}

export class TradingCalendar {
  private readonly overrides = new Map<string, CalendarEntry>();
  private readonly generatedYears = new Map<number, Map<string, CalendarEntry>>();

  constructor(
    overrides: CalendarEntry[] = [],
    private readonly useGeneratedHolidays = true,
  ) {
    for (const e of overrides) this.overrides.set(e.date, e);
  }

  /** Explicit entry for a date (override first, then generated). */
  getEntry(date: string): CalendarEntry | null {
    const o = this.overrides.get(date);
    if (o) return o;
    if (!this.useGeneratedHolidays) return null;
    const year = Number(date.slice(0, 4));
    let map = this.generatedYears.get(year);
    if (!map) {
      map = new Map(generateTaseHolidays(year).map((e) => [e.date, e]));
      this.generatedYears.set(year, map);
    }
    return map.get(date) ?? null;
  }

  /**
   * Day type under the Mon–Fri schedule effective 5 Jan 2026:
   * Sat/Sun closed, Friday half-day, holidays closed, Chol HaMoed half-day.
   */
  getDayType(date: string): { type: DayType; label: string | null } {
    const wd = weekdayOf(date);
    const entry = this.getEntry(date);
    if (wd === 6 || wd === 0) return { type: 'CLOSED', label: entry?.name ?? (wd === 6 ? 'Shabbat' : 'Sunday') };
    if (entry) {
      if (entry.type === 'CLOSED') return { type: 'CLOSED', label: entry.name };
      if (entry.type === 'HALF_DAY') return { type: 'HALF', label: entry.name };
      return { type: 'FULL', label: entry.name };
    }
    return { type: wd === 5 ? 'HALF' : 'FULL', label: wd === 5 ? 'Friday short session' : null };
  }

  isTradingDay(date: string): boolean {
    return this.getDayType(date).type !== 'CLOSED';
  }
}
