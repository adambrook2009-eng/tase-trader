/**
 * TASE session timetable (effective 5 January 2026, Asia/Jerusalem) — per TASE "Trading Hours":
 *
 *                     Group A shares¹        Group B shares²   Bonds / T-bills / bond ETFs
 * Pre-opening         09:25                  09:25             09:25
 * Opening             09:59–10:00 (random)   10:15             09:55–09:56 (random)
 * Pre-closing         Mon–Thu 17:14–17:15 · Fri 13:34–13:35 · interim days 14:14–14:15 (random)
 * Closing auction     Mon–Thu 17:24–17:25 · Fri 13:44–13:45 · interim days 14:24–14:25 (random)
 * End of TAL          Mon–Thu 17:30       · Fri 13:50       · interim days 14:30
 *
 * ¹ Tamar-universe shares and share-market ETFs.  ² Other shares, convertibles, institutional shares.
 * "Random" windows start at a time drawn within the range each day; here the draw is a
 * deterministic hash of the date, so every component sees the same timetable.
 *
 * Phase model per group: PRE_OPENING → OPENING_AUCTION (from the start of the opening window until
 * the uncross) → CONTINUOUS_TRADING → PRE_CLOSING_AND_CLOSING_AUCTION → TAL → CLOSED.
 * The market-level session state follows group A.
 */
import type { DayTimeline, DayType, SessionState, TradingGroup, TradingPhase } from '../../shared/types';
import { TradingCalendar } from './calendar';
import { addDays, dateKey, getZonedParts, istToEpoch, TASE_TIMEZONE, timeString } from './time';

type Range = readonly [start: string, end: string];

interface DayTemplate {
  preOpening: string;
  opening: Record<TradingGroup, Range>;
  preClosing: Range;
  closingAuction: Range;
  end: string;
}

const OPENING: Record<TradingGroup, Range> = {
  A: ['09:59', '10:00'],
  B: ['10:15', '10:15'],
  BOND: ['09:55', '09:56'],
};

export const DAY_TEMPLATES: Record<Exclude<DayType, 'CLOSED'>, DayTemplate> = {
  FULL: { preOpening: '09:25', opening: OPENING, preClosing: ['17:14', '17:15'], closingAuction: ['17:24', '17:25'], end: '17:30' },
  HALF: { preOpening: '09:25', opening: OPENING, preClosing: ['13:34', '13:35'], closingAuction: ['13:44', '13:45'], end: '13:50' },
  INTERIM: { preOpening: '09:25', opening: OPENING, preClosing: ['14:14', '14:15'], closingAuction: ['14:24', '14:25'], end: '14:30' },
};

export const TRADING_GROUPS: readonly TradingGroup[] = ['A', 'B', 'BOND'];

/** FNV-1a → [0, 1) */
function hashFraction(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4294967296;
}

export interface ScheduleOptions {
  /** Draw random start times inside the TASE windows (default true). false = window midpoint. */
  randomizeWindows?: boolean;
}

export class MarketSchedule {
  private readonly timelines = new Map<string, DayTimeline | null>();
  private readonly randomize: boolean;

  constructor(
    readonly calendar: TradingCalendar = new TradingCalendar(),
    readonly timezone: string = TASE_TIMEZONE,
    opts: ScheduleOptions = {},
  ) {
    this.randomize = opts.randomizeWindows ?? true;
  }

  private at(date: string, hhmm: string): number {
    return istToEpoch(date, hhmm, this.timezone);
  }

  /** Random instant inside [start, end); the midpoint when randomisation is off; start for empty ranges. */
  private draw(date: string, key: string, [start, end]: Range): number {
    const a = this.at(date, start);
    const b = this.at(date, end);
    if (b <= a) return a;
    const frac = this.randomize ? hashFraction(`${date}|${key}`) : 0.5;
    const seconds = Math.floor(frac * ((b - a) / 1000));
    return a + seconds * 1000;
  }

  timeline(date: string): DayTimeline | null {
    if (this.timelines.has(date)) return this.timelines.get(date)!;
    const { type } = this.calendar.getDayType(date);
    let tl: DayTimeline | null = null;
    if (type !== 'CLOSED') {
      const tpl = DAY_TEMPLATES[type];
      const openingWindow = {} as Record<TradingGroup, number>;
      const opening = {} as Record<TradingGroup, number>;
      for (const g of TRADING_GROUPS) {
        openingWindow[g] = this.at(date, tpl.opening[g][0]);
        opening[g] = this.draw(date, `open-${g}`, tpl.opening[g]);
      }
      tl = {
        date,
        dayType: type,
        preOpening: this.at(date, tpl.preOpening),
        openingWindow,
        opening,
        preClosing: this.draw(date, 'pre-close', tpl.preClosing),
        closingAuction: this.draw(date, 'closing', tpl.closingAuction),
        end: this.at(date, tpl.end),
      };
    }
    this.timelines.set(date, tl);
    return tl;
  }

  /** First trading date strictly after `date`. */
  nextTradingDate(date: string): string {
    let d = addDays(date, 1);
    for (let i = 0; i < 60; i++, d = addDays(d, 1)) if (this.calendar.isTradingDay(d)) return d;
    throw new Error(`No trading day within 60 days after ${date}`);
  }

  /** Most recent trading date on or before `date`. */
  lastTradingDateOnOrBefore(date: string): string {
    let d = date;
    for (let i = 0; i < 60; i++, d = addDays(d, -1)) if (this.calendar.isTradingDay(d)) return d;
    throw new Error(`No trading day within 60 days before ${date}`);
  }

  sessionOpen(date: string): number {
    const tl = this.timeline(date);
    if (!tl) throw new Error(`${date} is not a trading day`);
    return tl.preOpening;
  }

  localDate(now: number): string {
    return dateKey(getZonedParts(now, this.timezone));
  }

  /** Phase of a trading group at `t` (scheduled timetable; halts/delays are applied by the market model). */
  phaseAt(t: number, group: TradingGroup = 'A'): TradingPhase {
    const tl = this.timeline(this.localDate(t));
    if (!tl || t < tl.preOpening || t >= tl.end) return 'CLOSED';
    if (t < tl.openingWindow[group]) return 'PRE_OPENING';
    if (t < tl.opening[group]) return 'OPENING_AUCTION';
    if (t < tl.preClosing) return 'CONTINUOUS_TRADING';
    if (t < tl.closingAuction) return 'PRE_CLOSING_AND_CLOSING_AUCTION';
    return 'TAL';
  }

  private boundaries(tl: DayTimeline, groups: readonly TradingGroup[]): number[] {
    const set = new Set<number>([tl.preOpening, tl.preClosing, tl.closingAuction, tl.end]);
    for (const g of groups) {
      set.add(tl.openingWindow[g]);
      set.add(tl.opening[g]);
    }
    return [...set].sort((a, b) => a - b);
  }

  /** Next instant after `t` at which any group's phase changes. */
  nextBoundary(t: number, groups: readonly TradingGroup[] = TRADING_GROUPS): number {
    const date = this.localDate(t);
    const tl = this.timeline(date);
    if (tl) {
      const next = this.boundaries(tl, groups).find((b) => b > t);
      if (next !== undefined) return next;
    }
    return this.sessionOpen(this.nextTradingDate(date));
  }

  getSessionState(now: number): SessionState {
    const p = getZonedParts(now, this.timezone);
    const localDate = dateKey(p);
    const { type: dayType, label } = this.calendar.getDayType(localDate);
    const tl = this.timeline(localDate);
    const phase = this.phaseAt(now, 'A');

    let phaseStartedAt: number | null = null;
    let nextPhaseAt: number;
    if (tl && phase !== 'CLOSED') {
      const marks = this.boundaries(tl, ['A']);
      phaseStartedAt = [...marks].reverse().find((b) => b <= now) ?? null;
      nextPhaseAt = marks.find((b) => b > now && this.phaseAt(b, 'A') !== phase) ?? tl.end;
    } else if (tl && now < tl.preOpening) {
      nextPhaseAt = tl.preOpening;
    } else {
      if (tl) phaseStartedAt = tl.end;
      nextPhaseAt = this.sessionOpen(this.nextTradingDate(localDate));
    }
    return {
      now,
      localDate,
      localTime: timeString(p),
      weekday: p.weekday,
      dayType,
      dayLabel: label,
      phase,
      phaseStartedAt,
      nextPhase: this.phaseAt(nextPhaseAt, 'A'),
      nextPhaseAt,
      msToNextPhase: nextPhaseAt - now,
      timeline: tl,
    };
  }
}
