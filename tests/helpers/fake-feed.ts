/**
 * Deterministic, hand-driven MarketDataFeed for OMS / broker tests.
 */
import type {
  BookLevel,
  HaltStatus,
  IndexQuote,
  Instrument,
  Quote,
  SessionState,
  TickPoint,
  TradingPhase,
} from '../../src/shared/types';
import { TypedEmitter } from '../../src/server/lib/emitter';
import { ManualClock, istToEpoch } from '../../src/server/market-schedule';
import type { MarketDataFeed, MarketFeedEvents } from '../../src/server/market-stream/types';
import { SimulatedBroker } from '../../src/server/broker-adapter/simulated-broker';
import { OrderManager } from '../../src/server/oms/order-manager';
import { DEFAULT_RISK_LIMITS, type RiskLimits } from '../../src/server/oms/risk';
import { CommissionFeeModel } from '../../src/server/portfolio-tax/fees';
import { Portfolio } from '../../src/server/portfolio-tax/portfolio';

export const TEST_INSTRUMENTS: Instrument[] = [
  { symbol: 'TEVA', name: 'Teva', assetClass: 'EQUITY', indices: ['TA-35', 'TA-125'], tradingGroup: 'A', volatilityClass: 'TA35', tickSize: 0.01, lotSize: 1, currency: 'ILS' },
  { symbol: 'BEZQ', name: 'Bezeq', assetClass: 'EQUITY', indices: ['TA-35', 'TA-125'], tradingGroup: 'A', volatilityClass: 'TA35', tickSize: 0.001, lotSize: 1, currency: 'ILS' },
];

export interface QuoteInput {
  last: number;
  bids?: BookLevel[];
  asks?: BookLevel[];
  open?: number | null;
  closingPrice?: number | null;
  indicativePrice?: number | null;
}

export class FakeFeed implements MarketDataFeed {
  readonly connection = 'SIMULATED' as const;
  readonly clock = new ManualClock(istToEpoch('2026-12-07', '12:00'));
  phase: TradingPhase = 'CONTINUOUS_TRADING';
  private readonly emitter = new TypedEmitter<MarketFeedEvents>();
  private readonly quotes = new Map<string, Quote>();
  private readonly halts = new Map<string, HaltStatus>();
  private seq = 0;

  constructor(readonly instruments: Instrument[] = TEST_INSTRUMENTS) {
    this.setQuote('TEVA', {
      last: 68.4,
      bids: [{ price: 68.38, qty: 500 }, { price: 68.37, qty: 1000 }],
      asks: [{ price: 68.42, qty: 300 }, { price: 68.43, qty: 400 }, { price: 68.45, qty: 1000 }],
    });
    this.setQuote('BEZQ', {
      last: 6.5,
      bids: [{ price: 6.49, qty: 10_000 }],
      asks: [{ price: 6.51, qty: 10_000 }],
    });
  }

  setQuote(symbol: string, q: QuoteInput): void {
    const bids = q.bids ?? [{ price: q.last - 0.01, qty: 1000 }];
    const asks = q.asks ?? [{ price: q.last + 0.01, qty: 1000 }];
    this.quotes.set(symbol, {
      symbol,
      last: q.last,
      bid: bids[0]?.price ?? 0,
      ask: asks[0]?.price ?? 0,
      bidSize: bids[0]?.qty ?? 0,
      askSize: asks[0]?.qty ?? 0,
      spread: (asks[0]?.price ?? 0) - (bids[0]?.price ?? 0),
      volume: 0,
      turnover: 0,
      open: q.open ?? null,
      high: null,
      low: null,
      prevClose: q.last,
      change: 0,
      changePct: 0,
      depth: { bids, asks },
      indicativePrice: q.indicativePrice ?? null,
      closingPrice: q.closingPrice ?? null,
      halt: null,
      phase: this.phase,
      ts: ++this.seq,
    });
  }

  setHalt(symbol: string, halted: boolean): void {
    if (halted) {
      const now = this.now();
      this.halts.set(symbol, { scope: 'SYMBOL', reason: 'test halt', since: now, until: now + 300_000, triggerPct: 10 });
    } else this.halts.delete(symbol);
  }

  /** Same event order as the simulator: auction uncross → instrument phase changes → market phase. */
  setPhase(to: TradingPhase): void {
    const from = this.phase;
    for (const [symbol, q] of this.quotes) {
      if (from === 'OPENING_AUCTION' && to === 'CONTINUOUS_TRADING') {
        this.emitter.emit('auction', symbol, 'OPENING_AUCTION', q.open ?? q.last, 'OPENING_AUCTION');
      } else if (to === 'TAL') {
        this.emitter.emit('auction', symbol, 'CLOSING_AUCTION', q.closingPrice ?? q.last, 'PRE_CLOSING_AND_CLOSING_AUCTION');
      }
    }
    this.phase = to;
    for (const symbol of this.quotes.keys()) this.emitter.emit('instrumentPhase', symbol, from, to);
    this.emitter.emit('phase', from, to, this.getSession());
  }

  /** Lift a halt through a re-opening auction at `price`. */
  reopen(symbol: string, price: number): void {
    this.halts.delete(symbol);
    const q = this.quotes.get(symbol)!;
    this.quotes.set(symbol, { ...q, last: price, ts: ++this.seq });
    this.emitter.emit('auction', symbol, 'REOPENING_AUCTION', price, 'CONTINUOUS_TRADING');
  }

  /** Simulate a market update: refresh quote timestamps (new book) and emit a tick. */
  tick(): void {
    for (const [s, q] of this.quotes) this.quotes.set(s, { ...q, ts: ++this.seq });
    this.emitter.emit('tick', this.getSession(), this.getQuotes(), []);
  }

  start(): void {}
  stop(): void {}
  now(): number {
    return this.clock.now();
  }
  getSession(): SessionState {
    return {
      now: this.now(),
      localDate: '2026-12-07',
      localTime: '12:00:00',
      weekday: 1,
      dayType: 'FULL',
      dayLabel: null,
      phase: this.phase,
      phaseStartedAt: null,
      nextPhase: null,
      nextPhaseAt: null,
      msToNextPhase: null,
      timeline: null,
    };
  }
  getBars(): undefined {
    return undefined;
  }
  getPerformance(): Record<string, never> {
    return {};
  }
  getPhase(): TradingPhase {
    return this.phase;
  }
  getInstruments(): Instrument[] {
    return this.instruments;
  }
  getInstrument(symbol: string): Instrument | undefined {
    return this.instruments.find((i) => i.symbol === symbol);
  }
  getQuote(symbol: string): Quote | undefined {
    const q = this.quotes.get(symbol);
    return q ? { ...q, phase: this.phase, halt: this.getHalt(symbol), depth: { bids: q.depth.bids.map((l) => ({ ...l })), asks: q.depth.asks.map((l) => ({ ...l })) } } : undefined;
  }
  getQuotes(): Quote[] {
    return [...this.quotes.keys()].map((s) => this.getQuote(s)!);
  }
  getIndices(): IndexQuote[] {
    return [];
  }
  getHistory(): TickPoint[] {
    return [];
  }
  getHalt(symbol: string): HaltStatus | null {
    return this.halts.get(symbol) ?? null;
  }
  on<K extends keyof MarketFeedEvents>(event: K, fn: (...args: MarketFeedEvents[K]) => void): () => void {
    return this.emitter.on(event, fn);
  }
}

export function makeOms(opts: { cash?: number; limits?: Partial<RiskLimits>; phase?: TradingPhase } = {}) {
  const feed = new FakeFeed();
  if (opts.phase) feed.phase = opts.phase;
  const fees = new CommissionFeeModel(10, 5);
  const broker = new SimulatedBroker(feed, fees);
  const portfolio = new Portfolio(opts.cash ?? 250_000);
  const oms = new OrderManager({ broker, market: feed, portfolio, fees, limits: { ...DEFAULT_RISK_LIMITS, ...opts.limits } });
  return { feed, fees, broker, portfolio, oms };
}
