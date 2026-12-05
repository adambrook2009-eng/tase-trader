/**
 * Circuit breakers (trading halts).
 *  - Symbol level: a move of ≥ stockThresholdPct from the reference price halts the symbol for
 *    stockHaltMs. After a halt the band re-centres on the halt price (next trigger needs a further move).
 *  - Market level: TA-35 moving ≥ indexThresholdPct from its previous close halts ALL instruments.
 * Thresholds are configurable approximations of TASE rules.
 */
import type { HaltStatus } from '../../shared/types';

export interface CircuitBreakerConfig {
  stockThresholdPct: number;
  stockHaltMs: number;
  indexThresholdPct: number;
  indexHaltMs: number;
}

export const DEFAULT_CIRCUIT_BREAKER: CircuitBreakerConfig = {
  stockThresholdPct: 10,
  stockHaltMs: 5 * 60_000,
  indexThresholdPct: 5,
  indexHaltMs: 15 * 60_000,
};

export interface CircuitBreakerEvent {
  kind: 'HALT' | 'RESUME';
  scope: 'SYMBOL' | 'MARKET';
  symbol?: string;
  halt: HaltStatus;
}

export class CircuitBreaker {
  private readonly refs = new Map<string, number>();
  private readonly halts = new Map<string, HaltStatus>();
  private marketHalt: HaltStatus | null = null;
  private indexRef = 0;

  constructor(readonly config: CircuitBreakerConfig = DEFAULT_CIRCUIT_BREAKER) {}

  /** New trading session: clear halts and set reference prices (typically previous close). */
  resetSession(refs: Iterable<[string, number]>, indexRef: number): void {
    this.refs.clear();
    this.halts.clear();
    this.marketHalt = null;
    for (const [s, p] of refs) this.refs.set(s, p);
    this.indexRef = indexRef;
  }

  getReference(symbol: string): number | undefined {
    return this.refs.get(symbol);
  }

  getHalt(symbol: string, now: number): HaltStatus | null {
    const h = this.halts.get(symbol);
    if (h && h.until > now) return h;
    if (this.marketHalt && this.marketHalt.until > now) return this.marketHalt;
    return null;
  }

  isMarketHalted(now: number): boolean {
    return !!this.marketHalt && this.marketHalt.until > now;
  }

  /** Evaluate a new trade price. Returns a HALT event if the band is breached. */
  checkPrice(symbol: string, price: number, now: number): CircuitBreakerEvent | null {
    if (this.getHalt(symbol, now)) return null;
    const ref = this.refs.get(symbol);
    if (!ref) {
      this.refs.set(symbol, price);
      return null;
    }
    const movePct = (price / ref - 1) * 100;
    if (Math.abs(movePct) < this.config.stockThresholdPct) return null;
    const halt: HaltStatus = {
      scope: 'SYMBOL',
      reason: `Circuit breaker: ${movePct > 0 ? '+' : ''}${movePct.toFixed(2)}% vs reference ${ref}`,
      since: now,
      until: now + this.config.stockHaltMs,
      triggerPct: movePct,
    };
    this.halts.set(symbol, halt);
    this.refs.set(symbol, price);
    return { kind: 'HALT', scope: 'SYMBOL', symbol, halt };
  }

  /** Evaluate the TA-35 level for a market-wide halt. */
  checkIndex(value: number, now: number): CircuitBreakerEvent | null {
    if (this.isMarketHalted(now) || !this.indexRef) return null;
    const movePct = (value / this.indexRef - 1) * 100;
    if (Math.abs(movePct) < this.config.indexThresholdPct) return null;
    const halt: HaltStatus = {
      scope: 'MARKET',
      reason: `Market-wide halt: TA-35 ${movePct > 0 ? '+' : ''}${movePct.toFixed(2)}%`,
      since: now,
      until: now + this.config.indexHaltMs,
      triggerPct: movePct,
    };
    this.marketHalt = halt;
    this.indexRef = value;
    return { kind: 'HALT', scope: 'MARKET', halt };
  }

  /** Expire finished halts; returns RESUME events. */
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
}
