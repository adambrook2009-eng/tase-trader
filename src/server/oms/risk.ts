/**
 * Pre-trade risk checks. Pure function of the request and a context snapshot.
 */
import type {
  HaltStatus,
  Instrument,
  OrderRequest,
  Quote,
  RiskCheckResult,
  SessionState,
  TradingPhase,
} from '../../shared/types';
import { isTickAligned, round2 } from '../../shared/math';
import type { FeeModel } from '../portfolio-tax/fees';
import { crossesLimit, isAggressive, isStopType, phaseOrderPolicy } from './matching';

export interface RiskLimits {
  maxOrderQty: number;
  maxOrderNotional: number;
  /** Extra cash reserved above the reference price for market-type buys (%) */
  marketCollarPct: number;
  /** Warn when a limit price is further than this from the market (%) */
  fatFingerPct: number;
}

export const DEFAULT_RISK_LIMITS: RiskLimits = {
  maxOrderQty: 100_000,
  maxOrderNotional: 200_000,
  marketCollarPct: 5,
  fatFingerPct: 10,
};

export interface RiskContext {
  instrument: Instrument | undefined;
  quote: Quote | undefined;
  session: SessionState;
  halt: HaltStatus | null;
  buyingPower: number;
  /** Position quantity not already committed to open sell orders */
  availableQty: number;
  fees: FeeModel;
}

export interface RiskEvaluation extends RiskCheckResult {
  referencePrice: number | null;
  /** Price used to reserve buying power (limit, or reference + collar) */
  reservePrice: number | null;
  estNotional: number;
  estFees: number;
  estTotal: number;
}

const AUCTION: TradingPhase[] = ['PRE_OPENING', 'OPENING_AUCTION', 'PRE_CLOSING_AND_CLOSING_AUCTION'];

/** Expected execution price used for estimates. */
export function referencePrice(req: OrderRequest, quote: Quote | undefined, phase: TradingPhase): number | null {
  if (req.type === 'LIMIT' || req.type === 'STOP_LIMIT') return req.limitPrice ?? null;
  if (!quote) return null;
  if (phase === 'TAL' || req.type === 'TAL') return quote.closingPrice ?? quote.last;
  if (req.type === 'STOP') return req.stopPrice ?? quote.last;
  if (AUCTION.includes(phase)) return quote.indicativePrice ?? quote.last;
  const side = req.side === 'BUY' ? quote.ask : quote.bid;
  return side > 0 ? side : quote.last;
}

const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;

export function checkOrder(req: OrderRequest, ctx: RiskContext, limits: RiskLimits): RiskEvaluation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { instrument: inst, quote, session } = ctx;
  const phase = session.phase;

  const result = (ref: number | null, reserve: number | null): RiskEvaluation => {
    const qty = positive(req.quantity) ? req.quantity : 0;
    const estNotional = ref ? round2(ref * qty) : 0;
    const estFees = ctx.fees.estimate(estNotional);
    return {
      ok: errors.length === 0,
      errors,
      warnings,
      referencePrice: ref,
      reservePrice: reserve,
      estNotional,
      estFees,
      estTotal: req.side === 'BUY' ? round2(estNotional + estFees) : round2(estNotional - estFees),
    };
  };

  if (!inst) {
    errors.push(`Unknown instrument "${req.symbol}"`);
    return result(null, null);
  }

  // ── Static validation ──
  if (!positive(req.quantity) || !Number.isInteger(req.quantity)) errors.push('Quantity must be a positive whole number');
  else if (req.quantity % inst.lotSize !== 0) errors.push(`Quantity must be a multiple of the lot size (${inst.lotSize})`);

  const needsLimit = req.type === 'LIMIT' || req.type === 'STOP_LIMIT';
  const needsStop = isStopType(req.type);
  if (needsLimit) {
    if (!positive(req.limitPrice)) errors.push('Limit price is required');
    else if (!isTickAligned(req.limitPrice, inst.tickSize)) errors.push(`Limit price must be a multiple of the tick size (${inst.tickSize})`);
  }
  if (needsStop) {
    if (!positive(req.stopPrice)) errors.push('Stop price is required');
    else if (!isTickAligned(req.stopPrice, inst.tickSize)) errors.push(`Stop price must be a multiple of the tick size (${inst.tickSize})`);
  }

  // ── Session phase compatibility ──
  const policy = phaseOrderPolicy(req.type, phase);
  if (!policy.allowed) errors.push(policy.reason ?? `${req.type} orders are not accepted in ${phase}`);
  else if (policy.warning) warnings.push(policy.warning);

  if (phase === 'TAL' && req.type === 'LIMIT' && quote?.closingPrice && positive(req.limitPrice)) {
    if (!crossesLimit(req.side, req.limitPrice, quote.closingPrice)) {
      errors.push(
        `TAL: ${req.side === 'BUY' ? 'buy' : 'sell'} limit ${req.limitPrice} cannot execute at the closing price ${quote.closingPrice}`,
      );
    }
  }

  // ── Circuit breaker guard ──
  if (ctx.halt) {
    if (isAggressive(req.type)) errors.push(`${req.symbol} is HALTED (${ctx.halt.reason}) — market orders are blocked`);
    else warnings.push(`${req.symbol} is HALTED — order will be held until trading resumes`);
  }

  // ── Pricing ──
  const ref = referencePrice(req, quote, phase);
  let reserve: number | null = ref;
  if (ref !== null && (req.type === 'MARKET' || req.type === 'STOP')) reserve = ref * (1 + limits.marketCollarPct / 100);

  if (needsStop && quote && positive(req.stopPrice)) {
    const wrongSide = req.side === 'BUY' ? req.stopPrice <= quote.last : req.stopPrice >= quote.last;
    if (wrongSide) warnings.push(`Stop ${req.stopPrice} is already through the last price ${quote.last} — it will trigger immediately`);
  }
  if (needsLimit && quote && positive(req.limitPrice) && quote.last > 0) {
    const devPct = Math.abs(req.limitPrice / quote.last - 1) * 100;
    if (devPct > limits.fatFingerPct) warnings.push(`Limit price is ${devPct.toFixed(1)}% away from last (${quote.last}) — check for a fat-finger`);
  }

  // ── Size limits ──
  if (positive(req.quantity) && req.quantity > limits.maxOrderQty) {
    errors.push(`Quantity ${req.quantity.toLocaleString()} exceeds max order size ${limits.maxOrderQty.toLocaleString()}`);
  }
  if (ref !== null && positive(req.quantity)) {
    const notional = ref * req.quantity;
    if (notional > limits.maxOrderNotional) {
      errors.push(`Notional ₪${round2(notional).toLocaleString()} exceeds max order value ₪${limits.maxOrderNotional.toLocaleString()}`);
    }
  } else if (ref === null) {
    errors.push('No reference price available for this instrument');
  }

  // ── Cash / position ──
  if (positive(req.quantity)) {
    if (req.side === 'BUY' && reserve !== null) {
      const needed = reserve * req.quantity + ctx.fees.estimate(reserve * req.quantity);
      if (needed > ctx.buyingPower + 1e-6) {
        errors.push(`Insufficient buying power: need ₪${round2(needed).toLocaleString()}, available ₪${round2(ctx.buyingPower).toLocaleString()}`);
      }
    }
    if (req.side === 'SELL' && req.quantity > ctx.availableQty) {
      errors.push(`Insufficient position: selling ${req.quantity} but only ${ctx.availableQty} available (short selling disabled)`);
    }
  }

  return result(ref, reserve);
}
