/**
 * TACT-like market model.
 *
 * Each instrument has a latent "fair" price following a correlated GBM (common market factor +
 * idiosyncratic noise, rare jump shocks). What the market *shows* depends on the session phase:
 *  - PRE_OPENING / OPENING_AUCTION: no trades; an indicative opening price (IOP) is published.
 *  - OPENING_AUCTION → CONTINUOUS: uncross at a single opening price.
 *  - CONTINUOUS_TRADING: trades every step at the fair price; circuit breakers evaluated.
 *  - PRE_CLOSING_AND_CLOSING_AUCTION: no trades; indicative closing price published.
 *  - → TAL: closing auction sets the official closing price; TAL trades only at that price.
 * Dual-listed stocks are pulled toward US parity (US price × USD/ILS), with the US leg moving
 * only during US hours. ETFs track the simulated TA indices.
 */
import type {
  BookLevel,
  HaltStatus,
  IndexId,
  IndexQuote,
  Quote,
  TickPoint,
  TradingPhase,
} from '../../shared/types';
import { INDEX_IDS } from '../../shared/types';
import { roundToTick } from '../../shared/math';
import { getZonedParts, TASE_TIMEZONE } from '../market-schedule/time';
import { CircuitBreaker, type CircuitBreakerEvent } from './circuit-breaker';
import { BASE_FX_USD_ILS, INDEX_BASES, type InstrumentSpec } from './instruments';
import { Rng } from './rng';

const SESSION_SECONDS = 7 * 3600;
const HISTORY_SAMPLE_MS = 15_000;
const HISTORY_MAX = 2000;
/** Hourly mean-reversion speed of a dual-listed TASE price toward US parity */
const PARITY_KAPPA_PER_HOUR = 0.9;

interface SymState {
  spec: InstrumentSpec;
  fair: number;
  last: number;
  prevClose: number;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number;
  turnover: number;
  indicative: number | null;
  closingPrice: number | null;
  usPrice: number | null;
  bids: BookLevel[];
  asks: BookLevel[];
  history: TickPoint[];
}

export interface SimulatorOptions {
  seed: number;
  shockRatePerHour: number;
  circuitBreaker: CircuitBreaker;
  timezone?: string;
}

export interface SimEvent {
  kind: 'HALT' | 'RESUME' | 'SHOCK';
  scope: 'SYMBOL' | 'MARKET';
  symbol?: string;
  halt?: HaltStatus;
  message: string;
}

const AUCTION_PHASES: TradingPhase[] = ['PRE_OPENING', 'OPENING_AUCTION', 'PRE_CLOSING_AND_CLOSING_AUCTION'];

export class MarketSimulator {
  private readonly rng: Rng;
  private readonly states = new Map<string, SymState>();
  private readonly tz: string;
  private fx = BASE_FX_USD_ILS;
  private indexPrevClose: Record<IndexId, number>;
  private phase: TradingPhase = 'CLOSED';
  private now = 0;

  constructor(
    specs: InstrumentSpec[],
    private readonly opts: SimulatorOptions,
  ) {
    this.rng = new Rng(opts.seed);
    this.tz = opts.timezone ?? TASE_TIMEZONE;
    for (const spec of specs) {
      this.states.set(spec.symbol, {
        spec,
        fair: spec.basePrice,
        last: spec.basePrice,
        prevClose: spec.basePrice,
        open: null,
        high: null,
        low: null,
        volume: 0,
        turnover: 0,
        indicative: null,
        closingPrice: null,
        usPrice: spec.usBasePriceUsd ?? null,
        bids: [],
        asks: [],
        history: [],
      });
    }
    this.indexPrevClose = this.computeIndices();
    for (const st of this.states.values()) this.rebuildDepth(st);
  }

  get circuitBreaker(): CircuitBreaker {
    return this.opts.circuitBreaker;
  }

  get specs(): InstrumentSpec[] {
    return [...this.states.values()].map((s) => s.spec);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Align the model with the phase the market is in when the engine starts. */
  initialize(phase: TradingPhase, now: number): void {
    this.now = now;
    this.startSession(now, false);
    this.phase = phase;
    const midSession: TradingPhase[] = ['CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL'];
    for (const st of this.states.values()) {
      if (midSession.includes(phase)) {
        st.open = st.high = st.low = st.last;
      }
      if (phase === 'TAL') st.closingPrice = st.last;
      if (AUCTION_PHASES.includes(phase)) st.indicative = this.px(st, st.fair);
      this.rebuildDepth(st);
      this.pushHistory(st, now, st.indicative ?? st.last, AUCTION_PHASES.includes(phase), true);
    }
  }

  private startSession(now: number, overnightGap = true): void {
    for (const st of this.states.values()) {
      st.prevClose = st.closingPrice ?? st.last;
      st.last = st.prevClose;
      if (overnightGap) st.fair = st.prevClose * Math.exp(st.spec.dailyVol * 0.35 * this.rng.gauss());
      st.open = st.high = st.low = null;
      st.volume = st.turnover = 0;
      st.indicative = null;
      st.closingPrice = null;
      st.history = [];
    }
    this.indexPrevClose = this.computeIndices();
    this.opts.circuitBreaker.resetSession(
      [...this.states.values()].map((s) => [s.spec.symbol, s.prevClose] as [string, number]),
      this.indexPrevClose['TA-35'],
    );
    this.now = now;
  }

  onPhaseChange(from: TradingPhase, to: TradingPhase, now: number): SimEvent[] {
    this.now = now;
    this.phase = to;
    if (to === 'PRE_OPENING' && from === 'CLOSED') this.startSession(now);

    for (const st of this.states.values()) {
      if (from === 'OPENING_AUCTION' && to === 'CONTINUOUS_TRADING') {
        // Opening uncross: single opening price for the auction.
        const open = this.px(st, st.fair);
        const auctionQty = this.lots(st, (st.spec.advIls * 0.04) / open);
        st.open = st.high = st.low = st.last = open;
        st.volume += auctionQty;
        st.turnover += auctionQty * open;
        st.indicative = null;
      } else if (to === 'TAL') {
        // Closing auction: official closing price, used for all TAL executions.
        const close = this.px(st, st.fair);
        const auctionQty = this.lots(st, (st.spec.advIls * 0.08) / close);
        st.closingPrice = st.last = close;
        st.high = Math.max(st.high ?? close, close);
        st.low = Math.min(st.low ?? close, close);
        st.volume += auctionQty;
        st.turnover += auctionQty * close;
        st.indicative = null;
      } else if (AUCTION_PHASES.includes(to)) {
        st.indicative = this.px(st, st.fair);
      } else if (to === 'CLOSED') {
        st.indicative = null;
        if (st.closingPrice === null) st.closingPrice = st.last;
      }
      this.rebuildDepth(st);
      this.pushHistory(st, now, st.indicative ?? st.last, AUCTION_PHASES.includes(to), true);
    }
    return [];
  }

  // ── Simulation step ─────────────────────────────────────────────────────

  step(now: number, dtMs: number): SimEvent[] {
    this.now = now;
    const events: SimEvent[] = this.opts.circuitBreaker.expire(now).map((e) => this.cbEvent(e));
    // Reopen symbols whose halt ended: trade straight to the latent price (gap on resume)
    for (const e of events) {
      if (e.kind !== 'RESUME' || this.phase !== 'CONTINUOUS_TRADING') continue;
      const targets = e.symbol ? [this.states.get(e.symbol)!] : [...this.states.values()];
      for (const st of targets) if (!this.isHalted(st)) this.trade(st, this.px(st, st.fair), 0, now);
    }
    if (this.phase === 'CLOSED') return events;

    const dtSec = Math.max(0, Math.min(dtMs, 5 * 60_000)) / 1000;
    const scale = Math.sqrt(dtSec / SESSION_SECONDS);
    const marketZ = this.rng.gauss();
    this.fx *= Math.exp(0.005 * scale * this.rng.gauss());
    const usOpen = this.isUsMarketOpen(now);
    const continuous = this.phase === 'CONTINUOUS_TRADING';

    // 1) Evolve latent prices for everything that is not an index tracker.
    for (const st of this.states.values()) {
      if (st.spec.tracks) continue;
      const sigma = st.spec.dailyVol * scale;
      const beta = st.spec.beta;
      const z = beta * marketZ + Math.sqrt(1 - beta * beta) * this.rng.gauss();
      let drift = -0.5 * sigma * sigma;
      if (st.usPrice !== null) {
        if (usOpen) st.usPrice *= Math.exp(sigma * (0.75 * z + 0.66 * this.rng.gauss()));
        const parity = st.usPrice * this.fx;
        drift += PARITY_KAPPA_PER_HOUR * Math.log(parity / st.fair) * (dtSec / 3600);
      }
      st.fair *= Math.exp(sigma * z + drift);

      if (continuous && st.spec.assetClass === 'EQUITY' && !this.isHalted(st)) {
        const pShock = this.opts.shockRatePerHour * (dtSec / 3600);
        if (this.rng.next() < pShock) {
          const pct = (this.rng.next() < 0.5 ? -1 : 1) * this.rng.uniform(6, 13);
          st.fair *= 1 + pct / 100;
          events.push({ kind: 'SHOCK', scope: 'SYMBOL', symbol: st.spec.symbol, message: `News shock ${pct > 0 ? '+' : ''}${pct.toFixed(1)}% on ${st.spec.symbol}` });
        }
      }
    }

    // 2) Apply phase-specific market behaviour to non-ETF instruments.
    for (const st of this.states.values()) if (!st.spec.tracks) this.applyPhase(st, dtSec, now, events);

    // 3) Index-tracking ETFs follow the (traded) index level.
    const indices = this.computeIndices();
    for (const st of this.states.values()) {
      if (!st.spec.tracks) continue;
      const ratio = st.spec.basePrice / INDEX_BASES[st.spec.tracks];
      st.fair = indices[st.spec.tracks] * ratio * (1 + 0.0004 * this.rng.gauss());
      this.applyPhase(st, dtSec, now, events);
    }

    // 4) Market-wide circuit breaker on TA-35.
    if (continuous) {
      const e = this.opts.circuitBreaker.checkIndex(this.computeIndices()['TA-35'], now);
      if (e) events.push(this.cbEvent(e));
    }
    return events;
  }

  private applyPhase(st: SymState, dtSec: number, now: number, events: SimEvent[]): void {
    switch (this.phase) {
      case 'PRE_OPENING':
      case 'OPENING_AUCTION':
      case 'PRE_CLOSING_AND_CLOSING_AUCTION':
        st.indicative = this.px(st, st.fair);
        this.rebuildDepth(st);
        this.pushHistory(st, now, st.indicative, true);
        break;
      case 'CONTINUOUS_TRADING': {
        if (this.isHalted(st)) {
          this.rebuildDepth(st);
          break;
        }
        const price = this.px(st, st.fair);
        const expected = (st.spec.advIls / price) * (dtSec / SESSION_SECONDS);
        this.trade(st, price, this.lots(st, expected * this.rng.uniform(0.2, 1.8)), now);
        const e = this.opts.circuitBreaker.checkPrice(st.spec.symbol, price, now);
        if (e) events.push(this.cbEvent(e));
        break;
      }
      case 'TAL': {
        const close = st.closingPrice ?? st.last;
        const expected = (st.spec.advIls * 0.02 / close) * (dtSec / 300);
        const qty = this.lots(st, expected * this.rng.uniform(0, 2));
        st.volume += qty;
        st.turnover += qty * close;
        this.rebuildDepth(st);
        break;
      }
      default:
        break;
    }
  }

  private trade(st: SymState, price: number, qty: number, now: number): void {
    st.last = price;
    st.high = Math.max(st.high ?? price, price);
    st.low = Math.min(st.low ?? price, price);
    if (st.open === null) st.open = price;
    st.volume += qty;
    st.turnover += qty * price;
    this.rebuildDepth(st);
    this.pushHistory(st, now, price, false);
  }

  /** Inject a price shock (demo / testing of circuit breakers). */
  applyShock(symbol: string, pct: number, now: number): SimEvent[] {
    const st = this.states.get(symbol);
    if (!st) throw new Error(`Unknown symbol ${symbol}`);
    this.now = now;
    st.fair *= 1 + pct / 100;
    const events: SimEvent[] = [
      { kind: 'SHOCK', scope: 'SYMBOL', symbol, message: `Manual shock ${pct > 0 ? '+' : ''}${pct}% on ${symbol}` },
    ];
    if (this.phase === 'CONTINUOUS_TRADING' && !this.isHalted(st)) {
      const price = this.px(st, st.fair);
      this.trade(st, price, 0, now);
      const e = this.opts.circuitBreaker.checkPrice(symbol, price, now);
      if (e) events.push(this.cbEvent(e));
    }
    return events;
  }

  // ── Views ───────────────────────────────────────────────────────────────

  getQuote(symbol: string): Quote | undefined {
    const st = this.states.get(symbol);
    return st ? this.toQuote(st) : undefined;
  }

  getQuotes(): Quote[] {
    return [...this.states.values()].map((s) => this.toQuote(s));
  }

  getIndices(): IndexQuote[] {
    const values = this.computeIndices();
    const halted = this.opts.circuitBreaker.isMarketHalted(this.now);
    return INDEX_IDS.map((id) => {
      const value = values[id];
      const prev = this.indexPrevClose[id];
      return {
        id,
        value: Math.round(value * 100) / 100,
        prevClose: Math.round(prev * 100) / 100,
        change: Math.round((value - prev) * 100) / 100,
        changePct: ((value - prev) / prev) * 100,
        halted,
        ts: this.now,
      };
    });
  }

  getHistory(symbol: string): TickPoint[] {
    return this.states.get(symbol)?.history ?? [];
  }

  getHalt(symbol: string): HaltStatus | null {
    return this.opts.circuitBreaker.getHalt(symbol, this.now);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private isHalted(st: SymState): boolean {
    return this.opts.circuitBreaker.getHalt(st.spec.symbol, this.now) !== null;
  }

  private px(st: SymState, price: number): number {
    return roundToTick(Math.max(price, st.spec.tickSize), st.spec.tickSize);
  }

  private lots(st: SymState, qty: number): number {
    const lot = st.spec.lotSize;
    return Math.max(0, Math.round(qty / lot) * lot);
  }

  private computeIndices(): Record<IndexId, number> {
    const out = {} as Record<IndexId, number>;
    for (const id of INDEX_IDS) {
      let num = 0;
      let den = 0;
      for (const st of this.states.values()) {
        if (!st.spec.indices.includes(id)) continue;
        num += st.spec.indexWeight * (st.last / st.spec.basePrice);
        den += st.spec.indexWeight;
      }
      out[id] = den > 0 ? INDEX_BASES[id] * (num / den) : INDEX_BASES[id];
    }
    return out;
  }

  private rebuildDepth(st: SymState): void {
    const tick = st.spec.tickSize;
    if (this.phase === 'TAL' && st.closingPrice !== null) {
      const q = this.lots(st, (st.spec.advIls / 2000 / st.closingPrice) * this.rng.uniform(0.5, 1.5)) || st.spec.lotSize;
      st.bids = [{ price: st.closingPrice, qty: q }];
      st.asks = [{ price: st.closingPrice, qty: this.lots(st, q * this.rng.uniform(0.6, 1.4)) || st.spec.lotSize }];
      return;
    }
    const center = this.px(st, st.indicative ?? st.last);
    const spreadTicks = Math.max(1, Math.round((center * st.spec.spreadBps) / 10_000 / tick));
    const stepTicks = Math.max(1, Math.round(spreadTicks / 2));
    const bid1 = roundToTick(Math.max(tick, center - Math.floor(spreadTicks / 2) * tick), tick);
    const ask1 = roundToTick(bid1 + spreadTicks * tick, tick);
    const levelIls = st.spec.advIls / 700;
    const bids: BookLevel[] = [];
    const asks: BookLevel[] = [];
    for (let i = 0; i < 5; i++) {
      const size = () => this.lots(st, (levelIls / center) * this.rng.uniform(0.4, 1.6) * (1 + 0.35 * i)) || st.spec.lotSize;
      const bp = roundToTick(bid1 - i * stepTicks * tick, tick);
      if (bp > 0) bids.push({ price: bp, qty: size() });
      asks.push({ price: roundToTick(ask1 + i * stepTicks * tick, tick), qty: size() });
    }
    st.bids = bids;
    st.asks = asks;
  }

  private pushHistory(st: SymState, t: number, p: number, auction: boolean, force = false): void {
    const lastPt = st.history[st.history.length - 1];
    if (!force && lastPt && t - lastPt.t < HISTORY_SAMPLE_MS) return;
    st.history.push(auction ? { t, p, a: true } : { t, p });
    if (st.history.length > HISTORY_MAX) st.history.splice(0, st.history.length - HISTORY_MAX);
  }

  private isUsMarketOpen(now: number): boolean {
    const p = getZonedParts(now, this.tz);
    const m = p.hour * 60 + p.minute;
    return p.weekday >= 1 && p.weekday <= 5 && m >= 16 * 60 + 30 && m < 23 * 60;
  }

  private toQuote(st: SymState): Quote {
    const bid = st.bids[0];
    const ask = st.asks[0];
    const change = st.last - st.prevClose;
    const quote: Quote = {
      symbol: st.spec.symbol,
      last: st.last,
      bid: bid?.price ?? 0,
      ask: ask?.price ?? 0,
      bidSize: bid?.qty ?? 0,
      askSize: ask?.qty ?? 0,
      spread: bid && ask ? Math.max(0, ask.price - bid.price) : 0,
      volume: st.volume,
      turnover: Math.round(st.turnover),
      open: st.open,
      high: st.high,
      low: st.low,
      prevClose: st.prevClose,
      change,
      changePct: (change / st.prevClose) * 100,
      depth: { bids: st.bids.map((l) => ({ ...l })), asks: st.asks.map((l) => ({ ...l })) },
      indicativePrice: st.indicative,
      closingPrice: st.closingPrice,
      halt: this.opts.circuitBreaker.getHalt(st.spec.symbol, this.now),
      ts: this.now,
    };
    if (st.usPrice !== null) {
      const parity = st.usPrice * this.fx;
      quote.dual = {
        usPrice: Math.round(st.usPrice * 100) / 100,
        fxUsdIls: Math.round(this.fx * 10_000) / 10_000,
        parityIls: Math.round(parity * 100) / 100,
        premiumPct: (st.last / parity - 1) * 100,
        usMarketOpen: this.isUsMarketOpen(this.now),
      };
    }
    return quote;
  }

  private cbEvent(e: CircuitBreakerEvent): SimEvent {
    const who = e.scope === 'MARKET' ? 'ALL INSTRUMENTS' : e.symbol!;
    return {
      kind: e.kind,
      scope: e.scope,
      ...(e.symbol ? { symbol: e.symbol } : {}),
      halt: e.halt,
      message: e.kind === 'HALT' ? `${who} halted — ${e.halt.reason}` : `${who} resumed trading`,
    };
  }
}
