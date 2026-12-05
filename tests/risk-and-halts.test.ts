import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../src/server/market-stream/circuit-breaker';
import { DEFAULT_INSTRUMENTS } from '../src/server/market-stream/instruments';
import { MarketSimulator } from '../src/server/market-stream/simulator';
import { istToEpoch } from '../src/server/market-schedule';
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
    expect(oms.place({ symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 1 }).statusReason).toMatch(/short selling disabled/);
    oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 100 });
    oms.place({ symbol: 'TEVA', side: 'SELL', type: 'LIMIT', quantity: 80, limitPrice: 80 }); // rests
    expect(oms.availableQty('TEVA')).toBe(20);
    expect(oms.place({ symbol: 'TEVA', side: 'SELL', type: 'LIMIT', quantity: 30, limitPrice: 80 }).status).toBe('REJECTED');
  });

  it('validates quantity, required prices and tick size', () => {
    const { oms } = makeOms();
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 0, limitPrice: 68 }).statusReason).toMatch(/positive whole number/);
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10 }).statusReason).toMatch(/Limit price is required/);
    expect(oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 68.415 }).statusReason).toMatch(/tick size/);
    expect(oms.place({ symbol: 'NOPE', side: 'BUY', type: 'MARKET', quantity: 10 }).statusReason).toMatch(/Unknown instrument/);
  });

  it('warns on fat-finger limit prices without rejecting', () => {
    const { oms } = makeOms();
    const p = oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 50 });
    expect(p.check.ok).toBe(true);
    expect(p.check.warnings.join()).toMatch(/fat-finger/);
  });
});

describe('circuit breaker — unit', () => {
  it('halts a symbol beyond the band, expires, and re-centres the band', () => {
    const cb = new CircuitBreaker({ stockThresholdPct: 10, stockHaltMs: 300_000, indexThresholdPct: 5, indexHaltMs: 900_000 });
    cb.resetSession([['X', 100]], 3400);
    expect(cb.checkPrice('X', 109, 0)).toBeNull();
    const e = cb.checkPrice('X', 110.5, 1000);
    expect(e?.kind).toBe('HALT');
    expect(cb.getHalt('X', 2000)?.until).toBe(301_000);
    expect(cb.checkPrice('X', 150, 2000)).toBeNull(); // already halted
    expect(cb.expire(301_000).map((x) => x.kind)).toEqual(['RESUME']);
    expect(cb.getHalt('X', 301_000)).toBeNull();
    expect(cb.checkPrice('X', 115, 302_000)).toBeNull(); // band re-centred at 110.5
    expect(cb.checkPrice('X', 122, 303_000)?.kind).toBe('HALT');
  });

  it('halts the whole market when TA-35 moves beyond the index threshold', () => {
    const cb = new CircuitBreaker({ stockThresholdPct: 10, stockHaltMs: 300_000, indexThresholdPct: 5, indexHaltMs: 900_000 });
    cb.resetSession([['A', 10]], 3400);
    expect(cb.checkIndex(3240, 0)).toBeNull();
    expect(cb.checkIndex(3220, 0)?.scope).toBe('MARKET');
    expect(cb.getHalt('A', 1)?.scope).toBe('MARKET');
    expect(cb.getHalt('ANYTHING', 1)).not.toBeNull();
    expect(cb.isMarketHalted(900_001)).toBe(false);
  });

  it('simulator freezes trading on a halted symbol and reopens after the halt', () => {
    const cb = new CircuitBreaker({ stockThresholdPct: 10, stockHaltMs: 5 * 60_000, indexThresholdPct: 50, indexHaltMs: 60_000 });
    const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, { seed: 1, shockRatePerHour: 0, circuitBreaker: cb });
    const t0 = istToEpoch('2026-12-07', '11:00');
    sim.initialize('CONTINUOUS_TRADING', t0);
    const events = sim.applyShock('TEVA', 15, t0);
    expect(events.some((e) => e.kind === 'HALT' && e.symbol === 'TEVA')).toBe(true);
    const frozen = sim.getQuote('TEVA')!.last;
    expect(sim.getQuote('TEVA')!.halt).not.toBeNull();
    sim.step(t0 + 60_000, 60_000);
    expect(sim.getQuote('TEVA')!.last).toBe(frozen);
    const resumed = sim.step(t0 + 5 * 60_000 + 1, 4 * 60_000);
    expect(resumed.some((e) => e.kind === 'RESUME' && e.symbol === 'TEVA')).toBe(true);
    expect(sim.getQuote('TEVA')!.halt).toBeNull();
  });
});

describe('circuit breaker — OMS behaviour', () => {
  it('blocks aggressive market orders on a halted ticker', () => {
    const { feed, oms } = makeOms();
    feed.setHalt('TEVA', true);
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 10 });
    expect(o.status).toBe('REJECTED');
    expect(o.statusReason).toMatch(/HALTED/);
    expect(oms.preview({ symbol: 'TEVA', side: 'BUY', type: 'STOP', quantity: 10, stopPrice: 70 }).check.ok).toBe(false);
    // Other symbols are unaffected
    expect(oms.place({ symbol: 'BEZQ', side: 'BUY', type: 'MARKET', quantity: 10 }).status).toBe('FILLED');
  });

  it('holds limit orders as HALTED and resumes them when trading reopens', () => {
    const { feed, oms } = makeOms();
    feed.setHalt('TEVA', true);
    const held = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 68.5 });
    expect(held.status).toBe('HALTED');
    expect(held.warnings.join()).toMatch(/held until trading resumes/);
    feed.tick();
    expect(oms.getOrder(held.id)?.status).toBe('HALTED');
    feed.setHalt('TEVA', false);
    feed.tick();
    expect(oms.getOrder(held.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.42 });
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
