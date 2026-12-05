import { describe, expect, it } from 'vitest';
import { CircuitBreaker, DEFAULT_CIRCUIT_BREAKER, END_OF_DAY } from '../src/server/market-stream/circuit-breaker';
import { DEFAULT_INSTRUMENTS } from '../src/server/market-stream/instruments';
import { MarketSimulator } from '../src/server/market-stream/simulator';
import { istToEpoch, MarketSchedule, TradingCalendar } from '../src/server/market-schedule';
import { makeOms } from './helpers/fake-feed';

describe('pre-trade risk limits', () => {
  it('rejects orders above the max quantity', () => {
    const { oms } = makeOms({ limits: { maxOrderQty: 1000 } });
    const o = oms.place({ symbol: 'BEZQ', side: 'BUY', type: 'LIMIT', quantity: 1001, limitPrice: 6.5 });
    expect(o.status).toBe('REJECTED');
    expect(o.statusReason).toMatch(/exceeds max order size/);
  });

  it('rejects orders above the max notional', () => {
    const { oms } = makeOms({ limits: { maxOrderNotional: 10_000 } });
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 200, limitPrice: 68.4 });
    expect(o.statusReason).toMatch(/exceeds max order value/);
  });

  it('rejects buys beyond buying power, counting cash reserved by working orders', () => {
    const { oms } = makeOms({ cash: 10_000 });
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 200, limitPrice: 68.4 }).statusReason).toMatch(/Insufficient buying power/);
    const resting = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 60 });
    expect(resting.status).toBe('WORKING');
    expect(oms.buyingPower()).toBeLessThan(10_000 - 6000);
    const second = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 70, limitPrice: 60 });
    expect(second.status).toBe('REJECTED');
  });

  it('rejects short sales and sells exceeding the uncommitted position', () => {
    const { oms } = makeOms();
    expect(oms.place({ symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 10 }).statusReason).toMatch(/short selling disabled/);
    oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 100 });
    oms.place({ symbol: 'TEVA', side: 'SELL', type: 'LIMIT', quantity: 80, limitPrice: 80 }); // rests
    expect(oms.availableQty('TEVA')).toBe(20);
    expect(oms.place({ symbol: 'TEVA', side: 'SELL', type: 'LIMIT', quantity: 30, limitPrice: 80 }).status).toBe('REJECTED');
  });

  it('validates quantity, required prices and the price-dependent tick size', () => {
    const { oms } = makeOms();
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 0, limitPrice: 68 }).statusReason).toMatch(/positive whole number/);
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 0 }).statusReason).toMatch(/Limit price is required/);
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 68.415 }).statusReason).toMatch(/tick size at this price is 0.01/);
    // Below ₪10 the tick is 0.001 (0.1 agora): 6.493 is valid for BEZQ, 6.4935 is not
    expect(oms.preview({ symbol: 'BEZQ', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 6.493 }).check.ok).toBe(true);
    expect(oms.preview({ symbol: 'BEZQ', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 6.4935 }).check.errors.join()).toMatch(/0.001/);
    expect(oms.place({ symbol: 'NOPE', side: 'BUY', type: 'MARKET', quantity: 10 }).statusReason).toMatch(/Unknown instrument/);
  });

  it('enforces the TASE minimum order value (₪500 for shares) in continuous trading only', () => {
    const { oms } = makeOms();
    const small = oms.place({ symbol: 'BEZQ', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 6.5 });
    expect(small.status).toBe('REJECTED');
    expect(small.statusReason).toMatch(/minimum order value is ₪500/);
    const pre = makeOms({ phase: 'PRE_OPENING' });
    expect(pre.oms.preview({ symbol: 'BEZQ', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 6.5 }).check.ok).toBe(true);
  });

  it('pre-opening: limit prices must be within ±35% of the base price', () => {
    const { oms } = makeOms({ phase: 'PRE_OPENING' });
    expect(oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 92 }).check.ok).toBe(true);
    const far = oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 93 });
    expect(far.check.errors.join()).toMatch(/within ±35% of the base price/);
  });

  it('warns on fat-finger limit prices without rejecting', () => {
    const { oms } = makeOms();
    const p = oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 60 });
    expect(p.check.ok).toBe(true);
    expect(p.check.warnings.join()).toMatch(/fat-finger/);
  });
});

const ref = (symbol: string, basePrice: number, cls: 'TA35' | 'NON_TAMAR' | 'GOV_BOND' = 'TA35') => ({
  symbol,
  basePrice,
  cls,
  equityMarket: cls !== 'GOV_BOND',
});

describe('volatility safeguard (TASE price tolerance table)', () => {
  it('TA-35 share: dynamic 4% vs last trade → trade blocked, 5–6 min interruption', () => {
    const cb = new CircuitBreaker(DEFAULT_CIRCUIT_BREAKER, () => 0);
    cb.resetSession([ref('X', 100)], 4000);
    expect(cb.checkTrade('X', 103.9, 100, 0)).toBeNull();
    const e = cb.checkTrade('X', 104, 100, 1000);
    expect(e).toMatchObject({ kind: 'HALT', scope: 'SYMBOL', symbol: 'X' });
    expect(e?.halt.reason).toMatch(/dynamic 4%/);
    expect(cb.getHalt('X', 2000)?.until).toBe(1000 + 5 * 60_000);
    expect(cb.checkTrade('X', 150, 100, 2000)).toBeNull(); // already interrupted
    expect(cb.expire(1000 + 5 * 60_000).map((x) => x.kind)).toEqual(['RESUME']);
  });

  it('TA-35 share: static 7% vs the last auction price', () => {
    const cb = new CircuitBreaker(DEFAULT_CIRCUIT_BREAKER, () => 1);
    cb.resetSession([ref('X', 100)], 4000);
    expect(cb.checkTrade('X', 106.9, 103.5, 0)).toBeNull();
    const e = cb.checkTrade('X', 107, 104, 0);
    expect(e?.halt.reason).toMatch(/static 7%/);
    expect(e?.halt.until).toBe(6 * 60_000);
    // A re-opening auction re-bases the static reference
    cb.expire(6 * 60_000);
    cb.setStaticReference('X', 107);
    expect(cb.checkTrade('X', 110, 107, 7 * 60_000)).toBeNull();
  });

  it('uses the tolerance row of the security class (non-Tamar 12%/10%, government bonds 2.5%/1%)', () => {
    const cb = new CircuitBreaker(DEFAULT_CIRCUIT_BREAKER, () => 0);
    cb.resetSession([ref('S', 100, 'NON_TAMAR'), ref('G', 100, 'GOV_BOND')], 4000);
    expect(cb.checkTrade('S', 109.9, 100, 0)).toBeNull();
    expect(cb.checkTrade('S', 110, 100, 0)?.kind).toBe('HALT');
    expect(cb.checkTrade('G', 100.99, 100, 0)).toBeNull();
    expect(cb.checkTrade('G', 101, 100, 0)?.kind).toBe('HALT');
  });
});

describe('TA-35 circuit breakers', () => {
  it('continuous: ≥ 8% → equities halted 30 min (bonds unaffected); once per day; ≥ 12% → rest of day', () => {
    const cb = new CircuitBreaker();
    cb.resetSession([ref('A', 10), ref('G', 100, 'GOV_BOND')], 4000);
    expect(cb.checkIndex(4000 * 0.921, 0, 'CONTINUOUS_TRADING')).toBeNull();
    const first = cb.checkIndex(4000 * 0.919, 0, 'CONTINUOUS_TRADING');
    expect(first).toMatchObject({ kind: 'HALT', scope: 'MARKET' });
    expect(first?.halt.until).toBe(30 * 60_000);
    expect(cb.getHalt('A', 1)?.scope).toBe('MARKET');
    expect(cb.getHalt('G', 1)).toBeNull();
    expect(cb.expire(30 * 60_000).map((x) => x.scope)).toEqual(['MARKET']);
    expect(cb.checkIndex(4000 * 0.91, 31 * 60_000, 'CONTINUOUS_TRADING')).toBeNull(); // first breaker used
    const second = cb.checkIndex(4000 * 0.88, 32 * 60_000, 'CONTINUOUS_TRADING');
    expect(second?.halt.until).toBe(END_OF_DAY);
    expect(cb.getHalt('A', 10 * 3600_000)).not.toBeNull();
  });

  it('pre-closing: only a move above 12% halts (for the rest of the day)', () => {
    const cb = new CircuitBreaker();
    cb.resetSession([ref('A', 10)], 4000);
    expect(cb.checkIndex(4000 * 1.1, 0, 'PRE_CLOSING_AND_CLOSING_AUCTION')).toBeNull();
    expect(cb.checkIndex(4000 * 1.121, 0, 'PRE_CLOSING_AND_CLOSING_AUCTION')?.halt.until).toBe(END_OF_DAY);
  });

  it('no first breaker in continuous trading after a pre-opening postponement', () => {
    const cb = new CircuitBreaker();
    cb.resetSession([ref('A', 10)], 4000);
    cb.markFirstBreakerUsed();
    expect(cb.checkIndex(4000 * 0.9, 0, 'CONTINUOUS_TRADING')).toBeNull();
  });
});

describe('simulator — volatility interruption', () => {
  it('blocks the breaching trade, holds the share, then re-opens through an auction', () => {
    const schedule = new MarketSchedule(new TradingCalendar(), undefined, { randomizeWindows: false });
    const cb = new CircuitBreaker(DEFAULT_CIRCUIT_BREAKER, () => 0);
    const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, { seed: 1, shockRatePerHour: 0, circuitBreaker: cb, schedule });
    const t0 = istToEpoch('2026-12-07', '11:00');
    sim.initialize(t0);
    const before = sim.getQuote('TEVA')!.last;
    const events = sim.applyShock('TEVA', 6, t0);
    expect(events.some((e) => e.kind === 'HALT' && e.symbol === 'TEVA')).toBe(true);
    const q = sim.getQuote('TEVA')!;
    expect(q.last).toBe(before); // the breaching trade did not execute
    expect(q.halt?.reason).toMatch(/Volatility interruption/);
    expect(q.indicativePrice).toBeGreaterThan(before * 1.05);
    sim.step(t0 + 60_000, 60_000);
    expect(sim.getQuote('TEVA')!.last).toBe(before);
    const resumed = sim.step(t0 + 5 * 60_000, 4 * 60_000);
    expect(resumed.some((e) => e.kind === 'RESUME' && e.symbol === 'TEVA')).toBe(true);
    const auction = resumed.find((e) => e.kind === 'AUCTION' && e.symbol === 'TEVA');
    expect(auction).toMatchObject({ liquidity: 'REOPENING_AUCTION' });
    expect(sim.getQuote('TEVA')!.halt).toBeNull();
    const reopenPrice = auction && auction.kind === 'AUCTION' ? auction.price : NaN;
    expect(reopenPrice).toBeGreaterThan(before * 1.04);
    expect(cb.getStaticReference('TEVA')).toBe(reopenPrice);
  });
});

describe('halts — OMS behaviour', () => {
  it('blocks market-type orders on a halted ticker', () => {
    const { feed, oms } = makeOms();
    feed.setHalt('TEVA', true);
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 10 });
    expect(o.status).toBe('REJECTED');
    expect(o.statusReason).toMatch(/HALTED/);
    expect(oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'STOP', quantity: 10, stopPrice: 70 }).check.ok).toBe(false);
    // Other symbols are unaffected
    expect(oms.place({ symbol: 'BEZQ', side: 'BUY', type: 'MARKET', quantity: 100 }).status).toBe('FILLED');
  });

  it('holds limit orders as HALTED and executes them in the re-opening auction', () => {
    const { feed, oms } = makeOms();
    feed.setHalt('TEVA', true);
    const held = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 68.5 });
    const away = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 60 });
    expect(held.status).toBe('HALTED');
    expect(held.warnings.join()).toMatch(/held until trading resumes/);
    feed.tick();
    expect(oms.getOrder(held.id)?.status).toBe('HALTED');
    feed.reopen('TEVA', 68.45);
    expect(oms.getOrder(held.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.45 });
    expect(oms.getFills().at(-1)?.liquidity).toBe('REOPENING_AUCTION');
    expect(oms.getOrder(away.id)?.status).toBe('WORKING');
  });

  it('moves already-working orders to HALTED when a halt starts', () => {
    const { feed, oms } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 60 });
    expect(o.status).toBe('WORKING');
    feed.setHalt('TEVA', true);
    feed.tick();
    expect(oms.getOrder(o.id)?.status).toBe('HALTED');
    feed.setHalt('TEVA', false);
    feed.tick();
    expect(oms.getOrder(o.id)?.status).toBe('WORKING');
  });
});
