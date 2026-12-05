/**
 * TASE price-protection mechanisms (see src/shared/tase-rules.ts for sources):
 *
 * 1. Volatility safeguard (per security, continuous phase): a trade that would move the price by at
 *    least the STATIC tolerance (vs the last auction price — opening / re-opening — or the base price)
 *    or the DYNAMIC tolerance (vs the last trade) is not executed; the security's execution is held for
 *    5–6 minutes and then re-opens through an auction. Not re-armed by the auction that follows.
 * 2. TA-35 market-wide circuit breakers (equities market: shares + share-market ETFs):
 *    continuous: ≥ 8% vs the base index → 30-minute halt (once per day, and not if one already fired
 *    before the opening); ≥ 12% → halt until the end of the day. Pre-closing: > 12% → rest of day.
 *    Pre-opening delays / postponements are evaluated by the market model (MarketSimulator).
 */
import { END_OF_DAY_HALT, type HaltStatus, type VolatilityClass } from '../../shared/types';
import {
  INDEX_CIRCUIT_BREAKER,
  OPENING_DELAY_MS,
  PRICE_TOLERANCE,
  VOLATILITY_INTERRUPTION_MS,
} from '../../shared/tase-rules';

export const END_OF_DAY = END_OF_DAY_HALT;

export interface CircuitBreakerConfig {
  tolerance: Record<VolatilityClass, { static: number; dynamic: number }>;
  interruptionMs: { min: number; max: number };
  openingDelayMs: { min: number; max: number; maxDelays: number };
  index: typeof INDEX_CIRCUIT_BREAKER;
}

export const DEFAULT_CIRCUIT_BREAKER: CircuitBreakerConfig = {
  tolerance: PRICE_TOLERANCE,
  interruptionMs: VOLATILITY_INTERRUPTION_MS,
  openingDelayMs: OPENING_DELAY_MS,
  index: INDEX_CIRCUIT_BREAKER,
};

export interface CircuitBreakerEvent {
  kind: 'HALT' | 'RESUME';
  scope: 'SYMBOL' | 'MARKET';
  symbol?: string;
  halt: HaltStatus;
}

export interface SecurityRef {
  symbol: string;
  basePrice: number;
  cls: VolatilityClass;
  /** Part of the equities market (shares, share-market ETFs) — affected by TA-35 halts */
  equityMarket: boolean;
}

export class CircuitBreaker {
  private readonly staticRefs = new Map<string, number>();
  private readonly classes = new Map<string, VolatilityClass>();
  private readonly equityMarket = new Set<string>();
  private readonly halts = new Map<string, HaltStatus>();
  private marketHalt: HaltStatus | null = null;
  private indexBase = 0;
  private firstBreakerUsed = false;

  constructor(
    readonly config: CircuitBreakerConfig = DEFAULT_CIRCUIT_BREAKER,
    private readonly random: () => number = Math.random,
  ) {}

  /** New trading day: base prices become the static references; all halts are cleared. */
  resetSession(securities: Iterable<SecurityRef>, indexBase: number): void {
    this.staticRefs.clear();
    this.halts.clear();
    this.equityMarket.clear();
    this.marketHalt = null;
    this.firstBreakerUsed = false;
    this.indexBase = indexBase;
    for (const s of securities) {
      this.staticRefs.set(s.symbol, s.basePrice);
      this.classes.set(s.symbol, s.cls);
      if (s.equityMarket) this.equityMarket.add(s.symbol);
    }
  }

  get baseIndex(): number {
    return this.indexBase;
  }

  tolerance(symbol: string): { static: number; dynamic: number } {
    return this.config.tolerance[this.classes.get(symbol) ?? 'NON_TAMAR'];
  }

  /** After every auction (opening, re-opening) the auction price becomes the static reference. */
  setStaticReference(symbol: string, price: number): void {
    this.staticRefs.set(symbol, price);
  }

  getStaticReference(symbol: string): number | undefined {
    return this.staticRefs.get(symbol);
  }

  /** Mark that a market-wide breaker already fired before the opening (no first breaker in continuous). */
  markFirstBreakerUsed(): void {
    this.firstBreakerUsed = true;
  }

  getHalt(symbol: string, now: number): HaltStatus | null {
    const h = this.halts.get(symbol);
    if (h && h.until > now) return h;
    if (this.marketHalt && this.marketHalt.until > now && this.equityMarket.has(symbol)) return this.marketHalt;
    return null;
  }

  isMarketHalted(now: number): boolean {
    return !!this.marketHalt && this.marketHalt.until > now;
  }

  /** Price band within which a trade may execute without triggering the safeguard. */
  allowedBand(symbol: string, lastTrade: number): { lo: number; hi: number } {
    const tol = this.tolerance(symbol);
    const ref = this.staticRefs.get(symbol) ?? lastTrade;
    const lo = Math.max(ref * (1 - tol.static / 100), lastTrade * (1 - tol.dynamic / 100));
    const hi = Math.min(ref * (1 + tol.static / 100), lastTrade * (1 + tol.dynamic / 100));
    return { lo, hi };
  }

  /**
   * Continuous phase: evaluate a prospective trade. If it breaches the static or dynamic tolerance
   * the trade must NOT execute and the security enters a volatility interruption.
   */
  checkTrade(symbol: string, price: number, lastTrade: number, now: number): CircuitBreakerEvent | null {
    if (this.getHalt(symbol, now)) return null;
    const tol = this.tolerance(symbol);
    const ref = this.staticRefs.get(symbol) ?? lastTrade;
    const staticPct = (price / ref - 1) * 100;
    const dynamicPct = (price / lastTrade - 1) * 100;
    let which: string | null = null;
    let pct = 0;
    if (Math.abs(staticPct) >= tol.static) {
      which = `static ${tol.static}% vs auction/base price ${ref}`;
      pct = staticPct;
    } else if (Math.abs(dynamicPct) >= tol.dynamic) {
      which = `dynamic ${tol.dynamic}% vs last trade ${lastTrade}`;
      pct = dynamicPct;
    }
    if (!which) return null;
    const { min, max } = this.config.interruptionMs;
    const halt: HaltStatus = {
      scope: 'SYMBOL',
      reason: `Volatility interruption: ${pct > 0 ? '+' : ''}${pct.toFixed(2)}% breaches the ${which}; re-opening auction follows`,
      since: now,
      until: now + Math.round(min + (max - min) * this.random()),
      triggerPct: pct,
    };
    this.halts.set(symbol, halt);
    return { kind: 'HALT', scope: 'SYMBOL', symbol, halt };
  }

  /** TA-35 check for the continuous and pre-closing phases. */
  checkIndex(value: number, now: number, phase: 'CONTINUOUS_TRADING' | 'PRE_CLOSING_AND_CLOSING_AUCTION'): CircuitBreakerEvent | null {
    if (!this.indexBase || (this.marketHalt && this.marketHalt.until === END_OF_DAY)) return null;
    const movePct = (value / this.indexBase - 1) * 100;
    const abs = Math.abs(movePct);
    const { firstPct, firstHaltMs, secondPct } = this.config.index;
    const fmt = `${movePct > 0 ? '+' : ''}${movePct.toFixed(2)}%`;
    if (phase === 'PRE_CLOSING_AND_CLOSING_AUCTION') {
      return abs > secondPct ? this.haltMarket(`Second circuit breaker (pre-closing): TA-35 ${fmt} — equities halted until the end of the day`, now, END_OF_DAY, movePct) : null;
    }
    if (abs >= secondPct) {
      return this.haltMarket(`Second circuit breaker: TA-35 ${fmt} vs base — equities halted until the end of the day`, now, END_OF_DAY, movePct);
    }
    if (abs >= firstPct && !this.firstBreakerUsed && !this.isMarketHalted(now)) {
      this.firstBreakerUsed = true;
      return this.haltMarket(`First circuit breaker: TA-35 ${fmt} vs base — equities halted for 30 minutes`, now, now + firstHaltMs, movePct);
    }
    return null;
  }

  haltMarket(reason: string, now: number, until: number, triggerPct: number): CircuitBreakerEvent {
    const halt: HaltStatus = { scope: 'MARKET', reason, since: now, until, triggerPct };
    this.marketHalt = halt;
    return { kind: 'HALT', scope: 'MARKET', halt };
  }

  /** Expire finished halts; returns RESUME events (a re-opening auction follows each). */
  expire(now: number): CircuitBreakerEvent[] {
    const out: CircuitBreakerEvent[] = [];
    for (const [symbol, halt] of this.halts) {
      if (halt.until <= now) {
        this.halts.delete(symbol);
        out.push({ kind: 'RESUME', scope: 'SYMBOL', symbol, halt });
      }
    }
    if (this.marketHalt && this.marketHalt.until <= now) {
      out.push({ kind: 'RESUME', scope: 'MARKET', halt: this.marketHalt });
      this.marketHalt = null;
    }
    return out;
  }

  /** Random opening delay (3–4 minutes). */
  openingDelay(): number {
    const { min, max } = this.config.openingDelayMs;
    return Math.round(min + (max - min) * this.random());
  }

  /** Random opening postponement after the pre-opening breaker (29–30 minutes). */
  openingPostponement(): number {
    const { min, max } = this.config.index.openingPostponeMs;
    return Math.round(min + (max - min) * this.random());
  }
}
