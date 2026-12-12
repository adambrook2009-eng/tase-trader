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
  Bar,
  BarsResponse,
  PerformanceRefs,
  PerfPeriod,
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
import { addDays as addDaysUtc, getZonedParts, TASE_TIMEZONE } from '../market-schedule/time';
import { CircuitBreaker, END_OF_DAY, type CircuitBreakerEvent } from './circuit-breaker';
import { BASE_FX_USD_ILS, INDEX_BASES, isEquityMarket, TA125_MIX, TA90_HIDDEN_MCAP_B, type InstrumentSpec } from './instruments';
import { Rng } from './rng';

const SESSION_SECONDS = 7 * 3600;
const HISTORY_SAMPLE_MS = 15_000;
const HISTORY_MAX = 2000;
/** Hourly mean-reversion speed of a dual-listed TASE price toward US parity */
const PARITY_KAPPA_PER_HOUR = 0.9;
/** Decay of the "latest continuous trades" window used for the closing-price fallback */
const RECENT_TAU_SEC = 600;
/** Synthetic daily history generated before the simulator start (≈ one year of trading days) */
const HISTORY_DAYS = 260;
/** Of which the most recent days also get synthetic 1-minute candles */
const INTRADAY_HISTORY_DAYS = 3;
const INTRADAY_MAX = 4000;
const DAILY_MAX = 1000;

/** Daily candle key: midnight UTC of the trading date */
const dateUtc = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};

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
  /** 1-minute candles (recent sessions incl. today) */
  intraday: Bar[];
  /** Completed trading days */
  daily: Bar[];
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
  private historyStart = 0;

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
        intraday: [],
        daily: [],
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
    this.historyStart = now;
    const date = this.schedule.localDate(now);
    const tl = this.schedule.timeline(date);
    this.buildSyntheticHistory(date);
    if (tl && now >= tl.preOpening) this.startSession(date, false);
    for (const st of this.states.values()) {
      st.phase = this.schedule.phaseAt(now, st.spec.tradingGroup);
      if (OPEN_PHASES.includes(st.phase) && tl) {
        // Started mid-session: synthesise today's candles from the opening to now.
        st.opened = true;
        const openT = tl.opening[st.spec.tradingGroup];
        const endT = Math.min(now, tl.closingAuction);
        const open = this.px(st, st.prevClose * Math.exp(st.spec.dailyVol * 0.3 * this.rng.gauss()));
        const bars = this.bridge(st, open, st.last, openT, endT, st.spec.dailyVol);
        st.intraday.push(...bars);
        st.open = open;
        st.high = Math.max(...bars.map((b) => b.h), st.last);
        st.low = Math.min(...bars.map((b) => b.l), st.last);
        st.volume = bars.reduce((a, b) => a + b.v, 0);
        st.turnover = bars.reduce((a, b) => a + b.v * b.c, 0);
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
    this.recordBar(st, this.now, open, qty);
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
      if (st.opened && st.open !== null && this.sessionDate) {
        const t = dateUtc(this.sessionDate);
        if (st.daily[st.daily.length - 1]?.t !== t) {
          st.daily.push({ t, o: st.open, h: st.high ?? st.closingPrice, l: st.low ?? st.closingPrice, c: st.closingPrice, v: st.volume });
          if (st.daily.length > DAILY_MAX) st.daily.splice(0, st.daily.length - DAILY_MAX);
        }
      }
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
    this.recordBar(st, this.now, close, qty);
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
        const inner = st.opened && st.open !== null ? this.intraStepPrints(st, st.last, price, now, dtSec, qty) : 0;
        this.trade(st, price, Math.max(0, qty - inner), now);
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
        // TAL trades all print at the closing price: add them to the closing-auction candle
        // instead of drawing a row of flat one-price candles.
        const lastBar = st.intraday[st.intraday.length - 1];
        if (lastBar && qty > 0) lastBar.v += qty;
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
    this.recordBar(st, now, price, qty);
    this.rebuildDepth(st);
    this.pushHistory(st, now, price, false);
  }

  // ── Candles ─────────────────────────────────────────────────────────────

  /**
   * The clock may advance many seconds per step (replay ×30 ≈ 30 s). Print the intermediate trades
   * along a Brownian bridge from the previous to the new price, so 1-minute candles get realistic
   * bodies and wicks instead of one-price dashes. Returns the quantity printed.
   */
  private intraStepPrints(st: SymState, from: number, to: number, now: number, dtSec: number, qty: number): number {
    const m = Math.min(12, Math.floor(dtSec / 2.5));
    if (m < 1 || !(from > 0) || !(to > 0)) return 0;
    const sigma = st.spec.dailyVol * Math.sqrt(dtSec / SESSION_SECONDS / (m + 1));
    const walk = [0];
    for (let i = 1; i <= m + 1; i++) walk.push(walk[i - 1]! + sigma * this.rng.gauss());
    const end = walk[m + 1]!;
    const drift = Math.log(to / from);
    const each = this.lots(st, qty / (m + 2));
    let printed = 0;
    for (let i = 1; i <= m; i++) {
      const f = i / (m + 1);
      const price = this.px(st, from * Math.exp(walk[i]! - f * end + f * drift));
      st.high = Math.max(st.high ?? price, price);
      st.low = Math.min(st.low ?? price, price);
      st.volume += each;
      st.turnover += each * price;
      printed += each;
      this.recordBar(st, now - dtSec * 1000 * (1 - f), price, each);
    }
    return printed;
  }

  private recordBar(st: SymState, now: number, price: number, qty: number): void {
    const t = Math.floor(now / 60_000) * 60_000;
    const last = st.intraday[st.intraday.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, price);
      last.l = Math.min(last.l, price);
      last.c = price;
      last.v += qty;
      return;
    }
    if (last && t < last.t) return; // never rewrite closed candles
    // Within a session a candle opens where the previous one closed — continuous, gap-free bars
    const o = last && t - last.t <= 10 * 60_000 ? last.c : price;
    st.intraday.push({ t, o, h: Math.max(o, price), l: Math.min(o, price), c: price, v: qty });
    if (st.intraday.length > INTRADAY_MAX) st.intraday.splice(0, st.intraday.length - INTRADAY_MAX);
  }

  /** 1-minute candles of a random walk pinned to `from` at startT and `to` at endT (Brownian bridge). */
  private bridge(st: SymState, from: number, to: number, startT: number, endT: number, dailyVol: number): Bar[] {
    const t0 = Math.floor(startT / 60_000) * 60_000;
    const n = Math.max(1, Math.floor((endT - t0) / 60_000));
    const sigma = dailyVol * Math.sqrt(1 / 420);
    const walk = [0];
    for (let i = 1; i <= n; i++) walk.push(walk[i - 1]! + sigma * this.rng.gauss());
    const drift = Math.log(to / from);
    const path = walk.map((w, i) => from * Math.exp(w - (i / n) * walk[n]! + (i / n) * drift));
    const perMinute = st.spec.advIls / 420;
    const bars: Bar[] = [];
    for (let i = 0; i < n; i++) {
      const o = this.px(st, path[i]!);
      const c = this.px(st, path[i + 1]!);
      const wick = 1 + sigma * 0.5 * Math.abs(this.rng.gauss());
      const h = this.px(st, Math.max(o, c) * wick);
      const l = this.px(st, Math.min(o, c) / wick);
      const v = this.lots(st, (perMinute / c) * this.rng.uniform(0.2, 1.8) * (i === 0 ? 8 : 1));
      bars.push({ t: t0 + i * 60_000, o, h, l, c, v });
    }
    return bars;
  }

  /**
   * Synthetic history before the simulator start, so charts have context: ~1 year of daily candles
   * ending at the base (last close) price, and 1-minute candles for the most recent days.
   * Clearly simulated — only the final close is a real TASE price.
   */
  private buildSyntheticHistory(today: string): void {
    const dates: string[] = [];
    let d = today;
    for (let i = 0; i < HISTORY_DAYS; i++) {
      d = this.schedule.lastTradingDateOnOrBefore(addDaysUtc(d, -1));
      dates.unshift(d);
    }
    const n = dates.length;
    const marketZ = dates.map(() => this.rng.gauss());
    for (const st of this.states.values()) {
      const vol = st.spec.tracks ? 0.011 : st.spec.dailyVol;
      const beta = st.spec.tracks ? 1 : st.spec.beta;
      const closes = new Array<number>(n);
      closes[n - 1] = st.prevClose;
      for (let i = n - 1; i > 0; i--) {
        const z = beta * marketZ[i]! + Math.sqrt(Math.max(0, 1 - beta * beta)) * this.rng.gauss();
        closes[i - 1] = closes[i]! / Math.exp(vol * z);
      }
      const daily: Bar[] = [];
      const intraday: Bar[] = [];
      for (let i = 0; i < n; i++) {
        const c = this.px(st, closes[i]!);
        const prev = i > 0 ? daily[i - 1]!.c : c;
        const o = this.px(st, prev * Math.exp(vol * 0.3 * this.rng.gauss()));
        const tl = this.schedule.timeline(dates[i]!);
        if (i >= n - INTRADAY_HISTORY_DAYS && tl) {
          const bars = this.bridge(st, o, c, tl.opening[st.spec.tradingGroup], tl.preClosing, vol);
          const auctionQty = this.lots(st, (st.spec.advIls * 0.08) / c);
          bars.push({ t: Math.floor(tl.closingAuction / 60_000) * 60_000, o: c, h: c, l: c, c, v: auctionQty });
          intraday.push(...bars);
          daily.push({
            t: dateUtc(dates[i]!),
            o,
            h: Math.max(...bars.map((b) => b.h)),
            l: Math.min(...bars.map((b) => b.l)),
            c,
            v: bars.reduce((a, b) => a + b.v, 0),
          });
        } else {
          const h = this.px(st, Math.max(o, c) * (1 + vol * 0.6 * Math.abs(this.rng.gauss())));
          const l = this.px(st, Math.min(o, c) / (1 + vol * 0.6 * Math.abs(this.rng.gauss())));
          daily.push({ t: dateUtc(dates[i]!), o, h, l, c, v: this.lots(st, (st.spec.advIls / c) * this.rng.uniform(0.5, 1.6)) });
        }
      }
      st.daily = daily;
      st.intraday = intraday;
    }
  }

  getBars(symbol: string, since?: number): BarsResponse | undefined {
    const st = this.states.get(symbol);
    if (!st) return undefined;
    const copy = (b: Bar) => ({ ...b });
    if (since !== undefined) {
      return { symbol, intraday: st.intraday.filter((b) => b.t >= since).map(copy), syntheticBefore: this.historyStart };
    }
    return { symbol, intraday: st.intraday.map(copy), daily: st.daily.map(copy), syntheticBefore: this.historyStart };
  }

  /**
   * Reference closes for multi-period performance: the close N trading days before the current
   * session (1W = 5, 1M = 21, 3M = 63, 1Y = 252) and the last close of the previous year (YTD).
   */
  getPerformance(): PerformanceRefs {
    const today = dateUtc(this.sessionDate ?? this.schedule.localDate(this.now));
    const yearStart = Date.UTC(new Date(today).getUTCFullYear(), 0, 1);
    const out: PerformanceRefs = {};
    for (const st of this.states.values()) {
      const past = st.daily[st.daily.length - 1]?.t === today ? st.daily.slice(0, -1) : st.daily;
      const n = past.length;
      if (!n) continue;
      const back = (k: number) => past[Math.max(0, n - k)]!.c;
      const refs: Partial<Record<PerfPeriod, number>> = { '1W': back(5), '1M': back(21), '3M': back(63), '1Y': back(252) };
      for (let i = n - 1; i >= 0; i--) {
        if (past[i]!.t < yearStart) {
          refs.YTD = past[i]!.c;
          break;
        }
      }
      out[st.spec.symbol] = refs;
    }
    return out;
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
    let n90 = TA90_HIDDEN_MCAP_B * (mode === 'last' ? this.ta90.last : this.ta90.fair);
    let d90 = TA90_HIDDEN_MCAP_B;
    for (const st of this.states.values()) {
      const w = st.spec.marketCapB;
      if (!w || !st.spec.indices.includes('TA-90')) continue;
      const p = mode === 'last' ? st.last : this.px(st, st.fair);
      n90 += w * (p / st.spec.basePrice);
      d90 += w;
    }
    const ta90 = INDEX_BASES['TA-90'] * (n90 / d90);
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
