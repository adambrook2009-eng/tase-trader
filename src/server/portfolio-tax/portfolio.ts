/**
 * Cash, positions and P&L. Lots are tracked FIFO; fees are capitalised into the buy cost and
 * deducted from sell proceeds so realised P&L (and the taxable gain) is net of commissions.
 * Long-only cash account (no shorting).
 */
import type { Fill, PortfolioSnapshot, Position, RealizedTrade } from '../../shared/types';
import { round2 } from '../../shared/math';
import { CapitalGainsTaxCalculator, computeRealGain, FlatCpiProvider, type CpiProvider } from './tax';

interface Lot {
  qty: number;
  /** Cost per unit including the buy fee */
  unitCost: number;
  ts: number;
  cpi: number;
}

export class Portfolio {
  private cashBalance: number;
  private readonly lots = new Map<string, Lot[]>();
  private readonly realizedBySymbol = new Map<string, number>();
  private readonly trades: RealizedTrade[] = [];
  private feesPaid = 0;

  constructor(
    readonly startingCash: number,
    private readonly cpi: CpiProvider = new FlatCpiProvider(),
    readonly tax: CapitalGainsTaxCalculator = new CapitalGainsTaxCalculator(),
  ) {
    this.cashBalance = startingCash;
  }

  get cash(): number {
    return this.cashBalance;
  }

  get totalFees(): number {
    return this.feesPaid;
  }

  positionQty(symbol: string): number {
    return (this.lots.get(symbol) ?? []).reduce((a, l) => a + l.qty, 0);
  }

  realizedTrades(): readonly RealizedTrade[] {
    return this.trades;
  }

  applyFill(fill: Fill): RealizedTrade[] {
    this.feesPaid = round2(this.feesPaid + fill.fee);
    if (fill.side === 'BUY') {
      this.cashBalance = round2(this.cashBalance - fill.qty * fill.price - fill.fee);
      const lots = this.lots.get(fill.symbol) ?? [];
      lots.push({ qty: fill.qty, unitCost: (fill.qty * fill.price + fill.fee) / fill.qty, ts: fill.ts, cpi: this.cpi.cpiAt(fill.ts) });
      this.lots.set(fill.symbol, lots);
      return [];
    }
    const held = this.positionQty(fill.symbol);
    if (fill.qty > held) throw new Error(`Sell fill of ${fill.qty} ${fill.symbol} exceeds position ${held}`);
    this.cashBalance = round2(this.cashBalance + fill.qty * fill.price - fill.fee);
    const realized = this.consume(fill.symbol, fill.qty, fill.price, fill.fee, fill.ts, true);
    for (const t of realized) {
      this.realizedBySymbol.set(t.symbol, round2((this.realizedBySymbol.get(t.symbol) ?? 0) + t.nominalGain));
      this.trades.push(t);
    }
    return realized;
  }

  /** What-if: realised trades a sale would produce, without mutating state. */
  previewSell(symbol: string, qty: number, price: number, fee: number, ts: number): RealizedTrade[] {
    const q = Math.min(qty, this.positionQty(symbol));
    if (q <= 0) return [];
    return this.consume(symbol, q, price, fee * (q / qty), ts, false);
  }

  private consume(symbol: string, qty: number, price: number, fee: number, ts: number, mutate: boolean): RealizedTrade[] {
    const lots = this.lots.get(symbol) ?? [];
    const netPerUnit = (qty * price - fee) / qty;
    const cpiSell = this.cpi.cpiAt(ts);
    const out: RealizedTrade[] = [];
    let remaining = qty;
    let i = 0;
    const working = mutate ? lots : lots.map((l) => ({ ...l }));
    while (remaining > 0 && i < working.length) {
      const lot = working[i]!;
      const take = Math.min(remaining, lot.qty);
      const cost = round2(take * lot.unitCost);
      const proceeds = round2(take * netPerUnit);
      const g = computeRealGain(cost, proceeds, lot.cpi, cpiSell);
      out.push({ symbol, qty: take, buyTs: lot.ts, sellTs: ts, costBasis: cost, proceeds, ...g });
      lot.qty -= take;
      remaining -= take;
      if (lot.qty === 0) i++;
    }
    if (mutate) {
      const left = working.filter((l) => l.qty > 0);
      if (left.length) this.lots.set(symbol, left);
      else this.lots.delete(symbol);
    }
    return out;
  }

  getPositions(mark: (symbol: string) => number | undefined): Position[] {
    const symbols = new Set([...this.lots.keys(), ...this.realizedBySymbol.keys()]);
    const out: Position[] = [];
    for (const symbol of symbols) {
      const lots = this.lots.get(symbol) ?? [];
      const qty = lots.reduce((a, l) => a + l.qty, 0);
      const costBasis = round2(lots.reduce((a, l) => a + l.qty * l.unitCost, 0));
      const avgPrice = qty > 0 ? costBasis / qty : 0;
      const marketPrice = mark(symbol) ?? avgPrice;
      const marketValue = round2(qty * marketPrice);
      const unrealizedPnl = round2(marketValue - costBasis);
      out.push({
        symbol,
        qty,
        avgPrice: Math.round(avgPrice * 10_000) / 10_000,
        costBasis,
        marketPrice,
        marketValue,
        unrealizedPnl,
        unrealizedPnlPct: costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0,
        realizedPnl: this.realizedBySymbol.get(symbol) ?? 0,
      });
    }
    return out.sort((a, b) => b.marketValue - a.marketValue || a.symbol.localeCompare(b.symbol));
  }

  snapshot(mark: (symbol: string) => number | undefined, reservedCash: number, now: number): PortfolioSnapshot {
    const positions = this.getPositions(mark);
    const marketValue = round2(positions.reduce((a, p) => a + p.marketValue, 0));
    const unrealizedPnl = round2(positions.reduce((a, p) => a + p.unrealizedPnl, 0));
    const realizedPnl = round2(this.trades.reduce((a, t) => a + t.nominalGain, 0));
    return {
      cash: this.cashBalance,
      reservedCash: round2(reservedCash),
      buyingPower: round2(this.cashBalance - reservedCash),
      positions,
      marketValue,
      equity: round2(this.cashBalance + marketValue),
      realizedPnl,
      unrealizedPnl,
      totalFees: this.feesPaid,
      tax: this.tax.summarize(this.trades, this.tax.taxYearOf(now)),
      realizedTrades: this.trades.slice(-200),
      ts: now,
    };
  }
}
