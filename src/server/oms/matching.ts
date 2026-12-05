/**
 * Pure TASE order-handling rules: which order types each phase accepts, and how orders execute
 * against a book, in an auction uncross, or in TAL. No I/O and no state, so they are easy to test.
 */
import type { BookLevel, OrderType, Side, TradingPhase } from '../../shared/types';

export interface PhasePolicy {
  allowed: boolean;
  reason?: string;
  warning?: string;
}

export function phaseOrderPolicy(type: OrderType, phase: TradingPhase): PhasePolicy {
  const isStop = type === 'STOP' || type === 'STOP_LIMIT';
  switch (phase) {
    case 'CLOSED':
      return { allowed: false, reason: 'Market is closed — order entry opens at 09:25 IST (pre-opening)' };
    case 'PRE_OPENING':
    case 'OPENING_AUCTION':
      if (type === 'TAL') return { allowed: false, reason: 'TAL orders are accepted only during the TAL phase' };
      if (isStop) return { allowed: true, warning: 'Stop orders arm when continuous trading begins (10:15)' };
      return {
        allowed: true,
        warning:
          type === 'MARKET'
            ? 'Pre-opening: market order will execute at the single opening auction price'
            : 'Pre-opening: order is queued for the opening auction — no executions until the uncross',
      };
    case 'CONTINUOUS_TRADING':
      if (type === 'TAL') return { allowed: false, reason: 'TAL orders are accepted only during the TAL phase' };
      return { allowed: true };
    case 'PRE_CLOSING_AND_CLOSING_AUCTION':
      if (type === 'TAL') return { allowed: false, reason: 'TAL orders are accepted only during the TAL phase' };
      if (isStop) return { allowed: false, reason: 'Stop orders are not accepted during the closing auction' };
      return { allowed: true, warning: 'Closing auction: order is queued and executes at the official closing price' };
    case 'TAL':
      if (isStop) return { allowed: false, reason: 'Stop orders are not accepted during Trading at Last' };
      if (type === 'LIMIT') return { allowed: true, warning: 'TAL: limit order executes only at the closing price, if marketable' };
      return { allowed: true, warning: 'TAL: executes strictly at the official closing price' };
    default:
      return { allowed: false, reason: `Unknown phase ${phase as string}` };
  }
}

/** Order types that take liquidity at any price — blocked while an instrument is halted. */
export function isAggressive(type: OrderType): boolean {
  return type === 'MARKET' || type === 'STOP' || type === 'TAL';
}

export function isStopType(type: OrderType): boolean {
  return type === 'STOP' || type === 'STOP_LIMIT';
}

/** Limit that governs execution (null = no price protection). */
export function executionLimit(o: { type: OrderType; limitPrice?: number }): number | null {
  return o.type === 'LIMIT' || o.type === 'STOP_LIMIT' ? (o.limitPrice ?? null) : null;
}

export function crossesLimit(side: Side, limit: number | null, price: number): boolean {
  if (limit === null) return true;
  return side === 'BUY' ? price <= limit + 1e-9 : price >= limit - 1e-9;
}

export function stopTriggered(side: Side, stopPrice: number, last: number): boolean {
  return side === 'BUY' ? last >= stopPrice - 1e-9 : last <= stopPrice + 1e-9;
}

export interface ExecutionSlice {
  qty: number;
  price: number;
}

/**
 * Walk the opposite side of the book (best first), up to `qty` and within `limit`.
 * Consumed quantity is decremented in `levels` in place so several orders in the same tick
 * cannot consume the same liquidity twice.
 */
export function sweepBook(side: Side, qty: number, limit: number | null, levels: BookLevel[]): ExecutionSlice[] {
  const out: ExecutionSlice[] = [];
  let remaining = qty;
  for (const level of levels) {
    if (remaining <= 0) break;
    if (level.qty <= 0) continue;
    if (!crossesLimit(side, limit, level.price)) break;
    const take = Math.min(remaining, level.qty);
    out.push({ qty: take, price: level.price });
    level.qty -= take;
    remaining -= take;
  }
  return out;
}

/** Can the order participate in an auction uncross at `price`? */
export function auctionExecutable(o: { side: Side; type: OrderType; limitPrice?: number }, price: number): boolean {
  if (o.type === 'TAL') return false;
  return crossesLimit(o.side, executionLimit(o), price);
}

/** Can the order execute during TAL at the official closing price? */
export function talExecutable(o: { side: Side; type: OrderType; limitPrice?: number }, closingPrice: number): boolean {
  if (isStopType(o.type)) return false;
  return crossesLimit(o.side, executionLimit(o), closingPrice);
}

export function averagePrice(slices: ExecutionSlice[]): number {
  const qty = slices.reduce((a, s) => a + s.qty, 0);
  return qty === 0 ? 0 : slices.reduce((a, s) => a + s.qty * s.price, 0) / qty;
}
