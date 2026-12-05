import { describe, expect, it } from 'vitest';
import type { TradingPhase } from '../src/shared/types';
import {
  createClock,
  generateTaseHolidays,
  istToEpoch,
  MarketSchedule,
  TradingCalendar,
} from '../src/server/market-schedule';
import { addDays, weekdayOf } from '../src/server/market-schedule/time';

/** Window midpoints, so exact times can be asserted: A opens 09:59:30, pre-close 17:14:30, closing 17:24:30 */
const schedule = new MarketSchedule(new TradingCalendar(), undefined, { randomizeWindows: false });
const at = (date: string, time: string) => schedule.getSessionState(istToEpoch(date, time));

// 2026-12-07 = Monday, 12-10 = Thursday, 12-11 = Friday, 12-12 = Saturday, 12-13 = Sunday
describe('TASE timetable — Monday–Thursday (group A shares)', () => {
  it.each<[string, TradingPhase, TradingPhase | null, string]>([
    ['09:00:00', 'CLOSED', 'PRE_OPENING', '09:25'],
    ['09:25:00', 'PRE_OPENING', 'OPENING_AUCTION', '09:59'],
    ['09:58:59', 'PRE_OPENING', 'OPENING_AUCTION', '09:59'],
    ['09:59:00', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', '09:59:30'],
    ['09:59:30', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', '17:14:30'],
    ['17:14:29', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', '17:14:30'],
    ['17:14:30', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', '17:24:30'],
    ['17:24:30', 'TAL', 'CLOSED', '17:30'],
    ['17:29:59', 'TAL', 'CLOSED', '17:30'],
  ])('Monday %s → %s (next %s at %s)', (time, phase, next, nextAt) => {
    const s = at('2026-12-07', time);
    expect(s.dayType).toBe('FULL');
    expect(s.phase).toBe(phase);
    expect(s.nextPhase).toBe(next);
    expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-07', nextAt));
  });

  it('opening groups: bonds 09:55–09:56, group A 09:59–10:00, group B 10:15', () => {
    const t = (hhmmss: string) => istToEpoch('2026-12-07', hhmmss);
    expect(schedule.phaseAt(t('09:55:10'), 'BOND')).toBe('OPENING_AUCTION');
    expect(schedule.phaseAt(t('09:55:30'), 'BOND')).toBe('CONTINUOUS_TRADING');
    expect(schedule.phaseAt(t('09:55:30'), 'A')).toBe('PRE_OPENING');
    expect(schedule.phaseAt(t('10:05'), 'A')).toBe('CONTINUOUS_TRADING');
    expect(schedule.phaseAt(t('10:14:59'), 'B')).toBe('PRE_OPENING');
    expect(schedule.phaseAt(t('10:15'), 'B')).toBe('CONTINUOUS_TRADING');
  });

  it('after 17:30 Monday the market is closed until Tuesday 09:25', () => {
    const s = at('2026-12-07', '17:30:00');
    expect(s.phase).toBe('CLOSED');
    expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-08', '09:25'));
  });

  it('walks all five phases in order across a full day', () => {
    const seen: TradingPhase[] = [];
    for (let t = istToEpoch('2026-12-08', '09:00'); t <= istToEpoch('2026-12-08', '18:00'); t += 15_000) {
      const p = schedule.getSessionState(t).phase;
      if (seen[seen.length - 1] !== p) seen.push(p);
    }
    expect(seen).toEqual(['CLOSED', 'PRE_OPENING', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
  });

  it('reports time-to-next-phase', () => {
    expect(at('2026-12-07', '17:20:30').msToNextPhase).toBe(4 * 60_000);
  });
});

describe('random phase windows', () => {
  const random = new MarketSchedule();
  const days: string[] = [];
  for (let d = '2026-11-02'; days.length < 60; d = addDays(d, 1)) if (random.calendar.isTradingDay(d)) days.push(d);

  it('every drawn time lies inside the official window', () => {
    for (const d of days) {
      const tl = random.timeline(d)!;
      const inside = (t: number, a: string, b: string) => t >= istToEpoch(d, a) && t < istToEpoch(d, b);
      expect(inside(tl.opening.A, '09:59', '10:00')).toBe(true);
      expect(inside(tl.opening.BOND, '09:55', '09:56')).toBe(true);
      expect(tl.opening.B).toBe(istToEpoch(d, '10:15'));
      const [pc, ca] = tl.dayType === 'HALF' ? ['13:34', '13:44'] : tl.dayType === 'INTERIM' ? ['14:14', '14:24'] : ['17:14', '17:24'];
      const end = (hhmm: string) => `${hhmm.slice(0, 3)}${String(Number(hhmm.slice(3)) + 1).padStart(2, '0')}`;
      expect(inside(tl.preClosing, pc, end(pc))).toBe(true);
      expect(inside(tl.closingAuction, ca, end(ca))).toBe(true);
    }
  });

  it('draws differ between days but are identical for every component (deterministic)', () => {
    const other = new MarketSchedule();
    expect(days.map((d) => other.timeline(d)!.opening.A)).toEqual(days.map((d) => random.timeline(d)!.opening.A));
    expect(new Set(days.map((d) => random.timeline(d)!.opening.A - istToEpoch(d, '09:59'))).size).toBeGreaterThan(20);
  });
});

describe('Friday short session', () => {
  it.each<[string, TradingPhase]>([
    ['09:30:00', 'PRE_OPENING'],
    ['09:59:10', 'OPENING_AUCTION'],
    ['13:34:29', 'CONTINUOUS_TRADING'],
    ['13:34:30', 'PRE_CLOSING_AND_CLOSING_AUCTION'],
    ['13:44:29', 'PRE_CLOSING_AND_CLOSING_AUCTION'],
    ['13:44:30', 'TAL'],
    ['13:49:59', 'TAL'],
    ['13:50:00', 'CLOSED'],
  ])('Friday %s → %s', (time, phase) => {
    const s = at('2026-12-11', time);
    expect(s.dayType).toBe('HALF');
    expect(s.phase).toBe(phase);
  });

  it('Friday TAL ends at 13:50 and the next session is Monday', () => {
    const tal = at('2026-12-11', '13:46:00');
    expect(tal.nextPhase).toBe('CLOSED');
    expect(tal.nextPhaseAt).toBe(istToEpoch('2026-12-11', '13:50'));
    expect(at('2026-12-11', '13:50:00').nextPhaseAt).toBe(istToEpoch('2026-12-14', '09:25'));
  });
});

describe('interim days (Chol HaMoed) — shortened day ending 14:30', () => {
  it('Sukkot interim day Mon 28 Sep 2026', () => {
    expect(at('2026-09-28', '14:00:00')).toMatchObject({ dayType: 'INTERIM', phase: 'CONTINUOUS_TRADING' });
    expect(at('2026-09-28', '14:14:30').phase).toBe('PRE_CLOSING_AND_CLOSING_AUCTION');
    expect(at('2026-09-28', '14:24:30').phase).toBe('TAL');
    expect(at('2026-09-28', '14:30:00').phase).toBe('CLOSED');
  });

  it('an interim day that is a Friday keeps Friday hours (3 Apr 2026)', () => {
    expect(at('2026-04-03', '13:45:00')).toMatchObject({ dayType: 'HALF', phase: 'TAL' });
  });

  it.each(['2026-04-06', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2027-04-26', '2027-10-18', '2027-10-21'])('%s is an interim day', (d) => {
    expect(new TradingCalendar().getDayType(d).type).toBe('INTERIM');
  });
});

/** Mon–Fri non-trading days in TASE's published vacation tables (weekend rows omitted). */
const OFFICIAL_CLOSED: Record<number, string[]> = {
  2026: ['03-03', '04-01', '04-02', '04-07', '04-08', '04-21', '04-22', '05-21', '05-22', '07-23', '09-11', '09-18', '09-21', '09-25', '10-02', '10-27'],
  2027: ['03-23', '04-21', '04-22', '04-27', '04-28', '05-11', '05-12', '06-10', '06-11', '08-12', '10-01', '10-08', '10-11', '10-15', '10-22'],
};

describe('holiday calendar vs TASE published tables', () => {
  const cal = new TradingCalendar();
  const closedWeekdays = (year: number) => {
    const out: string[] = [];
    for (let d = `${year}-01-01`; d < `${year + 1}-01-01`; d = addDays(d, 1)) {
      const wd = weekdayOf(d);
      if (wd !== 0 && wd !== 6 && !cal.isTradingDay(d)) out.push(d.slice(5));
    }
    return out;
  };

  it.each([2026, 2027])('%i: every Mon–Fri closure matches the official table', (year) => {
    expect(closedWeekdays(year)).toEqual(OFFICIAL_CLOSED[year]);
  });

  it('2028: published closures are generated (incl. Friday before Purim on Sunday)', () => {
    const got = closedWeekdays(2028);
    for (const d of ['03-10', '04-10', '04-11', '04-17', '05-01', '05-02', '05-30', '05-31', '08-01', '09-20', '09-21', '09-22', '09-29', '10-04', '10-05', '10-11', '10-12']) {
      expect(got).toContain(d);
    }
  });

  it('labels: Yom Kippur, Friday-before-holiday, election day', () => {
    expect(at('2026-09-21', '12:00:00')).toMatchObject({ phase: 'CLOSED', dayLabel: 'Yom Kippur' });
    expect(at('2026-09-21', '12:00:00').nextPhaseAt).toBe(istToEpoch('2026-09-22', '09:25'));
    expect(cal.getDayType('2026-09-18')).toMatchObject({ type: 'CLOSED', label: 'No trading: Friday before Yom Kippur Eve' });
    expect(cal.getDayType('2026-10-27')).toMatchObject({ type: 'CLOSED', label: 'Knesset Election Day' });
  });

  it('Shushan Purim (4 Mar 2026) is a trading day', () => {
    expect(cal.isTradingDay('2026-03-04')).toBe(true);
  });

  it("applies the Independence Day weekend shift (2025: Sat 5 Iyar → Thu 1 May)", () => {
    const h = generateTaseHolidays(2025).find((e) => e.name === 'Independence Day');
    expect(h?.date).toBe('2025-05-01');
  });

  it('Saturday and Sunday are closed (Mon–Fri week since 5 Jan 2026)', () => {
    for (const d of ['2026-12-12', '2026-12-13']) {
      const s = at(d, '11:00:00');
      expect(s.dayType).toBe('CLOSED');
      expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-14', '09:25'));
    }
  });

  it('supports configurable closures and shortened days', () => {
    const custom = new MarketSchedule(
      new TradingCalendar([
        { date: '2026-12-08', type: 'CLOSED', name: 'Special closure' },
        { date: '2026-12-09', type: 'INTERIM_DAY', name: 'Shortened session' },
      ]),
      undefined,
      { randomizeWindows: false },
    );
    expect(custom.getSessionState(istToEpoch('2026-12-07', '18:00')).nextPhaseAt).toBe(istToEpoch('2026-12-09', '09:25'));
    expect(custom.getSessionState(istToEpoch('2026-12-08', '12:00')).dayLabel).toBe('Special closure');
    const short = custom.getSessionState(istToEpoch('2026-12-09', '14:26'));
    expect(short.phase).toBe('TAL');
    expect(short.dayLabel).toBe('Shortened session');
  });
});

describe('time zone handling', () => {
  it('handles IST (+02) and IDT (+03)', () => {
    expect(istToEpoch('2026-12-07', '09:25')).toBe(Date.UTC(2026, 11, 7, 7, 25));
    expect(istToEpoch('2026-07-06', '09:25')).toBe(Date.UTC(2026, 6, 6, 6, 25));
    expect(schedule.getSessionState(Date.UTC(2026, 6, 6, 6, 30)).phase).toBe('PRE_OPENING');
  });
});

describe('market clock', () => {
  it('AUTO on a Saturday replays the most recent trading day (Friday) from 09:20', () => {
    const clock = createClock({ mode: 'AUTO', replaySpeed: 30, replayStartTime: '09:20' }, schedule, istToEpoch('2026-12-05', '12:00'));
    expect(clock.mode).toBe('REPLAY');
    expect(Math.abs(clock.now() - istToEpoch('2026-12-04', '09:20'))).toBeLessThan(10_000);
  });

  it('AUTO during trading hours uses the real clock', () => {
    const clock = createClock({ mode: 'AUTO', replaySpeed: 30, replayStartTime: '09:20' }, schedule, istToEpoch('2026-12-07', '12:00'));
    expect(clock.mode).toBe('REAL');
  });
});
