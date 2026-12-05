/**
 * TASE 5-phase session state machine (schedule effective 5 January 2026, Asia/Jerusalem).
 *
 *            Mon–Thu (FULL)        Friday / half-day (HALF)
 * PRE_OPENING          09:25–09:59           09:25–09:59
 * OPENING_AUCTION      09:59–10:15           09:59–10:15
 * CONTINUOUS_TRADING   10:15–17:14           10:15–13:34
 * PRE_CLOSING/CLOSING  17:14–17:25           13:34–13:45
 * TAL                  17:25–17:30           13:45–13:50
 */
import type { DayType, SessionState, TradingPhase } from '../../shared/types';
import { TradingCalendar } from './calendar';
import { addDays, dateKey, getZonedParts, istToEpoch, TASE_TIMEZONE, timeString } from './time';

export interface PhaseWindow {
  phase: Exclude<TradingPhase, 'CLOSED'>;
  /** Minutes after IST midnight */
  start: number;
  end: number;
}

const hm = (h: number, m: number) => h * 60 + m;

export const FULL_DAY_SCHEDULE: readonly PhaseWindow[] = [
  { phase: 'PRE_OPENING', start: hm(9, 25), end: hm(9, 59) },
  { phase: 'OPENING_AUCTION', start: hm(9, 59), end: hm(10, 15) },
  { phase: 'CONTINUOUS_TRADING', start: hm(10, 15), end: hm(17, 14) },
  { phase: 'PRE_CLOSING_AND_CLOSING_AUCTION', start: hm(17, 14), end: hm(17, 25) },
  { phase: 'TAL', start: hm(17, 25), end: hm(17, 30) },
];

export const HALF_DAY_SCHEDULE: readonly PhaseWindow[] = [
  { phase: 'PRE_OPENING', start: hm(9, 25), end: hm(9, 59) },
  { phase: 'OPENING_AUCTION', start: hm(9, 59), end: hm(10, 15) },
  { phase: 'CONTINUOUS_TRADING', start: hm(10, 15), end: hm(13, 34) },
  { phase: 'PRE_CLOSING_AND_CLOSING_AUCTION', start: hm(13, 34), end: hm(13, 45) },
  { phase: 'TAL', start: hm(13, 45), end: hm(13, 50) },
];

const fmtMinutes = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export class MarketSchedule {
  constructor(
    readonly calendar: TradingCalendar = new TradingCalendar(),
    readonly timezone: string = TASE_TIMEZONE,
  ) {}

  windowsFor(dayType: DayType): readonly PhaseWindow[] {
    if (dayType === 'FULL') return FULL_DAY_SCHEDULE;
    if (dayType === 'HALF') return HALF_DAY_SCHEDULE;
    return [];
  }

  private at(date: string, minutes: number): number {
    return istToEpoch(date, fmtMinutes(minutes), this.timezone);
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

  /** Epoch of the session open (PRE_OPENING start) of a trading date. */
  sessionOpen(date: string): number {
    const { type } = this.calendar.getDayType(date);
    const w = this.windowsFor(type)[0];
    if (!w) throw new Error(`${date} is not a trading day`);
    return this.at(date, w.start);
  }

  getSessionState(now: number): SessionState {
    const p = getZonedParts(now, this.timezone);
    const localDate = dateKey(p);
    const { type: dayType, label } = this.calendar.getDayType(localDate);
    const minutes = p.hour * 60 + p.minute + p.second / 60 + (now % 1000) / 60000;
    const windows = this.windowsFor(dayType);

    const base = {
      now,
      localDate,
      localTime: timeString(p),
      weekday: p.weekday,
      dayType,
      dayLabel: label,
    };

    for (let i = 0; i < windows.length; i++) {
      const w = windows[i]!;
      if (minutes >= w.start && minutes < w.end) {
        const next = windows[i + 1];
        const nextPhaseAt = this.at(localDate, w.end);
        return {
          ...base,
          phase: w.phase,
          phaseStartedAt: this.at(localDate, w.start),
          nextPhase: next ? next.phase : 'CLOSED',
          nextPhaseAt,
          msToNextPhase: nextPhaseAt - now,
        };
      }
    }

    // CLOSED: before today's open, after today's close, or a non-trading day.
    const first = windows[0];
    const last = windows[windows.length - 1];
    let nextOpen: number;
    let phaseStartedAt: number | null = null;
    if (first && minutes < first.start) {
      nextOpen = this.at(localDate, first.start);
    } else {
      if (last) phaseStartedAt = this.at(localDate, last.end);
      nextOpen = this.sessionOpen(this.nextTradingDate(localDate));
    }
    return {
      ...base,
      phase: 'CLOSED',
      phaseStartedAt,
      nextPhase: 'PRE_OPENING',
      nextPhaseAt: nextOpen,
      msToNextPhase: nextOpen - now,
    };
  }
}
