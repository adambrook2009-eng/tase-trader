/**
 * Official TASE trading parameters in one place, each annotated with its source.
 * Sources (read December 2026):
 *  [VOL]   tase.co.il/en/content/knowledge_center/fluct_mechanism         — price monitoring / tolerance table
 *  [PROT]  tase.co.il/en/content/knowledge_center/investor_protection     — TA-35 circuit breakers, opening delays
 *  [SYS]   tase.co.il/en/content/knowledge_center/trading_system          — phases, order types, min sizes, closing price
 *  [HOURS] tase.co.il/en/content/knowledge_center/trading_vacation_schedule — timetable & holidays
 */
import type { AssetClass, OrderType, TradingPhase, VolatilityClass } from './types';

// ─── Price ticks ────────────────────────────────────────────────────────────
/**
 * Minimum price step by price level. TASE did not publish a tick table on the pages above; this
 * table is INFERRED from quoted TASE prices (e.g. 722.90 ag, 7,357 ag, 13,070 ag, 242,020 ag):
 *   < 1,000 ag → 0.1 ag · 1,000–9,999 ag → 1 ag · ≥ 10,000 ag → 10 ag.   (prices here are in ILS)
 */
export function tickSizeFor(priceIls: number, assetClass: AssetClass = 'EQUITY'): number {
  if (assetClass === 'BOND') return 0.01;
  if (priceIls < 10) return 0.001;
  if (priceIls < 100) return 0.01;
  return 0.1;
}

// ─── Volatility safeguard (price monitoring) [VOL] ──────────────────────────
/** Static (vs last auction / base price) and dynamic (vs last trade) tolerance, % */
export const PRICE_TOLERANCE: Record<VolatilityClass, { static: number; dynamic: number }> = {
  TA35: { static: 7, dynamic: 4 },
  TA90: { static: 8, dynamic: 4 },
  TAMAR_OTHER: { static: 9, dynamic: 5 }, // TA-SME60 and TA-Growth
  NON_TAMAR: { static: 12, dynamic: 10 },
  ETF: { static: 7, dynamic: 4 },
  GOV_BOND: { static: 2.5, dynamic: 1 },
  CORP_BOND: { static: 8, dynamic: 3 },
};
/** Continuous-phase volatility interruption: execution held 5–6 minutes, then an auction. */
export const VOLATILITY_INTERRUPTION_MS = { min: 5 * 60_000, max: 6 * 60_000 };
/** Opening postponement when the theoretical price breaches the static tolerance: 3–4 min, at most twice. */
export const OPENING_DELAY_MS = { min: 3 * 60_000, max: 4 * 60_000, maxDelays: 2 };

// ─── TA-35 market-wide circuit breakers [PROT] ──────────────────────────────
export const INDEX_CIRCUIT_BREAKER = {
  /** Pre-opening: theoretical TA-35 vs base index → opening delays for all shares */
  openingDelayIndexPct: 2.5,
  /** Pre-opening: a TA-35 constituent's theoretical price vs base → opening delays for all shares */
  openingDelayConstituentPct: 7,
  /** Pre-opening, after two delays: ≥ 5% → opening postponed 29–30 min */
  openingPostponePct: 5,
  openingPostponeMs: { min: 29 * 60_000, max: 30 * 60_000 },
  /** Continuous: ≥ 8% → equities halted for 30 min (once per day) */
  firstPct: 8,
  firstHaltMs: 30 * 60_000,
  /** Continuous / pre-closing: ≥ 12% → equities halted until the end of the day */
  secondPct: 12,
};

// ─── Order handling [SYS] ───────────────────────────────────────────────────
/** Pre-opening price band vs the base price (orders outside are rejected). */
export function preOpeningBandPct(assetClass: AssetClass): number {
  return assetClass === 'BOND' ? 6 : 35;
}

/** Minimum order value (ILS) in continuous trading. Auction phases: 1 unit. */
export function minContinuousOrderValue(assetClass: AssetClass): number {
  if (assetClass === 'BOND') return 30_000; // government bonds: NIS 30,000
  return 500; // shares, convertibles, share-market ETFs
}

/**
 * Closing auction price becomes the official close only if the auction turnover reaches this
 * threshold; otherwise the close is a weighted average with the latest continuous trades.
 */
export function closingTurnoverThreshold(cls: VolatilityClass): number {
  if (cls === 'TA35') return 400_000;
  if (cls === 'TA90') return 200_000;
  if (cls === 'GOV_BOND' || cls === 'CORP_BOND') return 400_000;
  return 100_000;
}

/**
 * Which order types each phase accepts [SYS]:
 *  Pre-opening: LMT, LMO (≈ our MARKET: executes only at the opening, remainder cancelled), STL
 *  Continuous:  LMT, MKT (remainder → LMT at last trade price), STL, IOC/FOK
 *  Pre-closing: LMT, TAL (held until the TAL phase)
 *  TAL:         TAL (quantity only, executes at the official closing price)
 */
export interface PhasePolicy {
  allowed: boolean;
  reason?: string;
  warning?: string;
}

export function phaseOrderPolicy(type: OrderType, phase: TradingPhase): PhasePolicy {
  const isStop = type === 'STOP' || type === 'STOP_LIMIT';
  switch (phase) {
    case 'CLOSED':
      return { allowed: false, reason: 'Market is closed — order entry opens at 09:25 (pre-opening)' };
    case 'PRE_OPENING':
    case 'OPENING_AUCTION':
      if (type === 'TAL') return { allowed: false, reason: 'TAL orders are accepted from the pre-closing phase' };
      if (isStop) return { allowed: true, warning: 'Stop order is held pending release until continuous trading' };
      return {
        allowed: true,
        warning:
          type === 'MARKET'
            ? 'At-the-opening order: executes only at the opening auction price; any remainder is cancelled'
            : 'Pre-opening: queued for the opening auction — no executions until the uncross',
      };
    case 'CONTINUOUS_TRADING':
      if (type === 'TAL') return { allowed: false, reason: 'TAL orders are accepted from the pre-closing phase' };
      if (type === 'MARKET') return { allowed: true, warning: 'Unfilled remainder of a market order becomes a limit order at the last trade price' };
      return { allowed: true };
    case 'PRE_CLOSING_AND_CLOSING_AUCTION':
      if (type === 'LIMIT') return { allowed: true, warning: 'Queued for the closing auction; carried into TAL only if marketable at the closing price' };
      if (type === 'TAL') return { allowed: true, warning: 'TAL order is held and released in the TAL phase at the official closing price' };
      return { allowed: false, reason: 'Pre-closing accepts only limit (LMT) and TAL orders' };
    case 'TAL':
      if (type === 'TAL') return { allowed: true, warning: 'Executes strictly at the official closing price' };
      return { allowed: false, reason: 'Trading at Last accepts only TAL orders (executed at the closing price)' };
    default:
      return { allowed: false, reason: `Unknown phase ${phase as string}` };
  }
}
