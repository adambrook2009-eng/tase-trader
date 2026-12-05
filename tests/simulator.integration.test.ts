/**
 * End-to-end replay of TASE sessions through the real simulator, feed, broker and OMS.
 */
import { describe, expect, it } from 'vitest';
import type { TradingPhase } from '../src/shared/types';
import { SimulatedBroker } from '../src/server/broker-adapter/simulated-broker';
import { istToEpoch, ManualClock, MarketSchedule } from '../src/server/market-schedule';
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
  const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, { seed: 42, shockRatePerHour: 0, circuitBreaker: new CircuitBreaker() });
  const feed = new SimulatedMarketFeed(sim, new MarketSchedule(), clock, { tickMs: 500, skipClosedPeriods });
  const fees = new CommissionFeeModel(10, 5);
  const broker = new SimulatedBroker(feed, fees);
  const oms = new OrderManager({ broker, market: feed, portfolio: new Portfolio(250_000), fees, limits: DEFAULT_RISK_LIMITS });
  const phases: TradingPhase[] = [];
  feed.on('phase', (_from, to) => phases.push(to));
  const runUntil = (t: number, step = 30_000) => {
    while (clock.now() < t) {
      clock.set(Math.min(t, clock.now() + step));
      feed.tick();
    }
  };
  return { clock, feed, oms, phases, runUntil };
}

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
  it('runs closing auction at 13:34, TAL at 13:45 and closes at 13:50', () => {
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
    runUntil(istToEpoch('2026-12-07', '10:16'));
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
