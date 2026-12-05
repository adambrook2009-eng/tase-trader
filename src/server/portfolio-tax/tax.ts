/**
 * Israeli capital-gains tax ESTIMATE (מס רווח הון).
 *
 * Model (simplified, for analytics only — NOT tax advice):
 *  - Individual, non-substantial shareholder: 25% on the REAL gain (configurable, e.g. 30% for ≥10% holders).
 *  - Real gain = nominal gain − inflationary amount (סכום אינפלציוני), where the inflationary amount is
 *    cost × (CPI_sell / CPI_buy − 1). The inflationary amount is exempt and cannot create a loss.
 *  - Nominal losses are recognised in full and offset gains within the same tax (calendar) year.
 *  - Not modelled: surtax (מס יסף), dividends, foreign-tax credits, CPI-linked bond specifics,
 *    carry-forward rules across years, broker withholding (Form 867) reconciliation.
 */
import type { RealizedTrade, TaxSummary } from '../../shared/types';
import { round2 } from '../../shared/math';
import { getZonedParts, TASE_TIMEZONE } from '../market-schedule/time';

export const TAX_DISCLAIMER =
  'Estimate only — not tax advice. Assumes an individual (non-substantial shareholder) taxed on the real gain, ' +
  'FIFO lots, same-year loss offset, no surtax, dividends or foreign tax credits. Verify against your Exchange Member\'s ' +
  'Form 867 or consult a licensed tax advisor.';

export interface CpiProvider {
  /** Consumer Price Index value applicable at an instant. */
  cpiAt(epochMs: number): number;
}

/** No inflation adjustment (CPI constant). Default when no CPI series is configured. */
export class FlatCpiProvider implements CpiProvider {
  cpiAt(): number {
    return 100;
  }
}

/** Monthly CPI series (e.g. from the Central Bureau of Statistics). Uses the latest month ≤ date. */
export class StaticCpiProvider implements CpiProvider {
  private readonly series: { month: string; value: number }[];

  constructor(
    series: { month: string; value: number }[],
    private readonly tz: string = TASE_TIMEZONE,
  ) {
    if (series.length === 0) throw new Error('CPI series is empty');
    this.series = [...series].sort((a, b) => a.month.localeCompare(b.month));
  }

  cpiAt(epochMs: number): number {
    const p = getZonedParts(epochMs, this.tz);
    const key = `${p.year}-${String(p.month).padStart(2, '0')}`;
    let value = this.series[0]!.value;
    for (const s of this.series) {
      if (s.month <= key) value = s.value;
      else break;
    }
    return value;
  }
}

export function computeRealGain(cost: number, proceeds: number, cpiBuy: number, cpiSell: number) {
  const nominalGain = round2(proceeds - cost);
  if (nominalGain <= 0) return { nominalGain, inflationaryAmount: 0, realGain: nominalGain };
  const inflation = cpiSell > cpiBuy ? cost * (cpiSell / cpiBuy - 1) : 0;
  const inflationaryAmount = round2(Math.min(inflation, nominalGain));
  return { nominalGain, inflationaryAmount, realGain: round2(nominalGain - inflationaryAmount) };
}

export class CapitalGainsTaxCalculator {
  constructor(
    readonly rate = 0.25,
    private readonly tz: string = TASE_TIMEZONE,
  ) {}

  taxYearOf(epochMs: number): number {
    return getZonedParts(epochMs, this.tz).year;
  }

  summarize(trades: readonly RealizedTrade[], taxYear: number): TaxSummary {
    let nominal = 0;
    let inflation = 0;
    let real = 0;
    for (const t of trades) {
      if (this.taxYearOf(t.sellTs) !== taxYear) continue;
      nominal += t.nominalGain;
      inflation += t.inflationaryAmount;
      real += t.realGain;
    }
    const netTaxableGain = round2(Math.max(0, real));
    return {
      taxYear,
      rate: this.rate,
      realizedNominalGain: round2(nominal),
      inflationaryAmount: round2(inflation),
      realizedRealGain: round2(real),
      netTaxableGain,
      estimatedTax: round2(netTaxableGain * this.rate),
      lossCarryForward: round2(Math.max(0, -real)),
      disclaimer: TAX_DISCLAIMER,
    };
  }

  /** Additional tax caused by `extra` trades on top of `existing` (same tax year). */
  marginalTax(existing: readonly RealizedTrade[], extra: readonly RealizedTrade[], taxYear: number): number {
    const before = this.summarize(existing, taxYear).estimatedTax;
    const after = this.summarize([...existing, ...extra], taxYear).estimatedTax;
    return round2(after - before);
  }
}
