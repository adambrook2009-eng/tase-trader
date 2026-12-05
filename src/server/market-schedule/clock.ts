/**
 * Market clocks. REAL follows the wall clock; REPLAY runs a virtual, accelerated clock so the
 * full 5-phase TASE day can be exercised at any time (weekends, nights, holidays).
 */
import type { ClockMode } from '../../shared/types';
import type { MarketSchedule } from './schedule';
import { dateKey, getZonedParts, istToEpoch } from './time';

export interface MarketClock {
  readonly mode: ClockMode;
  readonly speed: number;
  now(): number;
  /** Move the clock forward (replay only). */
  jumpTo?(epoch: number): void;
}

export class RealClock implements MarketClock {
  readonly mode = 'REAL' as const;
  readonly speed = 1;
  now(): number {
    return Date.now();
  }
}

export class ReplayClock implements MarketClock {
  readonly mode = 'REPLAY' as const;
  private virtualStart: number;
  private realStart: number;

  constructor(
    start: number,
    readonly speed: number,
    private readonly realNow: () => number = Date.now,
  ) {
    this.virtualStart = start;
    this.realStart = realNow();
  }

  now(): number {
    return this.virtualStart + (this.realNow() - this.realStart) * this.speed;
  }

  jumpTo(epoch: number): void {
    this.virtualStart = epoch;
    this.realStart = this.realNow();
  }
}

/** Fully manual clock — used by tests and deterministic replays. */
export class ManualClock implements MarketClock {
  readonly mode = 'REPLAY' as const;
  readonly speed = 1;
  constructor(private t: number) {}
  now(): number {
    return this.t;
  }
  set(t: number): void {
    this.t = t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
  jumpTo(epoch: number): void {
    this.t = epoch;
  }
}

export interface ClockOptions {
  mode: 'AUTO' | 'REAL' | 'REPLAY';
  replaySpeed: number;
  replayStartDate?: string;
  replayStartTime: string;
}

/**
 * AUTO: real clock while TASE is in session, otherwise replay starting at
 * `replayStartTime` on the most recent trading day (or `replayStartDate`).
 */
export function createClock(opts: ClockOptions, schedule: MarketSchedule, now = Date.now()): MarketClock {
  if (opts.mode === 'REAL') return new RealClock();
  if (opts.mode === 'AUTO' && schedule.getSessionState(now).phase !== 'CLOSED') return new RealClock();

  const today = dateKey(getZonedParts(now, schedule.timezone));
  const date = opts.replayStartDate
    ? schedule.calendar.isTradingDay(opts.replayStartDate)
      ? opts.replayStartDate
      : schedule.nextTradingDate(opts.replayStartDate)
    : schedule.lastTradingDateOnOrBefore(today);
  return new ReplayClock(istToEpoch(date, opts.replayStartTime, schedule.timezone), opts.replaySpeed);
}
