/**
 * Simulated TASE instrument universe.
 * Prices, weights and index membership are ILLUSTRATIVE and synthetic — they are not market data.
 * Prices are in ILS (TASE quotes equities in agorot; the UI shows ₪ for readability).
 */
import type { IndexId, Instrument } from '../../shared/types';

export interface InstrumentSpec extends Instrument {
  basePrice: number;
  /** Daily volatility (fraction, e.g. 0.018 = 1.8%) */
  dailyVol: number;
  /** Correlation to the common market factor (0..1) */
  beta: number;
  /** Average daily turnover in ILS — drives simulated volume and book depth */
  advIls: number;
  /** Quoted spread in basis points */
  spreadBps: number;
  /** Relative weight inside the indices it belongs to */
  indexWeight: number;
  /** Dual-listed: US price in USD at simulator start */
  usBasePriceUsd?: number;
  /** ETF that tracks an index: price = index * ratio */
  tracks?: IndexId;
}

export const INDEX_BASES: Record<IndexId, number> = {
  'TA-35': 3400,
  'TA-125': 3420,
  'TA-90': 3510,
};

export const BASE_FX_USD_ILS = 3.62;

/** TASE-style price-dependent tick size (simplified band table, ILS). */
export function tickSizeFor(price: number): number {
  if (price < 2) return 0.001;
  if (price < 20) return 0.01;
  if (price < 200) return 0.01;
  if (price < 2000) return 0.1;
  return 1;
}

type SpecInput = Omit<InstrumentSpec, 'tickSize' | 'lotSize' | 'currency'> & { lotSize?: number };

const eq = (s: SpecInput): InstrumentSpec => ({
  ...s,
  tickSize: tickSizeFor(s.basePrice),
  lotSize: s.lotSize ?? 1,
  currency: 'ILS',
});

const TA35: IndexId[] = ['TA-35', 'TA-125'];
const TA90: IndexId[] = ['TA-90', 'TA-125'];

export const DEFAULT_INSTRUMENTS: InstrumentSpec[] = [
  // ── TA-35 constituents (illustrative) ──
  eq({ symbol: 'TEVA', name: 'Teva Pharmaceutical', nameHe: 'טבע', assetClass: 'EQUITY', sector: 'Pharma', indices: TA35, basePrice: 68.4, dailyVol: 0.024, beta: 0.5, advIls: 180e6, spreadBps: 4, indexWeight: 9, dualListed: { venue: 'NYSE', usSymbol: 'TEVA' }, usBasePriceUsd: 18.9 }),
  eq({ symbol: 'NICE', name: 'NICE Ltd', nameHe: 'נייס', assetClass: 'EQUITY', sector: 'Software', indices: TA35, basePrice: 562.0, dailyVol: 0.021, beta: 0.5, advIls: 90e6, spreadBps: 5, indexWeight: 7, dualListed: { venue: 'NASDAQ', usSymbol: 'NICE' }, usBasePriceUsd: 155.2 }),
  eq({ symbol: 'ESLT', name: 'Elbit Systems', nameHe: 'אלביט מערכות', assetClass: 'EQUITY', sector: 'Defense', indices: TA35, basePrice: 1648.0, dailyVol: 0.019, beta: 0.45, advIls: 110e6, spreadBps: 6, indexWeight: 8, dualListed: { venue: 'NASDAQ', usSymbol: 'ESLT' }, usBasePriceUsd: 455.0 }),
  eq({ symbol: 'TSEM', name: 'Tower Semiconductor', nameHe: 'טאואר', assetClass: 'EQUITY', sector: 'Semiconductors', indices: TA35, basePrice: 214.5, dailyVol: 0.028, beta: 0.55, advIls: 95e6, spreadBps: 6, indexWeight: 5, dualListed: { venue: 'NASDAQ', usSymbol: 'TSEM' }, usBasePriceUsd: 59.3 }),
  eq({ symbol: 'NVMI', name: 'Nova Ltd', nameHe: 'נובה', assetClass: 'EQUITY', sector: 'Semiconductors', indices: TA35, basePrice: 915.0, dailyVol: 0.03, beta: 0.55, advIls: 70e6, spreadBps: 7, indexWeight: 4, dualListed: { venue: 'NASDAQ', usSymbol: 'NVMI' }, usBasePriceUsd: 252.7 }),
  eq({ symbol: 'ICL', name: 'ICL Group', nameHe: 'כיל', assetClass: 'EQUITY', sector: 'Chemicals', indices: TA35, basePrice: 19.85, dailyVol: 0.02, beta: 0.5, advIls: 60e6, spreadBps: 6, indexWeight: 4, dualListed: { venue: 'NYSE', usSymbol: 'ICL' }, usBasePriceUsd: 5.48 }),
  eq({ symbol: 'LUMI', name: 'Bank Leumi', nameHe: 'לאומי', assetClass: 'EQUITY', sector: 'Banks', indices: TA35, basePrice: 55.6, dailyVol: 0.017, beta: 0.75, advIls: 160e6, spreadBps: 3, indexWeight: 11 }),
  eq({ symbol: 'POLI', name: 'Bank Hapoalim', nameHe: 'פועלים', assetClass: 'EQUITY', sector: 'Banks', indices: TA35, basePrice: 61.2, dailyVol: 0.017, beta: 0.75, advIls: 150e6, spreadBps: 3, indexWeight: 10 }),
  eq({ symbol: 'DSCT', name: 'Israel Discount Bank', nameHe: 'דיסקונט', assetClass: 'EQUITY', sector: 'Banks', indices: TA35, basePrice: 30.45, dailyVol: 0.018, beta: 0.75, advIls: 80e6, spreadBps: 4, indexWeight: 6 }),
  eq({ symbol: 'MZTF', name: 'Mizrahi Tefahot', nameHe: 'מזרחי טפחות', assetClass: 'EQUITY', sector: 'Banks', indices: TA35, basePrice: 198.3, dailyVol: 0.016, beta: 0.75, advIls: 70e6, spreadBps: 4, indexWeight: 6 }),
  eq({ symbol: 'AZRG', name: 'Azrieli Group', nameHe: 'עזריאלי', assetClass: 'EQUITY', sector: 'Real Estate', indices: TA35, basePrice: 284.0, dailyVol: 0.015, beta: 0.6, advIls: 30e6, spreadBps: 6, indexWeight: 4 }),
  eq({ symbol: 'BEZQ', name: 'Bezeq', nameHe: 'בזק', assetClass: 'EQUITY', sector: 'Telecom', indices: TA35, basePrice: 6.48, dailyVol: 0.014, beta: 0.45, advIls: 35e6, spreadBps: 8, indexWeight: 3 }),
  eq({ symbol: 'ENLT', name: 'Enlight Renewable Energy', nameHe: 'אנלייט', assetClass: 'EQUITY', sector: 'Energy', indices: TA35, basePrice: 82.7, dailyVol: 0.025, beta: 0.5, advIls: 40e6, spreadBps: 7, indexWeight: 3, dualListed: { venue: 'NASDAQ', usSymbol: 'ENLT' }, usBasePriceUsd: 22.9 }),
  // ── TA-90 constituents (illustrative) ──
  eq({ symbol: 'PHOE', name: 'The Phoenix Holdings', nameHe: 'הפניקס', assetClass: 'EQUITY', sector: 'Insurance', indices: TA90, basePrice: 64.9, dailyVol: 0.02, beta: 0.7, advIls: 45e6, spreadBps: 6, indexWeight: 6 }),
  eq({ symbol: 'HARL', name: 'Harel Insurance', nameHe: 'הראל', assetClass: 'EQUITY', sector: 'Insurance', indices: TA90, basePrice: 86.1, dailyVol: 0.02, beta: 0.7, advIls: 40e6, spreadBps: 6, indexWeight: 5 }),
  eq({ symbol: 'STRS', name: 'Strauss Group', nameHe: 'שטראוס', assetClass: 'EQUITY', sector: 'Food', indices: TA90, basePrice: 79.4, dailyVol: 0.014, beta: 0.4, advIls: 15e6, spreadBps: 9, indexWeight: 4 }),
  eq({ symbol: 'FIBI', name: 'First International Bank', nameHe: 'הבינלאומי', assetClass: 'EQUITY', sector: 'Banks', indices: TA90, basePrice: 191.2, dailyVol: 0.016, beta: 0.7, advIls: 25e6, spreadBps: 7, indexWeight: 5 }),
  eq({ symbol: 'SPNS', name: 'Sapiens International', nameHe: 'סאפיינס', assetClass: 'EQUITY', sector: 'Software', indices: TA90, basePrice: 104.6, dailyVol: 0.026, beta: 0.45, advIls: 12e6, spreadBps: 10, indexWeight: 3, dualListed: { venue: 'NASDAQ', usSymbol: 'SPNS' }, usBasePriceUsd: 28.95 }),
  // ── ETFs (קרנות סל) — generic, track the simulated indices ──
  eq({ symbol: 'ETF-TA35', name: 'TA-35 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 35', assetClass: 'ETF', indices: [], basePrice: 34.0, dailyVol: 0.001, beta: 0, advIls: 50e6, spreadBps: 3, indexWeight: 0, tracks: 'TA-35' }),
  eq({ symbol: 'ETF-TA125', name: 'TA-125 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 125', assetClass: 'ETF', indices: [], basePrice: 34.2, dailyVol: 0.001, beta: 0, advIls: 60e6, spreadBps: 3, indexWeight: 0, tracks: 'TA-125' }),
  eq({ symbol: 'ETF-TA90', name: 'TA-90 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 90', assetClass: 'ETF', indices: [], basePrice: 35.1, dailyVol: 0.001, beta: 0, advIls: 20e6, spreadBps: 5, indexWeight: 0, tracks: 'TA-90' }),
  eq({ symbol: 'ETF-SPX', name: 'S&P 500 ILS-Unhedged ETF (sim)', nameHe: 'קרן סל S&P 500', assetClass: 'ETF', indices: [], basePrice: 241.3, dailyVol: 0.011, beta: 0.2, advIls: 70e6, spreadBps: 4, indexWeight: 0 }),
  // ── Government bonds ──
  eq({ symbol: 'SHHR-1132', name: 'Shahar 1132 (fixed-rate gov bond, sim)', nameHe: 'שחר 1132', assetClass: 'BOND', indices: [], basePrice: 98.62, dailyVol: 0.0025, beta: 0.1, advIls: 40e6, spreadBps: 3, indexWeight: 0 }),
  eq({ symbol: 'GALL-0536', name: 'Galil 0536 (CPI-linked gov bond, sim)', nameHe: 'גליל 0536', assetClass: 'BOND', indices: [], basePrice: 112.85, dailyVol: 0.002, beta: 0.1, advIls: 30e6, spreadBps: 3, indexWeight: 0 }),
];
