/**
 * Exchange Member commission model: rate (bps) of notional with a per-order minimum.
 * Fees are charged incrementally per fill so the order total equals max(min, notional × rate).
 */
import { round2 } from '../../shared/math';

export interface FeeModel {
  readonly rateBps: number;
  readonly minFee: number;
  estimate(notional: number): number;
  /** Fee to charge for a new fill, given what this order has already filled/paid. */
  incremental(prevNotional: number, prevFees: number, addNotional: number): number;
}

export class CommissionFeeModel implements FeeModel {
  constructor(
    readonly rateBps = 10,
    readonly minFee = 5,
  ) {}

  estimate(notional: number): number {
    if (notional <= 0) return 0;
    return round2(Math.max(this.minFee, (notional * this.rateBps) / 10_000));
  }

  incremental(prevNotional: number, prevFees: number, addNotional: number): number {
    const total = this.estimate(prevNotional + addNotional);
    return round2(Math.max(0, total - prevFees));
  }
}
