/**
 * Instrument universe for the simulator.
 *
 * Starting prices = TASE closing prices around 4 Dec 2026 (stockanalysis.com TASE list, quoted in
 * agorot; stored here in ILS). TA-35 weights = TASE composition as of 1 Dec 2026 (via whichindex.com).
 * Index starting levels: TA-35 4,175.35 (close 4 Dec 2026), TA-125 4,088 and TA-90 ~3,874 (3–4 Dec 2026).
 * USD/ILS: Bank of Israel representative rate 3.2910 (4 Dec 2026).
 * From the start level onward ALL prices are simulated — they are not live market data.
 *
 * The seven TA-35 members not modelled as tradable instruments (CYBR/Palo Alto, NVPT, MGOR, MLSR,
 * NWMD, DORL, SPEN — 10.63% of the index) are represented by a hidden residual basket. TA-90 is a
 * hidden basket; TA-125 = 80% TA-35 + 20% TA-90 by market value (approximation).
 */
import type { IndexId, Instrument, TradingGroup, VolatilityClass } from '../../shared/types';
import { tickSizeFor } from '../../shared/tase-rules';

export { tickSizeFor };

export interface InstrumentSpec extends Instrument {
  basePrice: number;
  /** Daily volatility (fraction) */
  dailyVol: number;
  /** Correlation with the common market factor (0..1) */
  beta: number;
  /** Average daily turnover, ILS */
  advIls: number;
  /** Quoted spread, basis points */
  spreadBps: number;
  /** Weight in the TA-35 (%), 0 if not a member */
  indexWeight: number;
  /** Dual-listed: US price in USD at simulator start */
  usBasePriceUsd?: number;
  /** ETF that tracks an index: price = index × ratio */
  tracks?: IndexId;
}

export const INDEX_BASES: Record<IndexId, number> = {
  'TA-35': 4175.35,
  'TA-125': 4088.0,
  'TA-90': 3874.08,
};

/** Share of TA-125 market value in TA-35 vs TA-90 (approximation used to derive TA-125). */
export const TA125_MIX = { ta35: 0.8, ta90: 0.2 };

export const BASE_FX_USD_ILS = 3.291;

type Input = {
  symbol: string;
  name: string;
  nameHe: string;
  sector: string;
  price: number; // ILS
  weight: number; // TA-35 weight %
  mcapB: number; // market cap, ILS bn
  vol: number;
  beta?: number;
  spreadBps?: number;
  dual?: { venue: 'NASDAQ' | 'NYSE'; usSymbol: string };
};

const ta35 = (s: Input): InstrumentSpec => ({
  symbol: s.symbol,
  name: s.name,
  nameHe: s.nameHe,
  sector: s.sector,
  assetClass: 'EQUITY',
  indices: ['TA-35', 'TA-125'],
  tradingGroup: 'A',
  volatilityClass: 'TA35',
  tickSize: tickSizeFor(s.price),
  lotSize: 1,
  currency: 'ILS',
  basePrice: s.price,
  dailyVol: s.vol,
  beta: s.beta ?? 0.6,
  advIls: s.mcapB * 1e9 * 0.0015,
  spreadBps: s.spreadBps ?? 5,
  indexWeight: s.weight,
  ...(s.dual ? { dualListed: s.dual, usBasePriceUsd: Math.round((s.price / BASE_FX_USD_ILS) * 100) / 100 } : {}),
});

const other = (
  s: Omit<InstrumentSpec, 'tickSize' | 'lotSize' | 'currency' | 'indexWeight' | 'indices'> & { indices?: IndexId[] },
): InstrumentSpec => ({
  ...s,
  indices: s.indices ?? [],
  indexWeight: 0,
  tickSize: tickSizeFor(s.basePrice, s.assetClass),
  lotSize: 1,
  currency: 'ILS',
});

export const DEFAULT_INSTRUMENTS: InstrumentSpec[] = [
  // ── TA-35 constituents (weights as of 1 Dec 2026) ──
  ta35({ symbol: 'ESLT', name: 'Elbit Systems', nameHe: 'אלביט מערכות', sector: 'Defense', price: 2420.2, weight: 7.65, mcapB: 113.43, vol: 0.02, dual: { venue: 'NASDAQ', usSymbol: 'ESLT' } }),
  ta35({ symbol: 'TEVA', name: 'Teva Pharmaceutical', nameHe: 'טבע', sector: 'Pharma', price: 130.7, weight: 7.64, mcapB: 154.84, vol: 0.024, beta: 0.5, dual: { venue: 'NYSE', usSymbol: 'TEVA' } }),
  ta35({ symbol: 'LUMI', name: 'Bank Leumi', nameHe: 'לאומי', sector: 'Banks', price: 73.57, weight: 7.4, mcapB: 108.0, vol: 0.017, beta: 0.8, spreadBps: 3 }),
  ta35({ symbol: 'POLI', name: 'Bank Hapoalim', nameHe: 'פועלים', sector: 'Banks', price: 74.0, weight: 7.04, mcapB: 96.55, vol: 0.017, beta: 0.8, spreadBps: 3 }),
  ta35({ symbol: 'TSEM', name: 'Tower Semiconductor', nameHe: 'טאואר', sector: 'Semiconductors', price: 454.5, weight: 5.29, mcapB: 49.65, vol: 0.03, beta: 0.5, dual: { venue: 'NASDAQ', usSymbol: 'TSEM' } }),
  ta35({ symbol: 'PHOE', name: 'Phoenix Financial', nameHe: 'הפניקס', sector: 'Insurance', price: 182.8, weight: 5.26, mcapB: 46.16, vol: 0.021, beta: 0.75 }),
  ta35({ symbol: 'DSCT', name: 'Israel Discount Bank', nameHe: 'דיסקונט', sector: 'Banks', price: 30.75, weight: 4.85, mcapB: 37.63, vol: 0.018, beta: 0.8 }),
  ta35({ symbol: 'NVMI', name: 'Nova Ltd', nameHe: 'נובה', sector: 'Semiconductors', price: 1089.1, weight: 4.35, mcapB: 34.08, vol: 0.03, beta: 0.5, dual: { venue: 'NASDAQ', usSymbol: 'NVMI' } }),
  ta35({ symbol: 'MZTF', name: 'Mizrahi Tefahot Bank', nameHe: 'מזרחי טפחות', sector: 'Banks', price: 211.0, weight: 4.24, mcapB: 54.99, vol: 0.016, beta: 0.8 }),
  ta35({ symbol: 'ENLT', name: 'Enlight Renewable Energy', nameHe: 'אנלייט אנרגיה', sector: 'Energy', price: 257.7, weight: 4.04, mcapB: 36.07, vol: 0.025, dual: { venue: 'NASDAQ', usSymbol: 'ENLT' } }),
  ta35({ symbol: 'HARL', name: 'Harel Insurance', nameHe: 'הראל', sector: 'Insurance', price: 199.3, weight: 2.88, mcapB: 40.95, vol: 0.021, beta: 0.75 }),
  ta35({ symbol: 'BEZQ', name: 'Bezeq', nameHe: 'בזק', sector: 'Telecom', price: 7.229, weight: 2.58, mcapB: 19.86, vol: 0.014, beta: 0.45, spreadBps: 6 }),
  ta35({ symbol: 'CLIS', name: 'Clal Insurance', nameHe: 'כלל ביטוח', sector: 'Insurance', price: 289.2, weight: 2.43, mcapB: 23.37, vol: 0.022, beta: 0.75 }),
  ta35({ symbol: 'OPCE', name: 'OPC Energy', nameHe: 'או.פי.סי אנרגיה', sector: 'Energy', price: 113.0, weight: 2.32, mcapB: 35.06, vol: 0.022 }),
  ta35({ symbol: 'NICE', name: 'NICE Ltd', nameHe: 'נייס', sector: 'Software', price: 281.9, weight: 2.3, mcapB: 16.52, vol: 0.025, beta: 0.5, dual: { venue: 'NASDAQ', usSymbol: 'NICE' } }),
  ta35({ symbol: 'ORA', name: 'Ormat Technologies', nameHe: 'אורמת', sector: 'Energy', price: 303.5, weight: 2.15, mcapB: 18.66, vol: 0.022, beta: 0.5, dual: { venue: 'NYSE', usSymbol: 'ORA' } }),
  ta35({ symbol: 'AZRG', name: 'Azrieli Group', nameHe: 'עזריאלי', sector: 'Real Estate', price: 347.5, weight: 1.88, mcapB: 42.14, vol: 0.016 }),
  ta35({ symbol: 'NXSN', name: 'NextVision', nameHe: 'נקסט ויז\'ן', sector: 'Defense Tech', price: 189.4, weight: 1.87, mcapB: 17.54, vol: 0.035, beta: 0.4 }),
  ta35({ symbol: 'BIG', name: 'BIG Shopping Centers', nameHe: 'ביג', sector: 'Real Estate', price: 729.8, weight: 1.65, mcapB: 18.9, vol: 0.018 }),
  ta35({ symbol: 'TASE', name: 'Tel Aviv Stock Exchange', nameHe: 'הבורסה לני"ע', sector: 'Financial Services', price: 143.5, weight: 1.62, mcapB: 13.3, vol: 0.022 }),
  ta35({ symbol: 'MGDL', name: 'Migdal Insurance', nameHe: 'מגדל ביטוח', sector: 'Insurance', price: 21.28, weight: 1.46, mcapB: 22.51, vol: 0.022, beta: 0.75 }),
  ta35({ symbol: 'FIBI', name: 'First International Bank', nameHe: 'הבינלאומי', sector: 'Banks', price: 208.5, weight: 1.44, mcapB: 20.91, vol: 0.016, beta: 0.8 }),
  ta35({ symbol: 'MMHD', name: 'Menora Mivtachim', nameHe: 'מנורה מבטחים', sector: 'Insurance', price: 538.0, weight: 1.44, mcapB: 33.62, vol: 0.022, beta: 0.75 }),
  ta35({ symbol: 'ICL', name: 'ICL Group', nameHe: 'כיל', sector: 'Chemicals', price: 14.97, weight: 1.38, mcapB: 19.18, vol: 0.02, beta: 0.5, dual: { venue: 'NYSE', usSymbol: 'ICL' } }),
  ta35({ symbol: 'CAMT', name: 'Camtek', nameHe: 'קמטק', sector: 'Semiconductors', price: 332.1, weight: 1.31, mcapB: 15.24, vol: 0.032, beta: 0.5, dual: { venue: 'NASDAQ', usSymbol: 'CAMT' } }),
  ta35({ symbol: 'ELAL', name: 'El Al Israel Airlines', nameHe: 'אל על', sector: 'Aviation', price: 20.57, weight: 0.99, mcapB: 12.17, vol: 0.03 }),
  ta35({ symbol: 'STRS', name: 'Strauss Group', nameHe: 'שטראוס', sector: 'Food', price: 113.7, weight: 0.97, mcapB: 13.33, vol: 0.014, beta: 0.4 }),
  ta35({ symbol: 'DLEKG', name: 'Delek Group', nameHe: 'קבוצת דלק', sector: 'Energy', price: 80.79, weight: 0.95, mcapB: 14.77, vol: 0.025 }),

  // ── Share-market ETFs (קרנות סל, opening group A) — generic trackers of the simulated indices ──
  other({ symbol: 'ETF-TA35', name: 'TA-35 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 35', assetClass: 'ETF', tradingGroup: 'A', volatilityClass: 'ETF', basePrice: 41.75, dailyVol: 0.001, beta: 0, advIls: 60e6, spreadBps: 3, tracks: 'TA-35' }),
  other({ symbol: 'ETF-TA125', name: 'TA-125 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 125', assetClass: 'ETF', tradingGroup: 'A', volatilityClass: 'ETF', basePrice: 40.88, dailyVol: 0.001, beta: 0, advIls: 70e6, spreadBps: 3, tracks: 'TA-125' }),
  other({ symbol: 'ETF-TA90', name: 'TA-90 Index Tracker ETF (sim)', nameHe: 'קרן סל ת"א 90', assetClass: 'ETF', tradingGroup: 'A', volatilityClass: 'ETF', basePrice: 38.74, dailyVol: 0.001, beta: 0, advIls: 20e6, spreadBps: 5, tracks: 'TA-90' }),
  other({ symbol: 'ETF-SPX', name: 'S&P 500 ETF, ILS (sim)', nameHe: 'קרן סל S&P 500', assetClass: 'ETF', tradingGroup: 'A', volatilityClass: 'ETF', basePrice: 241.3, dailyVol: 0.011, beta: 0.2, advIls: 70e6, spreadBps: 4 }),

  // ── Government bonds (opening group BOND, 09:55–09:56) — price per ₪100 nominal, simulated ──
  other({ symbol: 'SHHR-1132', name: 'Gov. fixed-rate Shahar 1132 (sim)', nameHe: 'שחר 1132', assetClass: 'BOND', tradingGroup: 'BOND', volatilityClass: 'GOV_BOND', basePrice: 98.62, dailyVol: 0.0025, beta: 0.1, advIls: 40e6, spreadBps: 3 }),
  other({ symbol: 'GALL-0536', name: 'Gov. CPI-linked Galil 0536 (sim)', nameHe: 'גליל 0536', assetClass: 'BOND', tradingGroup: 'BOND', volatilityClass: 'GOV_BOND', basePrice: 112.85, dailyVol: 0.002, beta: 0.1, advIls: 30e6, spreadBps: 3 }),
];

/** Groups helper for tests / UI */
export function instrumentsInGroup(specs: InstrumentSpec[], group: TradingGroup): InstrumentSpec[] {
  return specs.filter((s) => s.tradingGroup === group);
}

export function isEquityMarket(cls: VolatilityClass): boolean {
  return cls !== 'GOV_BOND' && cls !== 'CORP_BOND';
}
