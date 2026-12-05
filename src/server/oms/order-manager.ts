/**
 * Order Management System: order lifecycle, pre-trade risk, reservations, and the bridge between
 * broker execution reports and the portfolio.
 *
 * Lifecycle: PENDING → WORKING ⇄ HALTED → PARTIALLY_FILLED → FILLED
 *                    ↘ CANCELLED / REJECTED
 */
import type { Fill, Order, OrderPreview, OrderRequest, PortfolioSnapshot } from '../../shared/types';
import { TERMINAL_STATUSES } from '../../shared/types';
import { round2 } from '../../shared/math';
import type { BrokerAdapter, ExecutionReport } from '../broker-adapter/types';
import { nextId, TypedEmitter } from '../lib/emitter';
import type { MarketDataFeed } from '../market-stream/types';
import type { FeeModel } from '../portfolio-tax/fees';
import type { Portfolio } from '../portfolio-tax/portfolio';
import { checkOrder, type RiskEvaluation, type RiskLimits } from './risk';

export type OmsEvents = {
  order: [order: Order];
  fill: [fill: Fill];
};

export interface OmsDeps {
  broker: BrokerAdapter;
  market: MarketDataFeed;
  portfolio: Portfolio;
  fees: FeeModel;
  limits: RiskLimits;
}

export class OrderNotFoundError extends Error {}

export class OrderManager {
  private readonly orders = new Map<string, Order>();
  private readonly reservePrices = new Map<string, number>();
  private readonly fills: Fill[] = [];
  private readonly emitter = new TypedEmitter<OmsEvents>();

  constructor(private readonly deps: OmsDeps) {
    deps.broker.onExecutionReport((r) => this.onReport(r));
  }

  on<K extends keyof OmsEvents>(event: K, fn: (...args: OmsEvents[K]) => void): () => void {
    return this.emitter.on(event, fn);
  }

  getOrders(): Order[] {
    return [...this.orders.values()].map((o) => ({ ...o }));
  }

  getOrder(id: string): Order | undefined {
    const o = this.orders.get(id);
    return o ? { ...o } : undefined;
  }

  getFills(): Fill[] {
    return [...this.fills];
  }

  private isOpen(o: Order): boolean {
    return !TERMINAL_STATUSES.includes(o.status);
  }

  /** Cash committed to open buy orders (remaining qty × reserve price + estimated fees). */
  reservedCash(): number {
    let total = 0;
    for (const o of this.orders.values()) {
      if (o.side !== 'BUY' || !this.isOpen(o)) continue;
      const price = this.reservePrices.get(o.id) ?? 0;
      const remaining = o.quantity - o.filledQty;
      const notional = remaining * price;
      total += notional + Math.max(0, this.deps.fees.estimate(o.quantity * price) - o.fees) * (remaining / o.quantity);
    }
    return round2(total);
  }

  /** Position quantity not committed to open sell orders. */
  availableQty(symbol: string): number {
    let committed = 0;
    for (const o of this.orders.values()) {
      if (o.symbol === symbol && o.side === 'SELL' && this.isOpen(o)) committed += o.quantity - o.filledQty;
    }
    return this.deps.portfolio.positionQty(symbol) - committed;
  }

  buyingPower(): number {
    return round2(this.deps.portfolio.cash - this.reservedCash());
  }

  private evaluate(req: OrderRequest): RiskEvaluation {
    const { market, fees, limits } = this.deps;
    return checkOrder(
      req,
      {
        instrument: market.getInstrument(req.symbol),
        quote: market.getQuote(req.symbol),
        session: market.getSession(),
        phase: market.getPhase(req.symbol),
        halt: market.getHalt(req.symbol),
        buyingPower: this.buyingPower(),
        availableQty: this.availableQty(req.symbol),
        fees,
      },
      limits,
    );
  }

  preview(req: OrderRequest): OrderPreview {
    const ev = this.evaluate(req);
    let taxImpact: OrderPreview['taxImpact'] = null;
    if (req.side === 'SELL' && ev.referencePrice !== null && req.quantity > 0) {
      const { portfolio } = this.deps;
      const now = this.deps.market.now();
      const trades = portfolio.previewSell(req.symbol, req.quantity, ev.referencePrice, ev.estFees, now);
      const year = portfolio.tax.taxYearOf(now);
      taxImpact = {
        estRealizedGain: round2(trades.reduce((a, t) => a + t.nominalGain, 0)),
        estTax: portfolio.tax.marginalTax(portfolio.realizedTrades(), trades, year),
      };
    }
    return {
      check: { ok: ev.ok, errors: ev.errors, warnings: ev.warnings },
      referencePrice: ev.referencePrice,
      estNotional: ev.estNotional,
      estFees: ev.estFees,
      estTotal: ev.estTotal,
      taxImpact,
    };
  }

  place(req: OrderRequest): Order {
    const ev = this.evaluate(req);
    const now = this.deps.market.now();
    const order: Order = {
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      quantity: req.quantity,
      ...(req.limitPrice !== undefined ? { limitPrice: req.limitPrice } : {}),
      ...(req.stopPrice !== undefined ? { stopPrice: req.stopPrice } : {}),
      ...(req.clientOrderId ? { clientOrderId: req.clientOrderId } : {}),
      id: nextId('O'),
      status: 'PENDING',
      filledQty: 0,
      avgFillPrice: null,
      fees: 0,
      createdAt: now,
      updatedAt: now,
      phaseAtEntry: this.deps.market.getPhase(req.symbol),
      statusReason: null,
      warnings: ev.warnings,
    };
    this.orders.set(order.id, order);

    if (!ev.ok) {
      order.status = 'REJECTED';
      order.statusReason = ev.errors.join('; ');
      this.emitter.emit('order', { ...order });
      return { ...order };
    }

    if (ev.reservePrice !== null) this.reservePrices.set(order.id, ev.reservePrice);
    this.emitter.emit('order', { ...order });
    try {
      this.deps.broker.submitOrder({ ...order });
    } catch (err) {
      this.onReport({ kind: 'REJECTED', orderId: order.id, reason: `Broker error: ${(err as Error).message}`, ts: now });
    }
    return { ...this.orders.get(order.id)! };
  }

  cancel(orderId: string): Order {
    const o = this.orders.get(orderId);
    if (!o) throw new OrderNotFoundError(`Order ${orderId} not found`);
    if (!this.isOpen(o)) throw new Error(`Order ${orderId} is already ${o.status}`);
    this.deps.broker.cancelOrder(orderId);
    return { ...this.orders.get(orderId)! };
  }

  snapshotPortfolio(): PortfolioSnapshot {
    const { market, portfolio } = this.deps;
    return portfolio.snapshot((s) => market.getQuote(s)?.last, this.reservedCash(), market.now());
  }

  private onReport(r: ExecutionReport): void {
    const o = this.orders.get(r.orderId);
    if (!o || !this.isOpen(o)) return;
    switch (r.kind) {
      case 'ACCEPTED':
      case 'STATUS':
        o.status = r.status === 'WORKING' && o.filledQty > 0 ? 'PARTIALLY_FILLED' : r.status;
        o.statusReason = r.reason ?? null;
        break;
      case 'FILL': {
        const f = r.fill;
        const prevNotional = (o.avgFillPrice ?? 0) * o.filledQty;
        o.filledQty += f.qty;
        o.avgFillPrice = (prevNotional + f.qty * f.price) / o.filledQty;
        o.fees = round2(o.fees + f.fee);
        o.status = o.filledQty >= o.quantity ? 'FILLED' : 'PARTIALLY_FILLED';
        o.statusReason = `${f.liquidity.replace(/_/g, ' ').toLowerCase()} fill ${f.qty} @ ${f.price}`;
        this.deps.portfolio.applyFill(f);
        this.fills.push(f);
        this.emitter.emit('fill', { ...f });
        break;
      }
      case 'REPLACED':
        o.type = r.type;
        o.limitPrice = r.limitPrice;
        o.statusReason = r.reason;
        o.warnings = [...o.warnings, r.reason];
        if (o.side === 'BUY') this.reservePrices.set(o.id, r.limitPrice);
        break;
      case 'CANCELLED':
        o.status = 'CANCELLED';
        o.statusReason = r.reason;
        break;
      case 'REJECTED':
        o.status = 'REJECTED';
        o.statusReason = r.reason;
        break;
      default:
        break;
    }
    o.updatedAt = r.ts;
    if (!this.isOpen(o)) this.reservePrices.delete(o.id);
    this.emitter.emit('order', { ...o });
  }
}
