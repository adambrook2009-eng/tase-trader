import { describe, expect, it } from 'vitest';
import type { Fill } from '../src/shared/types';
import { istToEpoch } from '../src/server/market-schedule';
import { CommissionFeeModel } from '../src/server/portfolio-tax/fees';
import { Portfolio } from '../src/server/portfolio-tax/portfolio';
import { CapitalGainsTaxCalculator, computeRealGain, StaticCpiProvider } from '../src/server/portfolio-tax/tax';
import { makeOms } from './helpers/fake-feed';

let n = 0;
const fill = (side: 'BUY' | 'SELL', qty: number, price: number, fee: number, ts = istToEpoch('2026-06-01', '12:00'), symbol = 'TEVA'): Fill => ({
  id: `F${++n}`,
  orderId: `O${n}`,
  symbol,
  side,
  qty,
  price,
  fee,
  ts,
  phase: 'CONTINUOUS_TRADING',
  liquidity: 'CONTINUOUS',
});

describe('fees', () => {
  it('applies the minimum and rate per order, incrementally across fills', () => {
    const f = new CommissionFeeModel(10, 5);
    expect(f.estimate(1000)).toBe(5);
    expect(f.estimate(100_000)).toBe(100);
    const first = f.incremental(0, 0, 1000);
    expect(first).toBe(5);
    expect(f.incremental(1000, first, 99_000)).toBe(95);
  });
});

describe('portfolio P&L (FIFO, fee-inclusive)', () => {
  it('tracks cash, average cost and realised P&L', () => {
    const p = new Portfolio(250_000);
    p.applyFill(fill('BUY', 100, 50, 5));
    expect(p.cash).toBe(244_995);
    p.applyFill(fill('BUY', 100, 60, 6));
    const [pos] = p.getPositions(() => 65);
    expect(pos?.avgPrice).toBeCloseTo(55.055, 4);
    expect(pos?.unrealizedPnl).toBeCloseTo(200 * 65 - 11_011, 2);

    const realized = p.applyFill(fill('SELL', 150, 70, 10.5));
    // lot1: 100 × (69.93 − 50.05) = 1988 ; lot2: 50 × (69.93 − 60.06) = 493.5
    expect(realized.map((t) => t.nominalGain)).toEqual([1988, 493.5]);
    expect(p.positionQty('TEVA')).toBe(50);
    const [after] = p.getPositions(() => 70);
    expect(after?.costBasis).toBe(3003);
    expect(after?.realizedPnl).toBe(2481.5);
    expect(p.cash).toBe(244_995 - 6006 + 10_500 - 10.5);
  });

  it('refuses to sell more than held', () => {
    const p = new Portfolio(1000);
    p.applyFill(fill('BUY', 5, 10, 0));
    expect(() => p.applyFill(fill('SELL', 6, 10, 0))).toThrow(/exceeds position/);
  });

  it('previewSell does not mutate state', () => {
    const p = new Portfolio(10_000);
    p.applyFill(fill('BUY', 10, 100, 0));
    expect(p.previewSell('TEVA', 10, 110, 0, Date.now())[0]?.nominalGain).toBe(100);
    expect(p.positionQty('TEVA')).toBe(10);
    expect(p.realizedTrades()).toHaveLength(0);
  });
});

describe('Israeli capital gains tax estimate (25%)', () => {
  it('taxes net realised gains at 25% and offsets same-year losses', () => {
    const p = new Portfolio(250_000);
    p.applyFill(fill('BUY', 100, 50, 5));
    p.applyFill(fill('BUY', 100, 60, 6));
    p.applyFill(fill('SELL', 150, 70, 10.5));
    const tax = p.tax.summarize(p.realizedTrades(), 2026);
    expect(tax.rate).toBe(0.25);
    expect(tax.netTaxableGain).toBe(2481.5);
    expect(tax.estimatedTax).toBe(620.38);

    p.applyFill(fill('SELL', 50, 40, 5)); // proceeds 1995 − cost 3003 = −1008
    const after = p.tax.summarize(p.realizedTrades(), 2026);
    expect(after.realizedRealGain).toBe(1473.5);
    expect(after.estimatedTax).toBe(368.38);
    expect(after.disclaimer).toMatch(/not tax advice/);
  });

  it('nets losses to zero tax and reports the carry-forward', () => {
    const p = new Portfolio(10_000);
    p.applyFill(fill('BUY', 100, 50, 0));
    p.applyFill(fill('SELL', 100, 45, 0));
    const t = p.tax.summarize(p.realizedTrades(), 2026);
    expect(t.estimatedTax).toBe(0);
    expect(t.lossCarryForward).toBe(500);
  });

  it('separates tax years by the IST sale date', () => {
    const p = new Portfolio(10_000);
    p.applyFill(fill('BUY', 10, 100, 0, istToEpoch('2026-12-20', '12:00')));
    p.applyFill(fill('SELL', 10, 120, 0, istToEpoch('2027-01-04', '12:00')));
    expect(p.tax.summarize(p.realizedTrades(), 2026).estimatedTax).toBe(0);
    expect(p.tax.summarize(p.realizedTrades(), 2027).estimatedTax).toBe(50);
  });

  it('exempts the inflationary amount (real gain) using CPI', () => {
    const cpi = new StaticCpiProvider([
      { month: '2026-01', value: 100 },
      { month: '2026-07', value: 103 },
    ]);
    const p = new Portfolio(100_000, cpi, new CapitalGainsTaxCalculator(0.25));
    p.applyFill(fill('BUY', 1000, 10, 0, istToEpoch('2026-01-15', '12:00')));
    const [t] = p.applyFill(fill('SELL', 1000, 12, 0, istToEpoch('2026-07-15', '12:00')));
    expect(t).toMatchObject({ nominalGain: 2000, inflationaryAmount: 300, realGain: 1700 });
    expect(p.tax.summarize(p.realizedTrades(), 2026).estimatedTax).toBe(425);
  });

  it('inflation cannot turn a nominal gain into a loss; nominal losses are kept', () => {
    expect(computeRealGain(10_000, 10_200, 100, 103)).toEqual({ nominalGain: 200, inflationaryAmount: 200, realGain: 0 });
    expect(computeRealGain(10_000, 9_000, 100, 103)).toEqual({ nominalGain: -1000, inflationaryAmount: 0, realGain: -1000 });
  });

  it('OMS preview shows the marginal tax impact of a sale', () => {
    const { feed, oms } = makeOms();
    oms.place({ symbol: 'TEVA', side: 'BUY', type: 'MARKET', quantity: 100 }); // ~68.42
    feed.setQuote('TEVA', { last: 78.4, bids: [{ price: 78.4, qty: 1000 }] });
    const p = oms.preview({ symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 100 });
    expect(p.check.ok).toBe(true);
    expect(p.taxImpact?.estRealizedGain).toBeGreaterThan(980);
    expect(p.taxImpact?.estTax).toBeCloseTo((p.taxImpact?.estRealizedGain ?? 0) * 0.25, 1);
  });
});
