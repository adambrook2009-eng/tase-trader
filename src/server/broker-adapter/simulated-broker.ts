/**
 * Simulated Exchange Member + TACT-style matching against the simulated public book.
 *
 *  PRE_OPENING / OPENING_AUCTION  → orders queue; uncross at the opening price on entry to CONTINUOUS
 *  CONTINUOUS_TRADING             → orders sweep the displayed depth (partial fills carry over ticks);
 *                                   stops trigger on last price
 *  PRE_CLOSING_AND_CLOSING_AUCTION→ orders queue; untriggered stops expire; uncross at the closing price
 *  TAL                            → executions strictly at the official closing price
 *  CLOSED                         → remaining day orders expire
 *  Halts                          → working orders become HALTED and resume afterwards
 */
import type { BookLevel, Liquidity, Order, Quote, TradingPhase } from '../../shared/types';
import { round2 } from '../../shared/math';
import { nextId, TypedEmitter } from '../lib/emitter';
import type { MarketDataFeed } from '../market-stream/types';
import {
  auctionExecutable,
  crossesLimit,
  executionLimit,
  isAggressive,
  isStopType,
  phaseOrderPolicy,
  stopTriggered,
  sweepBook,
  talExecutable,
} from '../oms/matching';
import type { FeeModel } from '../portfolio-tax/fees';
import type { BrokerAdapter, ExecutionReport } from './types';

interface WorkingOrder {
  order: Order;
  remaining: number;
  triggered: boolean;
  halted: boolean;
  notionalFilled: number;
  feesCharged: number;
}

const QUEUE_REASON: Partial<Record<TradingPhase, string>> = {
  PRE_OPENING: 'Queued for the opening auction',
  OPENING_AUCTION: 'Queued for the opening auction',
  PRE_CLOSING_AND_CLOSING_AUCTION: 'Queued for the closing auction',
};

export class SimulatedBroker implements BrokerAdapter {
  readonly mode = 'SIMULATOR' as const;
  readonly name = 'TASE Simulator (TACT-style matching)';
  private readonly working = new Map<string, WorkingOrder>();
  private readonly emitter = new TypedEmitter<{ report: [ExecutionReport] }>();
  private readonly books = new Map<string, { ts: number; bids: BookLevel[]; asks: BookLevel[] }>();
  private readonly unsubscribe: Array<() => void> = [];

  constructor(
    private readonly market: MarketDataFeed,
    private readonly fees: FeeModel,
  ) {
    this.unsubscribe.push(market.on('phase', (from, to) => this.onPhase(from, to)));
    this.unsubscribe.push(market.on('tick', () => this.onTick()));
  }

  async connect(): Promise<void> {}

  async disconnect(): Promise<void> {
    for (const u of this.unsubscribe.splice(0)) u();
  }

  onExecutionReport(listener: (report: ExecutionReport) => void): () => void {
    return this.emitter.on('report', listener);
  }

  workingOrderCount(): number {
    return this.working.size;
  }

  submitOrder(input: Order): void {
    const order: Order = { ...input, warnings: [...input.warnings] };
    const now = this.market.now();
    const phase = this.market.getSession().phase;
    const reject = (reason: string) => this.report({ kind: 'REJECTED', orderId: order.id, reason, ts: now });

    const policy = phaseOrderPolicy(order.type, phase);
    if (!policy.allowed) return reject(policy.reason ?? 'Order type not accepted in this phase');
    const quote = this.market.getQuote(order.symbol);
    if (!quote) return reject(`Unknown instrument ${order.symbol}`);
    const halt = this.market.getHalt(order.symbol);
    if (halt && isAggressive(order.type)) return reject(`${order.symbol} is halted — market orders are blocked`);
    if (phase === 'TAL' && order.type === 'LIMIT' && quote.closingPrice !== null && !crossesLimit(order.side, order.limitPrice ?? null, quote.closingPrice)) {
      return reject(`Limit ${order.limitPrice} cannot execute at the closing price ${quote.closingPrice}`);
    }

    const w: WorkingOrder = {
      order,
      remaining: order.quantity - order.filledQty,
      triggered: !isStopType(order.type),
      halted: !!halt,
      notionalFilled: 0,
      feesCharged: 0,
    };
    this.working.set(order.id, w);

    const status = halt ? 'HALTED' : w.triggered ? 'WORKING' : 'PENDING';
    const reason = halt ? halt.reason : !w.triggered ? `Stop armed at ${order.stopPrice}` : QUEUE_REASON[phase];
    this.report({ kind: 'ACCEPTED', orderId: order.id, status, ts: now, ...(reason ? { reason } : {}) });
    if (!halt) this.process(w, phase);
  }

  cancelOrder(orderId: string): void {
    const w = this.working.get(orderId);
    if (!w) return;
    this.working.delete(orderId);
    this.report({ kind: 'CANCELLED', orderId, reason: 'Cancelled by user', ts: this.market.now() });
  }

  // ── Market events ────────────────────────────────────────────────────────

  private onTick(): void {
    const phase = this.market.getSession().phase;
    for (const w of [...this.working.values()]) {
      if (!this.working.has(w.order.id)) continue;
      this.refreshHalt(w);
      if (!w.halted) this.process(w, phase);
    }
  }

  private onPhase(from: TradingPhase, to: TradingPhase): void {
    if (from === 'OPENING_AUCTION' && to === 'CONTINUOUS_TRADING') {
      this.uncross('OPENING_AUCTION', (q) => q.open ?? q.last, 'OPENING_AUCTION');
    } else if (to === 'PRE_CLOSING_AND_CLOSING_AUCTION') {
      for (const w of [...this.working.values()]) {
        if (!w.triggered) this.expire(w, 'Stop orders expire at the end of continuous trading');
      }
    } else if (to === 'TAL') {
      this.uncross('CLOSING_AUCTION', (q) => q.closingPrice ?? q.last, 'PRE_CLOSING_AND_CLOSING_AUCTION');
    } else if (to === 'CLOSED') {
      for (const w of [...this.working.values()]) this.expire(w, 'Day order expired at market close');
    }
  }

  // ── Matching ─────────────────────────────────────────────────────────────

  private process(w: WorkingOrder, phase: TradingPhase): void {
    const quote = this.market.getQuote(w.order.symbol);
    if (!quote) return;

    if (phase === 'CONTINUOUS_TRADING') {
      if (!w.triggered) {
        if (!stopTriggered(w.order.side, w.order.stopPrice ?? 0, quote.last)) return;
        w.triggered = true;
        this.report({ kind: 'STATUS', orderId: w.order.id, status: 'WORKING', reason: `Stop triggered at ${quote.last}`, ts: this.market.now() });
      }
      const book = this.bookFor(quote);
      const levels = w.order.side === 'BUY' ? book.asks : book.bids;
      for (const s of sweepBook(w.order.side, w.remaining, executionLimit(w.order), levels)) {
        this.fill(w, s.qty, s.price, phase, 'CONTINUOUS');
      }
      return;
    }

    if (phase === 'TAL') {
      const close = quote.closingPrice;
      if (close === null || !w.triggered) return;
      if (talExecutable(w.order, close)) this.fill(w, w.remaining, close, phase, 'TAL');
    }
    // Auction phases & CLOSED: orders rest until the uncross / expiry.
  }

  private uncross(liquidity: Liquidity, priceOf: (q: Quote) => number, phase: TradingPhase): void {
    for (const w of [...this.working.values()]) {
      if (!w.triggered) continue;
      this.refreshHalt(w);
      if (w.halted) continue;
      const quote = this.market.getQuote(w.order.symbol);
      if (!quote) continue;
      const price = priceOf(quote);
      if (auctionExecutable(w.order, price)) this.fill(w, w.remaining, price, phase, liquidity);
    }
  }

  /** Consumable copy of the displayed depth, shared by all orders within one market update. */
  private bookFor(q: Quote): { bids: BookLevel[]; asks: BookLevel[] } {
    const cached = this.books.get(q.symbol);
    if (cached && cached.ts === q.ts) return cached;
    const fresh = { ts: q.ts, bids: q.depth.bids.map((l) => ({ ...l })), asks: q.depth.asks.map((l) => ({ ...l })) };
    this.books.set(q.symbol, fresh);
    return fresh;
  }

  private refreshHalt(w: WorkingOrder): void {
    const halt = this.market.getHalt(w.order.symbol);
    if (halt && !w.halted) {
      w.halted = true;
      this.report({ kind: 'STATUS', orderId: w.order.id, status: 'HALTED', reason: halt.reason, ts: this.market.now() });
    } else if (!halt && w.halted) {
      w.halted = false;
      this.report({ kind: 'STATUS', orderId: w.order.id, status: w.triggered ? 'WORKING' : 'PENDING', reason: 'Trading resumed', ts: this.market.now() });
    }
  }

  private fill(w: WorkingOrder, qty: number, price: number, phase: TradingPhase, liquidity: Liquidity): void {
    if (qty <= 0) return;
    const now = this.market.now();
    const notional = qty * price;
    const fee = this.fees.incremental(w.notionalFilled, w.feesCharged, notional);
    w.notionalFilled += notional;
    w.feesCharged = round2(w.feesCharged + fee);
    w.remaining -= qty;
    if (w.remaining <= 0) this.working.delete(w.order.id);
    this.report({
      kind: 'FILL',
      orderId: w.order.id,
      ts: now,
      fill: { id: nextId('X'), orderId: w.order.id, symbol: w.order.symbol, side: w.order.side, qty, price, fee, ts: now, phase, liquidity },
    });
  }

  private expire(w: WorkingOrder, reason: string): void {
    this.working.delete(w.order.id);
    this.report({ kind: 'CANCELLED', orderId: w.order.id, reason, ts: this.market.now() });
  }

  private report(r: ExecutionReport): void {
    this.emitter.emit('report', r);
  }
}
