/**
 * Simulated Exchange Member + TACT-style matching against the simulated public book.
 * Every rule uses the phase of the order's own instrument (opening groups differ).
 *
 *  PRE_OPENING / OPENING_AUCTION  → LMT / at-the-opening (MKT) orders queue and uncross at the
 *                                   opening price; stop orders wait for continuous trading
 *  CONTINUOUS_TRADING             → orders sweep the displayed depth; the unfilled remainder of a
 *                                   MKT (or triggered stop-market) order becomes a LMT order at the
 *                                   last trade price; stops trigger on the last price
 *  Volatility interruption / halt → orders are held; the re-opening auction uncrosses them
 *  PRE_CLOSING_AND_CLOSING_AUCTION→ untriggered stops expire; LMT orders queue for the closing
 *                                   auction; TAL orders are held
 *  TAL                            → TAL orders execute at the official closing price; LMT orders
 *                                   not executed in the closing auction are not carried into TAL
 *  CLOSED                         → remaining day orders expire
 */
import type { BookLevel, Liquidity, Order, TradingPhase } from '../../shared/types';
import { round2 } from '../../shared/math';
import { nextId, TypedEmitter } from '../lib/emitter';
import type { MarketDataFeed } from '../market-stream/types';
import {
  auctionExecutable,
  executionLimit,
  isAggressive,
  isStopType,
  phaseOrderPolicy,
  stopTriggered,
  sweepBook,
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
  lastFillPrice: number | null;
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
    this.unsubscribe.push(market.on('auction', (symbol, liquidity, price, phase) => this.onAuction(symbol, liquidity, price, phase)));
    this.unsubscribe.push(market.on('instrumentPhase', (symbol, from, to) => this.onInstrumentPhase(symbol, from, to)));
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
    const phase = this.market.getPhase(order.symbol);
    const reject = (reason: string) => this.report({ kind: 'REJECTED', orderId: order.id, reason, ts: now });

    const policy = phaseOrderPolicy(order.type, phase);
    if (!policy.allowed) return reject(policy.reason ?? 'Order type not accepted in this phase');
    const quote = this.market.getQuote(order.symbol);
    if (!quote) return reject(`Unknown instrument ${order.symbol}`);
    const halt = this.market.getHalt(order.symbol);
    if (halt && isAggressive(order.type)) return reject(`${order.symbol} is halted — market-type orders are blocked`);

    const w: WorkingOrder = {
      order,
      remaining: order.quantity - order.filledQty,
      triggered: !isStopType(order.type),
      halted: !!halt,
      notionalFilled: 0,
      feesCharged: 0,
      lastFillPrice: null,
    };
    this.working.set(order.id, w);

    const heldTal = order.type === 'TAL' && phase !== 'TAL';
    const status = halt ? 'HALTED' : w.triggered && !heldTal ? 'WORKING' : 'PENDING';
    const reason = halt
      ? halt.reason
      : !w.triggered
        ? `Stop armed at ${order.stopPrice}`
        : heldTal
          ? 'Held until the TAL phase (executes at the official closing price)'
          : QUEUE_REASON[phase];
    this.report({ kind: 'ACCEPTED', orderId: order.id, status, ts: now, ...(reason ? { reason } : {}) });
    if (!halt) this.process(w);
  }

  cancelOrder(orderId: string): void {
    const w = this.working.get(orderId);
    if (!w) return;
    this.working.delete(orderId);
    this.report({ kind: 'CANCELLED', orderId, reason: 'Cancelled by user', ts: this.market.now() });
  }

  // ── Market events ────────────────────────────────────────────────────────

  private onTick(): void {
    for (const w of [...this.working.values()]) {
      if (!this.working.has(w.order.id)) continue;
      this.refreshHalt(w);
      if (!w.halted) this.process(w);
    }
  }

  private ordersFor(symbol: string): WorkingOrder[] {
    return [...this.working.values()].filter((w) => w.order.symbol === symbol);
  }

  /** Opening / re-opening / closing auction: uncross eligible resting orders at the single price. */
  private onAuction(symbol: string, liquidity: Exclude<Liquidity, 'CONTINUOUS' | 'TAL'>, price: number, phase: TradingPhase): void {
    for (const w of this.ordersFor(symbol)) {
      if (!this.working.has(w.order.id) || !w.triggered) continue;
      if (w.halted) {
        w.halted = false;
        this.report({ kind: 'STATUS', orderId: w.order.id, status: 'WORKING', reason: 'Trading resumed', ts: this.market.now() });
      }
      if (auctionExecutable(w.order, price)) this.fill(w, w.remaining, price, phase, liquidity);
    }
  }

  private onInstrumentPhase(symbol: string, _from: TradingPhase, to: TradingPhase): void {
    const orders = this.ordersFor(symbol);
    if (to === 'PRE_CLOSING_AND_CLOSING_AUCTION') {
      for (const w of orders) if (!w.triggered) this.expire(w, 'Stop orders expire at the end of continuous trading');
    } else if (to === 'TAL') {
      for (const w of orders) {
        if (w.order.type === 'TAL') {
          this.report({ kind: 'STATUS', orderId: w.order.id, status: 'WORKING', reason: 'Released into TAL', ts: this.market.now() });
          this.process(w);
        } else {
          this.expire(w, 'Not executed in the closing auction — limit orders are not carried into TAL unless marketable at the closing price');
        }
      }
    } else if (to === 'CLOSED') {
      for (const w of orders) this.expire(w, 'Day order expired at market close');
    }
  }

  // ── Matching ─────────────────────────────────────────────────────────────

  private process(w: WorkingOrder): void {
    const quote = this.market.getQuote(w.order.symbol);
    if (!quote) return;
    const phase = this.market.getPhase(w.order.symbol);

    if (phase === 'CONTINUOUS_TRADING') {
      if (w.order.type === 'TAL') return;
      if (!w.triggered) {
        if (!stopTriggered(w.order.side, w.order.stopPrice ?? 0, quote.last)) return;
        w.triggered = true;
        this.report({ kind: 'STATUS', orderId: w.order.id, status: 'WORKING', reason: `Stop triggered at ${quote.last}`, ts: this.market.now() });
      }
      const book = this.bookFor(quote.symbol, quote.ts, quote.depth);
      const levels = w.order.side === 'BUY' ? book.asks : book.bids;
      for (const s of sweepBook(w.order.side, w.remaining, executionLimit(w.order), levels)) {
        this.fill(w, s.qty, s.price, phase, 'CONTINUOUS');
      }
      // TASE: the unfilled remainder of a market order becomes a limit order at the last trade price.
      if (this.working.has(w.order.id) && (w.order.type === 'MARKET' || w.order.type === 'STOP')) {
        const limitPrice = w.lastFillPrice ?? quote.last;
        w.order = { ...w.order, type: 'LIMIT', limitPrice };
        this.report({
          kind: 'REPLACED',
          orderId: w.order.id,
          type: 'LIMIT',
          limitPrice,
          reason: `Unfilled remainder converted to a limit order at the last trade price ${limitPrice}`,
          ts: this.market.now(),
        });
      }
      return;
    }

    if (phase === 'TAL' && w.order.type === 'TAL') {
      const close = quote.closingPrice;
      if (close !== null) this.fill(w, w.remaining, close, phase, 'TAL');
    }
    // Auction phases & CLOSED: orders rest until the uncross / expiry.
  }

  /** Consumable copy of the displayed depth, shared by all orders within one market update. */
  private bookFor(symbol: string, ts: number, depth: { bids: BookLevel[]; asks: BookLevel[] }): { bids: BookLevel[]; asks: BookLevel[] } {
    const cached = this.books.get(symbol);
    if (cached && cached.ts === ts) return cached;
    const fresh = { ts, bids: depth.bids.map((l) => ({ ...l })), asks: depth.asks.map((l) => ({ ...l })) };
    this.books.set(symbol, fresh);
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
    w.lastFillPrice = price;
    if (w.remaining <= 0) this.working.delete(w.order.id);
    this.report({
      kind: 'FILL',
      orderId: w.order.id,
      ts: now,
      fill: { id: nextId('X'), orderId: w.order.id, symbol: w.order.symbol, side: w.order.side, qty, price, fee, ts: now, phase, liquidity },
    });
  }

  private expire(w: WorkingOrder, reason: string): void {
    if (!this.working.has(w.order.id)) return;
    this.working.delete(w.order.id);
    this.report({ kind: 'CANCELLED', orderId: w.order.id, reason, ts: this.market.now() });
  }

  private report(r: ExecutionReport): void {
    this.emitter.emit('report', r);
  }
}
