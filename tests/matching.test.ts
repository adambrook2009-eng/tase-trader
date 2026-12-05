import { describe, expect, it } from 'vitest';
import {
  auctionExecutable,
  phaseOrderPolicy,
  stopTriggered,
  sweepBook,
  talExecutable,
} from '../src/server/oms/matching';

describe('phase order policy', () => {
  it('rejects everything while CLOSED', () => {
    for (const t of ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT', 'TAL'] as const) expect(phaseOrderPolicy(t, 'CLOSED').allowed).toBe(false);
  });

  it('accepts market/limit in PRE_OPENING with an auction warning, rejects TAL', () => {
    expect(phaseOrderPolicy('LIMIT', 'PRE_OPENING')).toMatchObject({ allowed: true });
    expect(phaseOrderPolicy('MARKET', 'PRE_OPENING').warning).toMatch(/opening auction/);
    expect(phaseOrderPolicy('TAL', 'PRE_OPENING').allowed).toBe(false);
  });

  it('rejects TAL orders during continuous trading', () => {
    expect(phaseOrderPolicy('TAL', 'CONTINUOUS_TRADING').allowed).toBe(false);
    expect(phaseOrderPolicy('STOP_LIMIT', 'CONTINUOUS_TRADING').allowed).toBe(true);
  });

  it('continuous: market orders warn that the remainder becomes a limit order', () => {
    expect(phaseOrderPolicy('MARKET', 'CONTINUOUS_TRADING').warning).toMatch(/limit order at the last trade price/);
  });

  it('pre-closing accepts only LMT and TAL; TAL accepts only TAL orders', () => {
    expect(phaseOrderPolicy('LIMIT', 'PRE_CLOSING_AND_CLOSING_AUCTION').allowed).toBe(true);
    expect(phaseOrderPolicy('TAL', 'PRE_CLOSING_AND_CLOSING_AUCTION').warning).toMatch(/held/);
    for (const t of ['MARKET', 'STOP', 'STOP_LIMIT'] as const) expect(phaseOrderPolicy(t, 'PRE_CLOSING_AND_CLOSING_AUCTION').allowed).toBe(false);
    expect(phaseOrderPolicy('TAL', 'TAL')).toMatchObject({ allowed: true });
    for (const t of ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT'] as const) expect(phaseOrderPolicy(t, 'TAL').allowed).toBe(false);
  });
});

describe('book sweeping', () => {
  const asks = () => [
    { price: 10.0, qty: 100 },
    { price: 10.01, qty: 200 },
    { price: 10.05, qty: 500 },
  ];

  it('walks levels best-first for a market order', () => {
    expect(sweepBook('BUY', 250, null, asks())).toEqual([
      { qty: 100, price: 10.0 },
      { qty: 150, price: 10.01 },
    ]);
  });

  it('stops at the limit price (partial fill)', () => {
    expect(sweepBook('BUY', 1000, 10.01, asks())).toEqual([
      { qty: 100, price: 10.0 },
      { qty: 200, price: 10.01 },
    ]);
  });

  it('consumes liquidity in place so it cannot be taken twice', () => {
    const book = asks();
    sweepBook('BUY', 100, null, book);
    expect(sweepBook('BUY', 50, null, book)).toEqual([{ qty: 50, price: 10.01 }]);
  });

  it('sell limit only hits bids at or above the limit', () => {
    const bids = [{ price: 9.99, qty: 100 }, { price: 9.95, qty: 100 }];
    expect(sweepBook('SELL', 500, 9.97, bids)).toEqual([{ qty: 100, price: 9.99 }]);
  });
});

describe('auction / TAL / stop rules', () => {
  it('auction: market always executes; limits only when marketable', () => {
    expect(auctionExecutable({ side: 'BUY', type: 'MARKET' }, 50)).toBe(true);
    expect(auctionExecutable({ side: 'BUY', type: 'LIMIT', limitPrice: 49.9 }, 50)).toBe(false);
    expect(auctionExecutable({ side: 'SELL', type: 'LIMIT', limitPrice: 49.9 }, 50)).toBe(true);
  });

  it('TAL executes only at the closing price for compatible orders', () => {
    expect(talExecutable({ side: 'BUY', type: 'TAL' }, 50)).toBe(true);
    expect(talExecutable({ side: 'BUY', type: 'LIMIT', limitPrice: 50 }, 50)).toBe(true);
    expect(talExecutable({ side: 'BUY', type: 'LIMIT', limitPrice: 49.99 }, 50)).toBe(false);
    expect(talExecutable({ side: 'SELL', type: 'STOP' }, 50)).toBe(false);
  });

  it('stop triggers on last price crossing', () => {
    expect(stopTriggered('BUY', 100, 99.99)).toBe(false);
    expect(stopTriggered('BUY', 100, 100)).toBe(true);
    expect(stopTriggered('SELL', 100, 100.01)).toBe(false);
    expect(stopTriggered('SELL', 100, 99.5)).toBe(true);
  });
});
