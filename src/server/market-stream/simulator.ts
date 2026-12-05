/**
 * TACT-like market model.
 *
 * Each instrument has a latent "fair" price following a correlated GBM (common market factor +
 * idiosyncratic noise, rare jump shocks). What the market *shows* depends on the instrument's phase
 * (opening groups A / B / bonds open at different times — see market-schedule/schedule.ts):
 *  - PRE_OPENING / OPENING_AUCTION: no trades; an indicative (theoretical) opening price is published.
 *  - Opening: the group's opening is evaluated first (TASE investor-protection rules):
 *      group A — theoretical TA-35 ≥ 2.5% or a TA-35 constituent ≥ 7% from base → opening of all
 *      shares delayed 3–4 min (at most twice); then ≥ 5% → opening postponed 29–30 min.
 *      other securities — theoretical price beyond the static tolerance → that security's opening
 *      delayed 3–4 min (at most twice).
 *    Then the uncross: a single opening price, which becomes the static reference.
 *  - CONTINUOUS_TRADING: trades at the fair price unless the trade would breach the static/dynamic
 *    tolerance → volatility interruption (5–6 min) followed by a re-opening auction.
 *    TA-35 circuit breakers: 8% → equities halted 30 min, 12% → rest of day.
 *  - PRE_CLOSING_AND_CLOSING_AUCTION: no trades; indicative closing price published.
 *  - → TAL: closing auction sets the official closing price (auction price if its turnover reaches
 *    the TASE threshold, otherwise blended with the latest continuous trades); TAL trades at it only.
 * Dual-listed stocks are pulled toward US parity (US price × USD/ILS), with the US leg moving
 * only during US hours. ETFs track the simulated TA indices.
 */
import type {
  BookLevel,
  HaltStatus,
  IndexId,
  IndexQuote,
  Liquidity,
  Quote,
  TickPoint,
  TradingGroup,
  TradingPhase,
} from '../../shared/types';
import { INDEX_IDS } from '../../shared/types';
import { roundToTick } from '../../shared/math';
import { closingTurnoverThreshold, tickSizeFor } from '../../shared/tase-rules';
import type { MarketSchedule } from '../market-schedule/schedule';
import { getZonedParts, TASE_TIMEZONE } from '../market-schedule/time';
import { CircuitBreaker, END_OF_DAY, type CircuitBreakerEvent } from './circuit-breaker';
import { BASE_FX_USD_ILS, INDEX_BASES, isEquityMarket, TA125_MIX, type InstrumentSpec } from './instruments';
import { Rng } from './rng';

const SESSION_SECONDS = 7 * 3600;
const HISTORY_SAMPLE_MS = 15_000;
const HISTORY_MAX = 2000;
/** Hourly mean-reversion speed of a dual-listed TASE price toward US parity */
const PARITY_KAPPA_PER_HOUR = 0.9;
/** Decay of the "latest continuous trades" window used for the closing-price fallback */
const RECENT_TAU_SEC = 600;

const AUCTION_PHASES: readonly TradingPhase[] = ['PRE_OPENING', 'OPENING_AUCTION', 'PRE_CLOSING_AND_CLOSING_AUCTION'];
const OPEN_PHASES: readonly TradingPhase[] = ['CONTINUOUS_TRADING', 'PRE_CLOSING_AND_CLOSING_AUCTION', 'TAL'];

interface SymState {
  spec: InstrumentSpec;
  phase: TradingPhase;
  /** Opening auction for today has happened */
  opened: boolean;
  /** Effective opening time today (scheduled + delays) */
  openAt: number | null;
  openDelays: number;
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
  /** Exponentially-weighted recent continuous trading (qty / turnover) */
  recentQty: number;
  recentTurn: number;
  bids: BookLevel[];
  asks: BookLevel[];
  history: TickPoint[];
}

/** Hidden basket (TA-35 members not modelled as instruments; TA-90): ratio to its start level. */
interface Basket {
  fair: number;
  last: number;
  vol: number;
  beta: number;
}

export interface SimulatorOptions {
  seed: number;
  shockRatePerHour: number;
  circuitBreaker: CircuitBreaker;
  schedule: MarketSchedule;
  timezone?: string;
}

export type SimEvent =
  | {
      kind: 'HALT' | 'RESUME' | 'SHOCK' | 'DELAY';
      scope: 'SYMBOL' | 'MARKET';
      symbol?: string;
      halt?: HaltStatus;
      message: string;
    }
  | { kind: 'AUCTION'; symbol: string; liquidity: Exclude<Liquidity, 'CONTINUOUS' | 'TAL'>; price: number; phase: TradingPhase }
  | { kind: 'PHASE'; symbol: string; from: TradingPhase; to: TradingPhase };

export class MarketSimulator {
  private readonly rng: Rng;
  private readonly states = new Map<string, SymState>();
  private readonly tz: string;
  private readonly schedule: MarketSchedule;
  private readonly cb: CircuitBreaker;
  private fx = BASE_FX_USD_ILS;
  private indexPrevClose: Record<IndexId, number>;
  private readonly residual: Basket = { fair: 1, last: 1, vol: 0.016, beta: 0.75 };
  private readonly ta90: Basket = { fair: 1, last: 1, vol: 0.013, beta: 0.8 };
  private readonly residualWeight: number;
  private sessionDate: string | null = null;
  private groupADelays = 0;
  private groupAPostponed = false;
  private now = 0;

  constructor(
    specs: InstrumentSpec[],
    private readonly opts: SimulatorOptions,
  ) {
    this.rng = new Rng(opts.seed);
    this.tz = opts.timezone ?? TASE_TIMEZONE;
    this.schedule = opts.schedule;
    this.cb = opts.circuitBreaker;
    for (const spec of specs) {
      this.states.set(spec.symbol, {
        spec,
        phase: 'CLOSED',
        opened: false,
        openAt: null,
        openDelays: 0,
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
        recentQty: 0,
        recentTurn: 0,
        bids: [],
        asks: [],
        history: [],
      });
    }
    const modelled = specs.filter((s) => s.indices.includes('TA-35')).reduce((a, s) => a + s.indexWeight, 0);
    this.residualWeight = Math.max(0, 100 - modelled);
    this.indexPrevClose = this.computeIndices('last');
    for (const st of this.states.values()) this.rebuildDepth(st);
  }

  get circuitBreaker(): CircuitBreaker {
    return this.cb;
  }

  get specs(): InstrumentSpec[] {
    return [...this.states.values()].map((s) => s.spec);
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────

  /** Align the model with the market state at engine start (no delays / halts are replayed). */
  initialize(now: number): void {
    this.now = now;
    const date = this.schedule.localDate(now);
    const tl = this.schedule.timeline(date);
    if (tl && now >= tl.preOpening) this.startSession(date, false);
    for (const st of this.states.values()) {
      st.phase = this.schedule.phaseAt(now, st.spec.tradingGroup);
      if (OPEN_PHASES.includes(st.phase)) {
        st.opened = true;
        st.open = st.high = st.low = st.last;
        this.cb.setStaticReference(st.spec.symbol, st.last);
      }
      if (st.phase === 'TAL') st.closingPrice = st.last;
      if (AUCTION_PHASES.includes(st.phase)) st.indicative = this.px(st, st.fair);
      this.rebuildDepth(st);
      this.pushHistory(st, now, st.indicative ?? st.last, AUCTION_PHASES.includes(st.phase), true);
    }
  }

  private startSession(date: string, overnightGap = true): void {
    const tl = this.schedule.timeline(date)!;
    this.sessionDate = date;
    for (const st of this.states.values()) {
      st.prevClose = st.closingPrice ?? st.last;
      st.last = st.prevClose;
      if (overnightGap) st.fair = st.prevClose * Math.exp(st.spec.dailyVol * 0.35 * this.rng.gauss());
      st.open = st.high = st.low = null;
      st.volume = st.turnover = 0;
      st.recentQty = st.recentTurn = 0;
      st.indicative = null;
      st.closingPrice = null;
      st.opened = false;
      st.openAt = tl.opening[st.spec.tradingGroup];
      st.openDelays = 0;
      st.history = [];
    }
    for (const b of [this.residual, this.ta90]) {
      if (overnightGap) b.fair = b.last * Math.exp(b.vol * 0.35 * this.rng.gauss());
    }
    this.groupADelays = 0;
    this.groupAPostponed = false;
    this.indexPrevClose = this.computeIndices('last');
    this.cb.resetSession(
      [...this.states.values()].map((s) => ({
        symbol: s.spec.symbol,
        basePrice: s.prevClose,
        cls: s.spec.volatilityClass,
        equityMarket: isEquityMarket(s.spec.volatilityClass),
      })),
      this.indexPrevClose['TA-35'],
    );
  }

  /** Next instant after `t` at which some instrument may change phase (incl. delayed openings). */
  nextBoundary(t: number): number {
    let b = this.schedule.nextBoundary(t);
    for (const st of this.states.values()) {
      if (!st.opened && st.openAt !== null && st.openAt > t && st.openAt < b) b = st.openAt;
    }
    return b;
  }

  /** Apply all phase transitions due at `now` (call at every boundary returned by nextBoundary). */
  advance(now: number): SimEvent[] {
    this.now = now;
    const events: SimEvent[] = [];
    const date = this.schedule.localDate(now);
    const tl = this.schedule.timeline(date);
    if (tl && now >= tl.preOpening && now < tl.end && this.sessionDate !== date) this.startSession(date);

    this.evaluateOpenings(now, events);

    for (const st of this.states.values()) {
      const to = this.targetPhase(st, now);
      if (to !== st.phase) this.transition(st, to, now, events);
    }
    return events;
  }

  private targetPhase(st: SymState, now: number): TradingPhase {
    const sched = this.schedule.phaseAt(now, st.spec.tradingGroup);
    if (sched === 'CONTINUOUS_TRADING' && !st.opened) return 'OPENING_AUCTION';
    return sched;
  }

  /** Opening delays / postponements, then the opening uncross for every security that is due. */
  private evaluateOpenings(now: number, events: SimEvent[]): void {
    const due: SymState[] = [];
    for (const st of this.states.values()) {
      if (st.opened || st.openAt === null) continue;
      const sched = this.schedule.phaseAt(now, st.spec.tradingGroup);
      if (sched === 'CLOSED' || sched === 'PRE_OPENING' || sched === 'OPENING_AUCTION') continue;
      // A delayed opening never runs into the pre-closing phase.
      if (sched !== 'CONTINUOUS_TRADING' || st.openAt <= now) due.push(st);
    }
    if (due.length === 0) return;
    const forced = (st: SymState) => this.schedule.phaseAt(now, st.spec.tradingGroup) !== 'CONTINUOUS_TRADING';

    // 1) Group A (shares & share-market ETFs): TA-35-based delays and postponement.
    const dueA = due.filter((st) => st.spec.tradingGroup === 'A' && !forced(st));
    if (dueA.length > 0) {
      const { openingDelayIndexPct, openingDelayConstituentPct, openingPostponePct } = this.cb.config.index;
      const idx = this.computeIndices('fair')['TA-35'];
      const idxPct = (idx / this.indexPrevClose['TA-35'] - 1) * 100;
      let worst: { sym: string; pct: number } | null = null;
      for (const st of this.states.values()) {
        if (!st.spec.indices.includes('TA-35')) continue;
        const pct = (this.px(st, st.fair) / st.prevClose - 1) * 100;
        if (!worst || Math.abs(pct) > Math.abs(worst.pct)) worst = { sym: st.spec.symbol, pct };
      }
      const fmt = (x: number) => `${x > 0 ? '+' : ''}${x.toFixed(2)}%`;
      let delayMs = 0;
      let message = '';
      if (this.groupADelays < this.cb.config.openingDelayMs.maxDelays && (Math.abs(idxPct) >= openingDelayIndexPct || (worst && Math.abs(worst.pct) >= openingDelayConstituentPct))) {
        this.groupADelays++;
        delayMs = this.cb.openingDelay();
        const why = Math.abs(idxPct) >= openingDelayIndexPct ? `theoretical TA-35 ${fmt(idxPct)} vs base (≥ ${openingDelayIndexPct}%)` : `${worst!.sym} theoretical opening ${fmt(worst!.pct)} (≥ ${openingDelayConstituentPct}%)`;
        message = `Opening of all shares delayed ${Math.round(delayMs / 60_000)} min (delay ${this.groupADelays}/2): ${why}`;
      } else if (!this.groupAPostponed && this.groupADelays >= this.cb.config.openingDelayMs.maxDelays && Math.abs(idxPct) >= openingPostponePct) {
        this.groupAPostponed = true;
        this.cb.markFirstBreakerUsed();
        delayMs = this.cb.openingPostponement();
        message = `Pre-opening circuit breaker: theoretical TA-35 ${fmt(idxPct)} (≥ ${openingPostponePct}%) — opening postponed ${Math.round(delayMs / 60_000)} min`;
      }
      if (delayMs > 0) {
        for (const st of this.states.values()) if (st.spec.tradingGroup === 'A' && !st.opened) st.openAt = now + delayMs;
        events.push({ kind: 'DELAY', scope: 'MARKET', message });
      }
    }

    // 2) Per-security static check (securities not covered by the TA-35 rule), then uncross.
    for (const st of due) {
      if (st.openAt !== null && st.openAt > now) continue; // delayed above
      const theo = this.px(st, st.fair);
      const tol = this.cb.tolerance(st.spec.symbol);
      const pct = (theo / st.prevClose - 1) * 100;
      if (!forced(st) && st.spec.volatilityClass !== 'TA35' && Math.abs(pct) >= tol.static && st.openDelays < this.cb.config.openingDelayMs.maxDelays) {
        st.openDelays++;
        const ms = this.cb.openingDelay();
        st.openAt = now + ms;
        events.push({
          kind: 'DELAY',
          scope: 'SYMBOL',
          symbol: st.spec.symbol,
          message: `${st.spec.symbol} opening delayed ${Math.round(ms / 60_000)} min (delay ${st.openDelays}/2): theoretical price ${pct > 0 ? '+' : ''}${pct.toFixed(2)}% breaches the ±${tol.static}% static tolerance`,
        });
        continue;
      }
      this.openingUncross(st, events);
    }
  }

  private openingUncross(st: SymState, events: SimEvent[]): void {
    const open = this.px(st, st.fair);
    const qty = this.lots(st, ((st.spec.advIls * 0.04) / open) * this.rng.uniform(0.5, 1.5));
    st.opened = true;
    st.openAt = null;
    st.open = st.high = st.low = st.last = open;
    st.volume += qty;
    st.turnover += qty * open;
    st.indicative = null;
    this.cb.setStaticReference(st.spec.symbol, open);
    events.push({ kind: 'AUCTION', symbol: st.spec.symbol, liquidity: 'OPENING_AUCTION', price: open, phase: 'OPENING_AUCTION' });
  }

  private transition(st: SymState, to: TradingPhase, now: number, events: SimEvent[]): void {
    const from = st.phase;
    if (to === 'TAL') {
      this.closingAuction(st, events);
    } else if (AUCTION_PHASES.includes(to)) {
      st.indicative = this.isHaltedForDay(st) ? null : this.px(st, st.fair);
    } else if (to === 'CONTINUOUS_TRADING') {
      st.indicative = null;
    } else if (to === 'CLOSED') {
      st.indicative = null;
      if (st.closingPrice === null) st.closingPrice = st.last;
    }
    st.phase = to;
    this.rebuildDepth(st);
    this.pushHistory(st, now, st.indicative ?? st.last, AUCTION_PHASES.includes(to), true);
    events.push({ kind: 'PHASE', symbol: st.spec.symbol, from, to });
  }

  /**
   * Official closing price: the closing-auction price when the auction turnover reaches the TASE
   * threshold for the security's class; otherwise a turnover-weighted blend of the auction and the
   * latest continuous trades (TASE's exact window is approximated by an exponential 10-min window).
   */
  private closingAuction(st: SymState, events: SimEvent[]): void {
    st.indicative = null;
    if (this.isHaltedForDay(st) || !st.opened) {
      st.closingPrice = st.last;
      return;
    }
    const auctionPx = this.px(st, st.fair);
    const qty = this.lots(st, ((st.spec.advIls * 0.08) / auctionPx) * this.rng.uniform(0.3, 1.7));
    const auctionTurn = qty * auctionPx;
    let close = auctionPx;
    if (auctionTurn < closingTurnoverThreshold(st.spec.volatilityClass) && st.recentQty > 0) {
      close = this.px(st, (auctionTurn + st.recentTurn) / (qty + st.recentQty));
    }
    st.closingPrice = st.last = close;
    st.high = Math.max(st.high ?? close, close);
    st.low = Math.min(st.low ?? close, close);
    st.volume += qty;
    st.turnover += auctionTurn;
    events.push({ kind: 'AUCTION', symbol: st.spec.symbol, liquidity: 'CLOSING_AUCTION', price: close, phase: 'PRE_CLOSING_AND_CLOSING_AUCTION' });
  }

  // ── Simulation step ─────────────────────────────────────────────────────

  step(now: number, dtMs: number): SimEvent[] {
    this.now = now;
    const events: SimEvent[] = [];
    for (const e of this.cb.expire(now)) {
      events.push(this.cbEvent(e));
      if (e.kind === 'RESUME') this.reopen(e, now, events);
    }
    const anyOpen = [...this.states.values()].some((s) => s.phase !== 'CLOSED');
    if (!anyOpen) return events;

    const dtSec = Math.max(0, Math.min(dtMs, 5 * 60_000)) / 1000;
    const scale = Math.sqrt(dtSec / SESSION_SECONDS);
    const marketZ = this.rng.gauss();
    this.fx *= Math.exp(0.005 * scale * this.rng.gauss());
    const usOpen = this.isUsMarketOpen(now);
    const decay = Math.exp(-dtSec / RECENT_TAU_SEC);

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

      if (st.phase === 'CONTINUOUS_TRADING' && st.spec.assetClass === 'EQUITY' && !this.isHalted(st)) {
        const pShock = this.opts.shockRatePerHour * (dtSec / 3600);
        if (this.rng.next() < pShock) {
          const pct = (this.rng.next() < 0.5 ? -1 : 1) * this.rng.uniform(5, 13);
          st.fair *= 1 + pct / 100;
          events.push({ kind: 'SHOCK', scope: 'SYMBOL', symbol: st.spec.symbol, message: `News shock ${pct > 0 ? '+' : ''}${pct.toFixed(1)}% on ${st.spec.symbol}` });
        }
      }
    }
    const equitiesTrading = this.marketPhase() === 'CONTINUOUS_TRADING' && !this.cb.isMarketHalted(now);
    for (const b of [this.residual, this.ta90]) {
      const sigma = b.vol * scale;
      b.fair *= Math.exp(sigma * (b.beta * marketZ + Math.sqrt(1 - b.beta * b.beta) * this.rng.gauss()) - 0.5 * sigma * sigma);
      if (equitiesTrading) b.last = b.fair;
    }

    // 2) Phase-specific market behaviour for non-ETF instruments, then index trackers.
    for (const st of this.states.values()) if (!st.spec.tracks) this.applyPhase(st, dtSec, decay, now, events);
    const fairIdx = this.computeIndices('fair');
    for (const st of this.states.values()) {
      if (!st.spec.tracks) continue;
      const ratio = st.spec.basePrice / INDEX_BASES[st.spec.tracks];
      st.fair = fairIdx[st.spec.tracks] * ratio * (1 + 0.0004 * this.rng.gauss());
      this.applyPhase(st, dtSec, decay, now, events);
    }

    // 3) TA-35 market-wide circuit breakers.
    const mp = this.marketPhase();
    if (mp === 'CONTINUOUS_TRADING') {
      const e = this.cb.checkIndex(this.computeIndices('last')['TA-35'], now, 'CONTINUOUS_TRADING');
      if (e) events.push(this.cbEvent(e));
    } else if (mp === 'PRE_CLOSING_AND_CLOSING_AUCTION') {
      const e = this.cb.checkIndex(this.computeIndices('fair')['TA-35'], now, 'PRE_CLOSING_AND_CLOSING_AUCTION');
      if (e) events.push(this.cbEvent(e));
    }
    return events;
  }

  /** Re-opening auction after a volatility interruption / market halt (continuous phase only). */
  private reopen(e: CircuitBreakerEvent, now: number, events: SimEvent[]): void {
    const targets = e.symbol
      ? [this.states.get(e.symbol)!]
      : [...this.states.values()].filter((s) => isEquityMarket(s.spec.volatilityClass));
    for (const st of targets) {
      if (!st || st.phase !== 'CONTINUOUS_TRADING' || this.isHalted(st)) continue;
      const price = this.px(st, st.fair);
      const qty = this.lots(st, ((st.spec.advIls * 0.01) / price) * this.rng.uniform(0.5, 1.5));
      this.trade(st, price, qty, now);
      st.indicative = null;
      this.cb.setStaticReference(st.spec.symbol, price);
      events.push({ kind: 'AUCTION', symbol: st.spec.symbol, liquidity: 'REOPENING_AUCTION', price, phase: 'CONTINUOUS_TRADING' });
    }
  }

  private applyPhase(st: SymState, dtSec: number, decay: number, now: number, events: SimEvent[]): void {
    switch (st.phase) {
      case 'PRE_OPENING':
      case 'OPENING_AUCTION':
      case 'PRE_CLOSING_AND_CLOSING_AUCTION':
        if (this.isHaltedForDay(st)) break;
        st.indicative = this.px(st, st.fair);
        this.rebuildDepth(st);
        this.pushHistory(st, now, st.indicative, true);
        break;
      case 'CONTINUOUS_TRADING': {
        st.recentQty *= decay;
        st.recentTurn *= decay;
        const price = this.px(st, st.fair);
        if (this.isHalted(st)) {
          st.indicative = price;
          this.rebuildDepth(st);
          break;
        }
        const e = this.cb.checkTrade(st.spec.symbol, price, st.last, now);
        if (e) {
          // The breaching trade is not executed; the security enters a volatility interruption.
          events.push(this.cbEvent(e));
          st.indicative = price;
          this.rebuildDepth(st);
          break;
        }
        const expected = (st.spec.advIls / price) * (dtSec / SESSION_SECONDS);
        const qty = this.lots(st, expected * this.rng.uniform(0.2, 1.8));
        this.trade(st, price, qty, now);
        st.recentQty += qty;
        st.recentTurn += qty * price;
        break;
      }
      case 'TAL': {
        if (this.isHalted(st)) break;
        const close = st.closingPrice ?? st.last;
        const expected = ((st.spec.advIls * 0.02) / close) * (dtSec / 300);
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

  /** Inject a price shock (demo / testing of the volatility safeguard). */
  applyShock(symbol: string, pct: number, now: number): SimEvent[] {
    const st = this.states.get(symbol);
    if (!st) throw new Error(`Unknown symbol ${symbol}`);
    this.now = now;
    st.fair *= 1 + pct / 100;
    const events: SimEvent[] = [
      { kind: 'SHOCK', scope: 'SYMBOL', symbol, message: `Manual shock ${pct > 0 ? '+' : ''}${pct}% on ${symbol}` },
    ];
    if (st.phase === 'CONTINUOUS_TRADING' && !this.isHalted(st)) {
      const price = this.px(st, st.fair);
      const e = this.cb.checkTrade(symbol, price, st.last, now);
      if (e) {
        events.push(this.cbEvent(e));
        st.indicative = price;
        this.rebuildDepth(st);
      } else {
        this.trade(st, price, 0, now);
      }
    } else if (AUCTION_PHASES.includes(st.phase)) {
      st.indicative = this.px(st, st.fair);
      this.rebuildDepth(st);
    }
    return events;
  }

  // ── Views ───────────────────────────────────────────────────────────────

  getPhase(symbol: string): TradingPhase | undefined {
    return this.states.get(symbol)?.phase;
  }

  /** Market-level phase = group A (shares), including delayed openings. */
  marketPhase(): TradingPhase {
    for (const st of this.states.values()) if (st.spec.tradingGroup === 'A') return st.phase;
    return 'CLOSED';
  }

  /** Effective (possibly delayed) opening time of group A while it has not opened yet. */
  pendingOpening(group: TradingGroup = 'A'): number | null {
    let t: number | null = null;
    for (const st of this.states.values()) {
      if (st.spec.tradingGroup === group && !st.opened && st.openAt !== null) t = t === null ? st.openAt : Math.min(t, st.openAt);
    }
    return t;
  }

  getQuote(symbol: string): Quote | undefined {
    const st = this.states.get(symbol);
    return st ? this.toQuote(st) : undefined;
  }

  getQuotes(): Quote[] {
    return [...this.states.values()].map((s) => this.toQuote(s));
  }

  getIndices(): IndexQuote[] {
    const values = this.computeIndices('last');
    const halted = this.cb.isMarketHalted(this.now);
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
    return this.cb.getHalt(symbol, this.now);
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private isHalted(st: SymState): boolean {
    return this.cb.getHalt(st.spec.symbol, this.now) !== null;
  }

  private isHaltedForDay(st: SymState): boolean {
    return this.cb.getHalt(st.spec.symbol, this.now)?.until === END_OF_DAY;
  }

  private tick(st: SymState, price: number): number {
    return tickSizeFor(price, st.spec.assetClass);
  }

  private px(st: SymState, price: number): number {
    const p = Math.max(price, 0.001);
    return roundToTick(Math.max(p, this.tick(st, p)), this.tick(st, p));
  }

  private lots(st: SymState, qty: number): number {
    const lot = st.spec.lotSize;
    return Math.max(0, Math.round(qty / lot) * lot);
  }

  /**
   * 'last' = traded levels; 'fair' = theoretical levels (indicative / latent prices).
   * TA-35 = weighted price relatives of the modelled constituents + the hidden residual basket.
   */
  private computeIndices(mode: 'last' | 'fair'): Record<IndexId, number> {
    let num = 0;
    let den = 0;
    for (const st of this.states.values()) {
      if (!st.spec.indices.includes('TA-35')) continue;
      const p = mode === 'last' ? st.last : this.px(st, st.fair);
      num += st.spec.indexWeight * (p / st.spec.basePrice);
      den += st.spec.indexWeight;
    }
    num += this.residualWeight * (mode === 'last' ? this.residual.last : this.residual.fair);
    den += this.residualWeight;
    const ta35 = INDEX_BASES['TA-35'] * (den > 0 ? num / den : 1);
    const ta90 = INDEX_BASES['TA-90'] * (mode === 'last' ? this.ta90.last : this.ta90.fair);
    const ta125 =
      INDEX_BASES['TA-125'] * (TA125_MIX.ta35 * (ta35 / INDEX_BASES['TA-35']) + TA125_MIX.ta90 * (ta90 / INDEX_BASES['TA-90']));
    return { 'TA-35': ta35, 'TA-125': ta125, 'TA-90': ta90 };
  }

  private rebuildDepth(st: SymState): void {
    if (st.phase === 'TAL' && st.closingPrice !== null) {
      const q = this.lots(st, (st.spec.advIls / 2000 / st.closingPrice) * this.rng.uniform(0.5, 1.5)) || st.spec.lotSize;
      st.bids = [{ price: st.closingPrice, qty: q }];
      st.asks = [{ price: st.closingPrice, qty: this.lots(st, q * this.rng.uniform(0.6, 1.4)) || st.spec.lotSize }];
      return;
    }
    const center = this.px(st, st.indicative ?? st.last);
    const tick = this.tick(st, center);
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
      halt: this.cb.getHalt(st.spec.symbol, this.now),
      phase: st.phase,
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
    const who = e.scope === 'MARKET' ? 'Equities market (shares & share ETFs)' : e.symbol!;
    return {
      kind: e.kind,
      scope: e.scope,
      ...(e.symbol ? { symbol: e.symbol } : {}),
      halt: e.halt,
      message: e.kind === 'HALT' ? `${who} — ${e.halt.reason}` : `${who}: trading resumes via a re-opening auction`,
    };
  }
}
