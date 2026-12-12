/**
 * End-to-end replay of TASE sessions through the real simulator, feed, broker and OMS.
 */
import { describe, expect, it } from 'vitest';
import type { TradingPhase } from '../src/shared/types';
import { SimulatedBroker } from '../src/server/broker-adapter/simulated-broker';
import { istToEpoch, ManualClock, MarketSchedule, TradingCalendar } from '../src/server/market-schedule';
import { CircuitBreaker } from '../src/server/market-stream/circuit-breaker';
import { DEFAULT_INSTRUMENTS } from '../src/server/market-stream/instruments';
import { SimulatedMarketFeed } from '../src/server/market-stream/simulated-feed';
import { MarketSimulator } from '../src/server/market-stream/simulator';
import { OrderManager } from '../src/server/oms/order-manager';
import { DEFAULT_RISK_LIMITS } from '../src/server/oms/risk';
import { CommissionFeeModel } from '../src/server/portfolio-tax/fees';
import { Portfolio } from '../src/server/portfolio-tax/portfolio';

function setup(start: number, skipClosedPeriods = false) {
  const clock = new ManualClock(start);
  // Midpoints of the random windows: group A opens 09:59:30, bonds 09:55:30, pre-close 17:14:30, closing 17:24:30
  const schedule = new MarketSchedule(new TradingCalendar(), undefined, { randomizeWindows: false });
  const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, { seed: 42, shockRatePerHour: 0, circuitBreaker: new CircuitBreaker(), schedule });
  const feed = new SimulatedMarketFeed(sim, schedule, clock, { tickMs: 500, skipClosedPeriods });
  const fees = new CommissionFeeModel(10, 5);
  const broker = new SimulatedBroker(feed, fees);
  const oms = new OrderManager({ broker, market: feed, portfolio: new Portfolio(250_000), fees, limits: DEFAULT_RISK_LIMITS });
  const phases: TradingPhase[] = [];
  const alerts: string[] = [];
  feed.on('phase', (_from, to) => phases.push(to));
  feed.on('alert', (a) => alerts.push(`${a.title}: ${a.message}`));
  const runUntil = (t: number, step = 30_000) => {
    while (clock.now() < t) {
      clock.set(Math.min(t, clock.now() + step));
      feed.tick();
    }
  };
  return { clock, feed, oms, phases, alerts, runUntil };
}

describe('chart candles', () => {
  it('1-minute candles are continuous with real bodies/wicks even with 30 s steps (replay ×30)', () => {
    const { runUntil, feed } = setup(istToEpoch('2026-12-07', '09:50'));
    runUntil(istToEpoch('2026-12-07', '12:00'), 30_000);
    const from = istToEpoch('2026-12-07', '10:05');
    for (const sym of ['TEVA', 'LUMI', 'BEZQ', 'SAE']) {
      const bars = feed.getBars(sym)!.intraday.filter((b) => b.t >= from);
      expect(bars.length).toBeGreaterThan(100);
      const flat = bars.filter((b) => b.h === b.l).length;
      expect(flat / bars.length).toBeLessThan(0.25); // few one-price "dash" candles
      for (let i = 1; i < bars.length; i++) {
        if (bars[i]!.t - bars[i - 1]!.t <= 10 * 60_000) expect(bars[i]!.o).toBe(bars[i - 1]!.c); // no gaps
        expect(bars[i]!.h).toBeGreaterThanOrEqual(Math.max(bars[i]!.o, bars[i]!.c));
        expect(bars[i]!.l).toBeLessThanOrEqual(Math.min(bars[i]!.o, bars[i]!.c));
      }
    }
  });
});

describe('opening groups and opening delays', () => {
  it('bonds open at 09:55–09:56, shares (group A) at 09:59–10:00', () => {
    const { runUntil, feed } = setup(istToEpoch('2026-12-07', '09:20'));
    runUntil(istToEpoch('2026-12-07', '09:57'), 15_000);
    expect(feed.getPhase('SHHR-1132')).toBe('CONTINUOUS_TRADING');
    expect(feed.getQuote('SHHR-1132')!.open).not.toBeNull();
    expect(feed.getPhase('TEVA')).toBe('PRE_OPENING');
    expect(feed.getQuote('TEVA')!.phase).toBe('PRE_OPENING');
    expect(feed.getQuote('TEVA')!.open).toBeNull();
    runUntil(istToEpoch('2026-12-07', '09:59') + 15_000, 15_000); // inside the window, before the 09:59:30 uncross
    expect(feed.getPhase('TEVA')).toBe('OPENING_AUCTION');
    runUntil(istToEpoch('2026-12-07', '10:00'), 15_000);
    expect(feed.getPhase('TEVA')).toBe('CONTINUOUS_TRADING');
  });

  it('a TA-35 constituent ≥ 7% from base delays the opening of all shares (at most twice)', () => {
    const { runUntil, feed, alerts } = setup(istToEpoch('2026-12-07', '09:30'));
    feed.tick();
    feed.simulateShock('LUMI', 9);
    runUntil(istToEpoch('2026-12-07', '10:00'), 15_000);
    expect(feed.getPhase('LUMI')).toBe('OPENING_AUCTION');
    expect(feed.getPhase('TEVA')).toBe('OPENING_AUCTION'); // all group-A shares wait
    expect(feed.getPhase('SHHR-1132')).toBe('CONTINUOUS_TRADING'); // bonds are not affected
    expect(feed.getSession().phase).toBe('OPENING_AUCTION');
    expect(alerts.join('\n')).toMatch(/delayed \d min \(delay 1\/2\): LUMI theoretical opening \+[89]/);
    runUntil(istToEpoch('2026-12-07', '10:12'), 15_000);
    expect(alerts.filter((a) => a.startsWith('Opening delayed')).length).toBe(2);
    expect(feed.getPhase('LUMI')).toBe('CONTINUOUS_TRADING');
    expect(feed.getQuote('LUMI')!.open).toBeGreaterThan(73.57 * 1.07);
  });
});

describe('interim day (Chol HaMoed)', () => {
  it('Passover interim day 2027-04-26 ends at 14:30', () => {
    const { runUntil, feed, phases } = setup(istToEpoch('2027-04-26', '14:00'));
    expect(feed.getSession().dayType).toBe('INTERIM');
    runUntil(istToEpoch('2027-04-26', '14:31'));
    expect(phases).toEqual(['PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
  });
});

describe('full Monday session replay', () => {
  it('emits all five phases in order and closes at 17:30', () => {
    const { phases, runUntil, feed } = setup(istToEpoch('2026-12-07', '09:20'));
    runUntil(istToEpoch('2026-12-07', '17:35'));
    expect(phases).toEqual(['PRE_OPENING', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
    expect(feed.getSession().phase).toBe('CLOSED');
  });

  it('publishes indicative prices before the open, then trades and sets open/close', () => {
    const { runUntil, feed } = setup(istToEpoch('2026-12-07', '09:20'));
    runUntil(istToEpoch('2026-12-07', '09:40'));
    const pre = feed.getQuote('TEVA')!;
    expect(pre.indicativePrice).not.toBeNull();
    expect(pre.volume).toBe(0);
    expect(pre.open).toBeNull();

    runUntil(istToEpoch('2026-12-07', '12:00'));
    const mid = feed.getQuote('TEVA')!;
    expect(mid.open).not.toBeNull();
    expect(mid.indicativePrice).toBeNull();
    expect(mid.volume).toBeGreaterThan(0);

    runUntil(istToEpoch('2026-12-07', '17:26'));
    const tal = feed.getQuote('TEVA')!;
    expect(tal.closingPrice).not.toBeNull();
    runUntil(istToEpoch('2026-12-07', '17:29'));
    expect(feed.getQuote('TEVA')!.last).toBe(tal.closingPrice); // TAL never moves the price
  });

  it('does not skip phases even when the clock jumps across the whole day', () => {
    const { phases, clock, feed } = setup(istToEpoch('2026-12-07', '09:20'));
    clock.set(istToEpoch('2026-12-07', '18:00'));
    feed.tick();
    expect(phases).toEqual(['PRE_OPENING', 'OPENING_AUCTION', 'CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
  });

  it('ETFs track their simulated index', () => {
    const { runUntil, feed } = setup(istToEpoch('2026-12-07', '10:10'));
    runUntil(istToEpoch('2026-12-07', '14:00'));
    const ta35 = feed.getIndices().find((i) => i.id === 'TA-35')!;
    const etf = feed.getQuote('ETF-TA35')!;
    expect(Math.abs(etf.last / (ta35.value / 100) - 1)).toBeLessThan(0.005);
  });
});

describe('Friday half-day replay', () => {
  it('runs pre-closing from 13:34–13:35, TAL from 13:44–13:45 and closes at 13:50', () => {
    const { phases, runUntil, feed } = setup(istToEpoch('2026-12-11', '13:30'));
    runUntil(istToEpoch('2026-12-11', '13:44'));
    expect(feed.getSession().phase).toBe('PRE_CLOSING_AND_CLOSING_AUCTION');
    runUntil(istToEpoch('2026-12-11', '13:47'));
    expect(feed.getSession().phase).toBe('TAL');
    runUntil(istToEpoch('2026-12-11', '13:51'));
    expect(phases).toEqual(['PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL', 'CLOSED']);
  });

  it('replay mode fast-forwards the weekend to Monday pre-open', () => {
    const { clock, feed } = setup(istToEpoch('2026-12-11', '14:00'), true);
    feed.tick();
    expect(clock.now()).toBe(istToEpoch('2026-12-14', '09:23'));
    expect(feed.getSession().localDate).toBe('2026-12-14');
  });
});

describe('orders through the live simulator', () => {
  it('pre-opening market order fills at the opening auction price', () => {
    const { runUntil, oms, feed } = setup(istToEpoch('2026-12-07', '09:20'));
    runUntil(istToEpoch('2026-12-07', '09:30'));
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 10 });
    expect(o.status).toBe('WORKING');
    runUntil(istToEpoch('2026-12-07', '10:01'));
    const filled = oms.getOrder(o.id)!;
    expect(filled.status).toBe('FILLED');
    expect(filled.avgFillPrice).toBe(feed.getQuote('TEVA')!.open);
    expect(oms.getFills()[0]?.liquidity).toBe('OPENING_AUCTION');
  });

  it('TAL order fills at the official closing price', () => {
    const { runUntil, oms, feed } = setup(istToEpoch('2026-12-07', '17:00'));
    runUntil(istToEpoch('2026-12-07', '17:26'));
    const close = feed.getQuote('NICE')!.closingPrice!;
    const o = oms.place({ symbol: 'NICE', side: 'BUY', type: 'TAL', quantity: 5 });
    expect(o).toMatchObject({ status: 'FILLED', avgFillPrice: close });
  });

  it('a shock-triggered halt blocks market orders, then trading resumes', () => {
    const { runUntil, oms, feed } = setup(istToEpoch('2026-12-07', '11:00'));
    runUntil(istToEpoch('2026-12-07', '11:01'));
    feed.simulateShock('TSEM', -14);
    expect(feed.getHalt('TSEM')).not.toBeNull();
    expect(oms.place({ symbol: 'TSEM', side: 'BUY', type: 'MARKET', quantity: 5 }).status).toBe('REJECTED');
    runUntil(istToEpoch('2026-12-07', '11:07'));
    expect(feed.getHalt('TSEM')).toBeNull();
    expect(oms.place({ symbol: 'TSEM', side: 'BUY', type: 'MARKET', quantity: 5 }).status).toBe('FILLED');
  });
});
