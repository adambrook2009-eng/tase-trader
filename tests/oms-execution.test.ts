/**
 * OMS + SimulatedBroker + Portfolio integration across PRE_OPENING, CONTINUOUS_TRADING, TAL and close.
 */
import { describe, expect, it } from 'vitest';
import { makeOms } from './helpers/fake-feed';

describe('PRE_OPENING → opening auction', () => {
  it('queues orders without executing, then uncrosses at the single opening price', () => {
    const { feed, oms, portfolio } = makeOms({ phase: 'PRE_OPENING' });
    feed.setQuote('TEVA', { last: 68.4, indicativePrice: 68.5 });

    const lim = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 69 });
    const mkt = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 50 });
    const away = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 60 });

    for (const o of [lim, mkt, away]) {
      expect(o.status).toBe('WORKING');
      expect(o.statusReason).toMatch(/opening auction/);
    }
    expect(lim.warnings.join()).toMatch(/opening auction/);

    feed.tick(); // ticks during pre-opening never execute
    expect(oms.getFills()).toHaveLength(0);

    feed.setPhase('OPENING_AUCTION');
    feed.setQuote('TEVA', { last: 68.5, open: 68.5 });
    feed.setPhase('CONTINUOUS_TRADING');

    expect(oms.getOrder(lim.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.5 });
    expect(oms.getOrder(mkt.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.5 });
    expect(oms.getOrder(away.id)?.status).toBe('WORKING');
    expect(oms.getFills().every((f) => f.liquidity === 'OPENING_AUCTION' && f.price === 68.5)).toBe(true);
    expect(portfolio.positionQty('TEVA')).toBe(150);
  });

  it('arms stop orders only once continuous trading starts', () => {
    const { feed, oms } = makeOms({ phase: 'PRE_OPENING' });
    const stop = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'STOP', quantity: 10, stopPrice: 68.0 });
    expect(stop.status).toBe('PENDING');
    feed.setQuote('TEVA', { last: 68.4, open: 68.4 });
    feed.setPhase('OPENING_AUCTION');
    feed.setPhase('CONTINUOUS_TRADING');
    expect(oms.getOrder(stop.id)?.status).toBe('PENDING'); // not part of the uncross
    feed.tick();
    expect(oms.getOrder(stop.id)?.status).toBe('FILLED');
  });
});

describe('CONTINUOUS_TRADING', () => {
  it('market order sweeps the book across levels', () => {
    const { oms, portfolio } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 500 });
    expect(o.status).toBe('FILLED');
    const fills = oms.getFills();
    expect(fills.map((f) => [f.qty, f.price])).toEqual([[300, 68.42], [200, 68.43]]);
    expect(o.avgFillPrice).toBeCloseTo((300 * 68.42 + 200 * 68.43) / 500, 6);
    // 10 bps commission on the whole order, charged incrementally
    expect(o.fees).toBeCloseTo((300 * 68.42 + 200 * 68.43) * 0.001, 2);
    expect(portfolio.positionQty('TEVA')).toBe(500);
  });

  it('limit order partially fills, keeps working, then completes on a later tick', () => {
    const { feed, oms } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 800, limitPrice: 68.43 });
    expect(o.status).toBe('PARTIALLY_FILLED');
    expect(o.filledQty).toBe(700);

    feed.setQuote('TEVA', { last: 68.4, asks: [{ price: 68.4, qty: 1000 }] });
    feed.tick();
    expect(oms.getOrder(o.id)).toMatchObject({ status: 'FILLED', filledQty: 800 });
  });

  it('two orders in the same market update cannot consume the same liquidity', () => {
    const { oms } = makeOms();
    oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 300 });
    const second = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 100 });
    expect(second.avgFillPrice).toBe(68.43);
  });

  it('stop order triggers on the last price and executes', () => {
    const { feed, oms } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'STOP', quantity: 100, stopPrice: 68.6 });
    expect(o.status).toBe('PENDING');
    feed.setQuote('TEVA', { last: 68.55 });
    feed.tick();
    expect(oms.getOrder(o.id)?.status).toBe('PENDING');
    feed.setQuote('TEVA', { last: 68.62, asks: [{ price: 68.63, qty: 1000 }] });
    feed.tick();
    expect(oms.getOrder(o.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.63 });
  });

  it('rejects TAL orders outside the TAL phase', () => {
    const { oms } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'TAL', quantity: 10 });
    expect(o.status).toBe('REJECTED');
    expect(o.statusReason).toMatch(/only during the TAL phase/);
  });

  it('user cancel moves a working order to CANCELLED and releases reserved cash', () => {
    const { oms } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 60 });
    expect(oms.reservedCash()).toBeGreaterThan(6000);
    expect(oms.cancel(o.id).status).toBe('CANCELLED');
    expect(oms.reservedCash()).toBe(0);
  });
});

describe('closing auction & TAL', () => {
  function intoTal() {
    const ctx = makeOms({ cash: 250_000 });
    const { oms, feed } = ctx;
    oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 300 }); // position for sells
    const stop = oms.place({ symbol: 'TEVA', side: 'SELL', type: 'STOP', quantity: 50, stopPrice: 60 });
    feed.setPhase('PRE_CLOSING_AND_CLOSING_AUCTION');
    const queuedSell = oms.place({ symbol: 'TEVA', side: 'SELL', type: 'LIMIT', quantity: 100, limitPrice: 68.8 });
    feed.setQuote('TEVA', { last: 68.9, closingPrice: 68.9 });
    feed.setPhase('TAL');
    return { ...ctx, stop, queuedSell };
  }

  it('expires untriggered stops at the end of continuous trading', () => {
    const { oms, stop } = intoTal();
    expect(oms.getOrder(stop.id)).toMatchObject({ status: 'CANCELLED' });
    expect(oms.getOrder(stop.id)?.statusReason).toMatch(/expire/);
  });

  it('closing auction uncrosses queued orders at the official closing price', () => {
    const { oms, queuedSell } = intoTal();
    expect(oms.getOrder(queuedSell.id)).toMatchObject({ status: 'FILLED', avgFillPrice: 68.9 });
    expect(oms.getFills().at(-1)?.liquidity).toBe('CLOSING_AUCTION');
  });

  it('TAL orders and market orders execute strictly at the closing price', () => {
    const { oms } = intoTal();
    const tal = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'TAL', quantity: 40 });
    const mkt = oms.place({ symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 20 });
    expect(tal).toMatchObject({ status: 'FILLED', avgFillPrice: 68.9 });
    expect(mkt).toMatchObject({ status: 'FILLED', avgFillPrice: 68.9 });
    expect(oms.getFills().slice(-2).every((f) => f.liquidity === 'TAL' && f.phase === 'TAL')).toBe(true);
  });

  it('TAL rejects limit orders that cannot execute at the closing price, and stops', () => {
    const { oms } = intoTal();
    const lowBuy = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 68.0 });
    expect(lowBuy.status).toBe('REJECTED');
    expect(lowBuy.statusReason).toMatch(/closing price 68.9/);
    const ok = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 69.0 });
    expect(ok).toMatchObject({ status: 'FILLED', avgFillPrice: 68.9 });
    expect(oms.place({ symbol: 'TEVA', side: 'SELL', type: 'STOP', quantity: 10, stopPrice: 60 }).status).toBe('REJECTED');
  });

  it('expires remaining day orders at the close and rejects orders while CLOSED', () => {
    const { oms, feed } = makeOms();
    const o = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 100, limitPrice: 60 });
    feed.setPhase('PRE_CLOSING_AND_CLOSING_AUCTION');
    feed.setQuote('TEVA', { last: 68.9, closingPrice: 68.9 });
    feed.setPhase('TAL');
    expect(oms.getOrder(o.id)?.status).toBe('WORKING');
    feed.setPhase('CLOSED');
    expect(oms.getOrder(o.id)).toMatchObject({ status: 'CANCELLED', statusReason: 'Day order expired at market close' });
    const late = oms.place({ symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 1, limitPrice: 68 });
    expect(late.status).toBe('REJECTED');
    expect(late.statusReason).toMatch(/Market is closed/);
  });
});
