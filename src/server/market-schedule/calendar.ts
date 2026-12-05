/**
 * TASE trading calendar: weekends, holidays, holiday eves and shortened interim days.
 *
 * Rules (TASE "Trading Hours & Holidays" page and the Mon–Fri transition notice):
 *  - Trading Monday–Friday; no trading on Saturday or Sunday.
 *  - No trading on holidays and holiday eves: Purim, Pesach eve/I, Pesach II eve/II, Memorial Day,
 *    Independence Day, Shavuot eve/Shavuot, Tisha B'Av, Rosh Hashana eve/I/II, Yom Kippur eve/day,
 *    Sukkot eve/Sukkot, Simchat Torah eve/Simchat Torah.
 *  - No trading on a Friday before a Sunday that is a holiday or a holiday eve.
 *  - Interim days (Chol HaMoed) of Pesach and Sukkot: shortened day, TAL ends 14:30
 *    (an interim day falling on a Friday keeps the normal Friday hours).
 *  - One-off closures (e.g. Knesset elections) are listed in SPECIAL_DAYS.
 * Holidays are derived from the Hebrew calendar via Intl, so any year works. The generator is
 * checked against TASE's published 2026–2028 tables in tests. Overrides: HOLIDAY_CALENDAR_FILE.
 */
import type { DayType } from '../../shared/types';
import { addDays, weekdayOf } from './time';

export type CalendarEntryType = 'CLOSED' | 'HALF_DAY' | 'INTERIM_DAY' | 'FULL_DAY';

export interface CalendarEntry {
  date: string; // YYYY-MM-DD (IST)
  type: CalendarEntryType;
  name: string;
}

/** One-off TASE closures that do not follow from the Hebrew calendar. */
export const SPECIAL_DAYS: CalendarEntry[] = [{ date: '2026-10-27', type: 'CLOSED', name: 'Knesset Election Day' }];

interface HebrewDate {
  day: number;
  month: string; // 'Tishri', 'Nisan', 'Adar', 'Adar II', ...
}

const hebrewFmt = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', month: 'long', day: 'numeric' });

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

const HEBREW_RULES: Rule[] = [
  { month: 'Elul', day: 29, type: 'CLOSED', name: 'Jewish New Year Eve' },
  { month: 'Tishri', day: 1, type: 'CLOSED', name: 'Jewish New Year' },
  { month: 'Tishri', day: 2, type: 'CLOSED', name: 'Jewish New Year II' },
  { month: 'Tishri', day: 9, type: 'CLOSED', name: 'Yom Kippur Eve' },
  { month: 'Tishri', day: 10, type: 'CLOSED', name: 'Yom Kippur' },
  { month: 'Tishri', day: 14, type: 'CLOSED', name: 'Sukkoth Eve' },
  { month: 'Tishri', day: 15, type: 'CLOSED', name: 'Sukkoth' },
  ...[16, 17, 18, 19, 20].map<Rule>((day) => ({ month: 'Tishri', day, type: 'INTERIM_DAY', name: 'Sukkoth interim day (Chol HaMoed)' })),
  { month: 'Tishri', day: 21, type: 'CLOSED', name: 'Simchat Tora Eve' },
  { month: 'Tishri', day: 22, type: 'CLOSED', name: 'Simchat Tora' },
  { month: ['Adar', 'Adar II'], day: 14, type: 'CLOSED', name: 'Purim' },
  { month: 'Nisan', day: 14, type: 'CLOSED', name: 'Passover Eve' },
  { month: 'Nisan', day: 15, type: 'CLOSED', name: 'Passover' },
  ...[16, 17, 18, 19].map<Rule>((day) => ({ month: 'Nisan', day, type: 'INTERIM_DAY', name: 'Passover interim day (Chol HaMoed)' })),
  { month: 'Nisan', day: 20, type: 'CLOSED', name: 'Passover II Eve' },
  { month: 'Nisan', day: 21, type: 'CLOSED', name: 'Passover II' },
  { month: 'Sivan', day: 5, type: 'CLOSED', name: 'Shavuot Eve' },
  { month: 'Sivan', day: 6, type: 'CLOSED', name: 'Shavuot' },
];

/** Holidays of a Gregorian year (weekends included, so the Friday rule can see Sunday holidays). */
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
    // Tisha B'Av: 9 Av, postponed to Sunday 10 Av when 9 Av is Shabbat
    if (h.month === 'Av' && ((h.day === 9 && weekdayOf(key) !== 6) || (h.day === 10 && weekdayOf(key) === 0))) {
      out.push({ date: key, type: 'CLOSED', name: "Fast Day (Tisha B'Av)" });
    }
    // Independence Day: 5 Iyar, moved to Thursday if Fri/Sat, to Tuesday if Monday. Memorial Day = day before.
    if (h.month === 'Iyar' && h.day === 5) {
      const wd = weekdayOf(key);
      const shift = wd === 5 ? -1 : wd === 6 ? -2 : wd === 1 ? 1 : 0;
      const independence = addDays(key, shift);
      out.push({ date: addDays(independence, -1), type: 'CLOSED', name: 'Memorial Day' });
      out.push({ date: independence, type: 'CLOSED', name: 'Independence Day' });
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
    for (const e of [...(useGeneratedHolidays ? SPECIAL_DAYS : []), ...overrides]) this.overrides.set(e.date, e);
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

  getDayType(date: string): { type: DayType; label: string | null } {
    const wd = weekdayOf(date);
    const entry = this.getEntry(date);
    if (wd === 6 || wd === 0) return { type: 'CLOSED', label: entry?.name ?? (wd === 6 ? 'Shabbat' : 'Sunday') };
    if (entry?.type === 'CLOSED') return { type: 'CLOSED', label: entry.name };
    if (wd === 5) {
      const sunday = this.getEntry(addDays(date, 2));
      if (sunday?.type === 'CLOSED') return { type: 'CLOSED', label: `No trading: Friday before ${sunday.name}` };
      // Interim days falling on Friday keep the normal Friday hours.
      return { type: 'HALF', label: entry?.name ?? 'Friday short session' };
    }
    if (entry?.type === 'INTERIM_DAY') return { type: 'INTERIM', label: entry.name };
    if (entry?.type === 'HALF_DAY') return { type: 'HALF', label: entry.name };
    return { type: 'FULL', label: entry?.name ?? null };
  }

  isTradingDay(date: string): boolean {
    return this.getDayType(date).type !== 'CLOSED';
  }
}
