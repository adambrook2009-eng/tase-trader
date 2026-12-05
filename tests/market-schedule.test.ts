import { describe, expect, it } from 'vitest';
import type { TradingPhase } from '../src/shared/types';
import {
  createClock,
  generateTaseHolidays,
  istToEpoch,
  MarketSchedule,
  TradingCalendar,
} from '../src/server/market-schedule';

const schedule = new MarketSchedule();
const at = (date: string, time: string) => schedule.getSessionState(istToEpoch(date, time));

// 2026-12-07 = Monday, 12-10 = Thursday, 12-11 = Friday, 12-12 = Saturday, 12-13 = Sunday
describe('TASE schedule — Monday–Thursday full day', () => {
  it.each<[string, TradingPhase, TradingPhase | null, string]>([
    ['09:00:00', 'CLOSED', 'PRE_OPENING', '09:25'],
    ['09:25:00', 'PRE_OPENING', 'OPENING_AUCTION', '09:59'],
    ['09:58:59', 'PRE_OPENING', 'OPENING_AUCTION', '09:59'],
    ['09:59:00', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', '10:15'],
    ['10:15:00', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', '17:14'],
    ['17:13:59', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', '17:14'],
    ['17:14:00', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', '17:25'],
    ['17:25:00', 'TAL', 'CLOSED', '17:30'],
    ['17:29:59', 'TAL', 'CLOSED', '17:30'],
  ])('Monday %s → %s (next %s at %s)', (time, phase, next, nextAt) => {
    const s = at('2026-12-07', time);
    expect(s.dayType).toBe('FULL');
    expect(s.phase).toBe(phase);
    expect(s.nextPhase).toBe(next);
    expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-07', nextAt));
  });

  it('after 17:30 Monday the market is closed until Tuesday 09:25', () => {
    const s = at('2026-12-07', '17:30:00');
    expect(s.phase).toBe('CLOSED');
    expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-08', '09:25'));
  });

  it('walks all five phases in order across a full day', () => {
    const seen: TradingPhase[] = [];
    for (let t = istToEpoch('2026-12-08', '09:00'); t <= istToEpoch('2026-12-08', '18:00'); t += 60_000) {
      const p = schedule.getSessionState(t).phase;
      if (seen[seen.length - 1] !== p) seen.push(p);
    }
    expect(seen).toEqual(['CLOSED', 'PRE_OPENING', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
  });

  it('reports time-to-next-phase', () => {
    expect(at('2026-12-07', '17:20:30').msToNextPhase).toBe(4.5 * 60_000);
  });
});

describe('Thursday vs Friday close', () => {
  it('Thursday trades continuously at 13:50 and is in TAL at 17:27', () => {
    expect(at('2026-12-10', '13:50:00').phase).toBe('CONTINUOUS_TRADING');
    expect(at('2026-12-10', '17:27:00').phase).toBe('TAL');
  });

  it('Thursday close rolls to Friday 09:25', () => {
    expect(at('2026-12-10', '17:31:00').nextPhaseAt).toBe(istToEpoch('2026-12-11', '09:25'));
  });

  it.each<[string, TradingPhase]>([
    ['09:30:00', 'PRE_OPENING'],
    ['10:00:00', 'OPENING_AUCTION'],
    ['13:33:59', 'CONTINUOUS_TRADING'],
    ['13:34:00', 'PRE_CLOSING_AND_CLOSING_AUCTION'],
    ['13:44:59', 'PRE_CLOSING_AND_CLOSING_AUCTION'],
    ['13:45:00', 'TAL'],
    ['13:49:59', 'TAL'],
    ['13:50:00', 'CLOSED'],
    ['15:00:00', 'CLOSED'],
  ])('Friday half-day %s → %s', (time, phase) => {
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

describe('weekend & holiday closures', () => {
  it('Saturday and Sunday are closed (Mon–Fri week since Jan 2026)', () => {
    for (const d of ['2026-12-12', '2026-12-13']) {
      const s = at(d, '11:00:00');
      expect(s.dayType).toBe('CLOSED');
      expect(s.phase).toBe('CLOSED');
      expect(s.nextPhaseAt).toBe(istToEpoch('2026-12-14', '09:25'));
    }
  });

  it('Yom Kippur 2026 (Mon 21 Sep) is closed; trading resumes Tuesday', () => {
    const s = at('2026-09-21', '12:00:00');
    expect(s.phase).toBe('CLOSED');
    expect(s.dayLabel).toBe('Yom Kippur');
    expect(s.nextPhaseAt).toBe(istToEpoch('2026-09-22', '09:25'));
  });

  it('Erev Rosh Hashana, Pesach and Independence Day 2026 are closed', () => {
    const cal = new TradingCalendar();
    expect(cal.getDayType('2026-09-11')).toMatchObject({ type: 'CLOSED', label: 'Erev Rosh Hashana' });
    expect(cal.getDayType('2026-04-01')).toMatchObject({ type: 'CLOSED', label: 'Erev Pesach' });
    expect(cal.getDayType('2026-04-02')).toMatchObject({ type: 'CLOSED', label: 'Pesach' });
    expect(cal.getDayType('2026-04-08').type).toBe('CLOSED');
    expect(cal.getDayType('2026-04-22')).toMatchObject({ type: 'CLOSED', label: "Yom Ha'atzmaut" });
  });

  it('Chol HaMoed is a half-day: TAL at 13:47 on Mon 28 Sep 2026', () => {
    const s = at('2026-09-28', '13:47:00');
    expect(s.dayType).toBe('HALF');
    expect(s.dayLabel).toBe('Chol HaMoed Sukkot');
    expect(s.phase).toBe('TAL');
    expect(at('2026-04-06', '13:40:00').phase).toBe('PRE_CLOSING_AND_CLOSING_AUCTION');
  });

  it("applies the Yom Ha'atzmaut weekend shift (2025: Sat 5 Iyar → Thu 1 May)", () => {
    const h = generateTaseHolidays(2025).find((e) => e.name === "Yom Ha'atzmaut");
    expect(h?.date).toBe('2025-05-01');
  });

  it('supports configurable closures and half-days', () => {
    const custom = new MarketSchedule(
      new TradingCalendar([
        { date: '2026-12-08', type: 'CLOSED', name: 'Special closure' },
        { date: '2026-12-09', type: 'HALF_DAY', name: 'Shortened session' },
      ]),
    );
    expect(custom.getSessionState(istToEpoch('2026-12-07', '18:00')).nextPhaseAt).toBe(istToEpoch('2026-12-09', '09:25'));
    expect(custom.getSessionState(istToEpoch('2026-12-08', '12:00')).dayLabel).toBe('Special closure');
    const half = custom.getSessionState(istToEpoch('2026-12-09', '13:46'));
    expect(half.phase).toBe('TAL');
    expect(half.dayLabel).toBe('Shortened session');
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
