/**
 * Instrument universe for the simulator.
 *
 * Starting prices = TASE closing prices around 4 Dec 2026 (stockanalysis.com TASE list, quoted in
 * agorot; stored here in ILS). TA-35 weights = TASE composition as of 1 Dec 2026 (via whichindex.com).
 * Index starting levels: TA-35 4,175.35 (close 4 Dec 2026), TA-125 4,088 and TA-90 ~3,874 (3–4 Dec 2026).
 * USD/ILS: Bank of Israel representative rate 3.2910 (4 Dec 2026).
 * From the start level onward ALL prices are simulated — they are not live market data.
 *
 * All 35 TA-35 members are modelled. Prices of the members added later (CYBR, NVPT, MGOR, MLSR,
 * NWMD, DORL, SPEN) and of the TA-90 stocks are from the same list around 11 Dec 2026.
 * TA-90 = market-cap-weighted price relatives of the ~65 largest modelled members + a hidden basket for
 * the rest; TA-125 = 80% TA-35 + 20% TA-90 by market value (approximation).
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
  /** Market cap, ILS bn (TA-90 weighting) */
  marketCapB?: number;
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

/** [symbol, name, Hebrew name, sector, price ILS, market cap ILS bn, daily vol?] */
type Ta90Row = [string, string, string, string, number, number, number?];
const TA90_INPUT: Ta90Row[] = [
  ['FTAL', 'Fattal Holdings', 'פתאל החזקות', 'Hotels', 731.3, 12.07],
  ['MTRX', 'Matrix IT', 'מטריקס', 'IT Services', 126.4, 11.7, 0.015],
  ['ENRG', 'Energix Renewable Energies', 'אנרג\'יקס', 'Energy', 19.5, 11.67, 0.025],
  ['KEN', 'Kenon Holdings', 'קנון', 'Energy', 213.0, 11.1],
  ['SKBN', 'Shikun & Binui', 'שיכון ובינוי', 'Construction', 18.33, 10.56],
  ['MVNE', 'Mivne Real Estate', 'מבנה נדל"ן', 'Real Estate', 14.04, 10.16, 0.017],
  ['FIBIH', 'FIBI Holdings', 'פיבי אחזקות', 'Banks', 278.1, 9.86, 0.016],
  ['AMOT', 'Amot Investments', 'אמות', 'Real Estate', 19.19, 9.48, 0.016],
  ['MTAV', 'Meitav Investment House', 'מיטב בית השקעות', 'Financial Services', 109.6, 9.34, 0.024],
  ['PAZ', 'Paz Retail and Energy', 'פז', 'Energy', 862.8, 9.29],
  ['ELTR', 'Electra', 'אלקטרה', 'Construction', 117.1, 8.98],
  ['DIMRI', 'Y.H. Dimri Construction', 'י.ח. דמרי', 'Construction', 381.6, 8.77],
  ['GVYM', 'Gav-Yam Lands', 'גב-ים', 'Real Estate', 38.36, 8.46, 0.016],
  ['AFPR', 'AFI Properties', 'אפי נכסים', 'Real Estate', 186.9, 7.82],
  ['BSEN', 'Bet Shemesh Engines', 'בית שמש מנועים', 'Defense', 850.9, 7.8, 0.03],
  ['ISRO', 'Isrotel', 'ישרוטל', 'Hotels', 137.0, 7.76],
  ['SAE', 'Shufersal', 'שופרסל', 'Retail', 29.06, 7.75, 0.016],
  ['MSKE', 'Meshek Energy', 'משק אנרגיה', 'Energy', 9.983, 7.39, 0.028],
  ['VRDS', 'Veridis Environment', 'ורידיס', 'Utilities', 47.82, 7.34],
  ['TDHR', 'Tidhar Group', 'קבוצת תדהר', 'Construction', 184.5, 6.66],
  ['ARPT', 'Airport City', 'איירפורט סיטי', 'Real Estate', 63.15, 6.63, 0.017],
  ['FORTY', 'Formula Systems', 'פורמולה מערכות', 'IT Services', 431.7, 6.62],
  ['PTNR', 'Partner Communications', 'פרטנר', 'Telecom', 35.18, 6.6],
  ['ALHE', 'Alony-Hetz', 'אלוני חץ', 'Real Estate', 28.7, 6.49],
  ['ILCO', 'Israel Corporation', 'החברה לישראל', 'Holding', 84.15, 6.42],
  ['DELG', 'Delta Galil', 'דלתא גליל', 'Apparel', 243.0, 6.38],
  ['HLAN', 'Hilan', 'חילן', 'Software', 271.7, 6.24, 0.016],
  ['NYAX', 'Nayax', 'נאייקס', 'Fintech', 165.5, 6.17, 0.03],
  ['CEL', 'Cellcom Israel', 'סלקום', 'Telecom', 36.31, 6.13],
  ['ECNR', 'Econergy', 'אקונרג\'י', 'Energy', 79.79, 6.12, 0.028],
  ['RATI', 'Ratio Energies LP', 'רציו', 'Oil & Gas', 5.399, 6.07],
  ['ONE', 'One Software Technologies', 'וואן טכנולוגיות', 'IT Services', 81.5, 6.0, 0.016],
  ['ORL', 'Oil Refineries (Bazan)', 'בזן', 'Energy', 1.86, 5.82, 0.024],
  ['TRPZ', 'Turpaz Industries', 'טורפז', 'Food', 52.38, 5.71],
  ['ISRA', 'Isramco Negev 2 LP', 'ישראמקו', 'Oil & Gas', 2.174, 5.66],
  ['ASHG', 'Ashtrom Group', 'אשטרום קבוצה', 'Construction', 50.0, 5.58],
  ['NOFR', 'O.Y. Nofar Energy', 'נופר אנרגיה', 'Energy', 137.5, 5.46, 0.03],
  ['MAXO', 'Max Stock', 'מקס סטוק', 'Retail', 38.31, 5.36],
  ['GNRS', 'Generation Capital', 'ג\'נריישן קפיטל', 'Infrastructure', 2.444, 5.35, 0.015],
  ['IBI', 'IBI Investment House', 'אי.בי.אי בית השקעות', 'Financial Services', 375.0, 5.31],
  ['YHNF', 'M. Yochananof & Sons', 'יוחננוף', 'Retail', 360.0, 5.22],
  ['AURA', 'Aura Investments', 'אאורה', 'Construction', 18.01, 5.09, 0.026],
  ['ENOG', 'Energean', 'אנרג\'יאן', 'Oil & Gas', 28.16, 5.08],
  ['RMLI', 'Rami Levy Chain Stores', 'רמי לוי', 'Retail', 358.0, 4.93, 0.015],
  ['KSTN', 'Keystone Infra', 'קיסטון', 'Infrastructure', 22.75, 4.9, 0.015],
  ['AYAL', 'Ayalon Insurance', 'איילון', 'Insurance', 166.9, 4.74],
  ['FOX', 'Fox-Wizel', 'פוקס', 'Apparel', 339.8, 4.73],
  ['RIT1', 'Reit 1', 'ריט 1', 'Real Estate', 22.3, 4.52, 0.014],
  ['LAPD', 'Lapidoth Capital', 'לפידות קפיטל', 'Holding', 75.57, 4.5],
  ['IES', 'I.E.S Holdings', 'אי.אי.אס', 'Holding', 749.9, 4.36],
  ['INRM', 'Inrom Construction', 'אינרום', 'Construction', 29.17, 4.36],
  ['AMPA', 'Ampa', 'אמפא', 'Holding', 17.11, 4.31],
  ['DNYA', 'Danya Cebus', 'דניה סיבוס', 'Construction', 129.0, 4.24],
  ['IDIN', 'I.D.I. Insurance (Direct)', 'ביטוח ישיר', 'Insurance', 282.9, 4.18],
  ['EQTL', 'Equital', 'אקויטל', 'Holding', 113.4, 4.12],
  ['SBEN', 'Shikun & Binui Energy', 'שיכון ובינוי אנרגיה', 'Energy', 4.15, 4.07, 0.028],
  ['ISCN', 'Israel Canada', 'ישראל קנדה', 'Real Estate', 11.42, 3.9],
  ['RMON', 'Rimon Consulting & Management', 'רימון', 'Infrastructure', 98.62, 3.88],
  ['LAHAV', 'Lahav L.R. Real Estate', 'להב', 'Real Estate', 12.42, 3.85],
  ['SANO1', 'Sano Bruno\'s Enterprises', 'סנו', 'Consumer', 337.8, 3.8, 0.014],
  ['UNMI', 'Universal Motors Israel', 'יוניברסל מוטורס', 'Auto', 29.98, 3.78],
  ['BLSR', 'Blue Square Real Estate', 'רבוע כחול נדל"ן', 'Real Estate', 308.7, 3.77],
  ['MISH', 'Mivtach Shamir Holdings', 'מבטח שמיר', 'Holding', 386.9, 3.76],
  ['ISCD', 'Isracard', 'ישראכרט', 'Financial Services', 11.34, 3.69],
];

/** Market value (ILS bn) of TA-90 members not modelled as instruments — a hidden basket. */
export const TA90_HIDDEN_MCAP_B = 150;

const ta90 = ([symbol, name, nameHe, sector, price, mcapB, vol]: Ta90Row): InstrumentSpec => ({
  symbol,
  name,
  nameHe,
  sector,
  assetClass: 'EQUITY',
  indices: ['TA-125', 'TA-90'],
  tradingGroup: 'A',
  volatilityClass: 'TA90',
  tickSize: tickSizeFor(price),
  lotSize: 1,
  currency: 'ILS',
  basePrice: price,
  dailyVol: vol ?? 0.021,
  beta: 0.6,
  advIls: mcapB * 1e9 * 0.0012,
  spreadBps: 10,
  indexWeight: 0,
  marketCapB: mcapB,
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
  // Remaining TA-35 members (prices: stockanalysis.com TASE list, ~11 Dec 2026)
  ta35({ symbol: 'CYBR', name: 'Palo Alto Networks (ex-CyberArk listing)', nameHe: 'פאלו אלטו נטוורקס', sector: 'Cybersecurity', price: 1472.0, weight: 3.06, mcapB: 60, vol: 0.025, beta: 0.45, dual: { venue: 'NASDAQ', usSymbol: 'PANW' } }),
  ta35({ symbol: 'NVPT', name: 'Navitas Petroleum LP', nameHe: 'נאוויטס פטרוליום', sector: 'Oil & Gas', price: 118.1, weight: 1.76, mcapB: 14.56, vol: 0.026 }),
  ta35({ symbol: 'MGOR', name: 'Mega Or Holdings', nameHe: 'מגה אור', sector: 'Real Estate', price: 475.4, weight: 1.47, mcapB: 18.13, vol: 0.02 }),
  ta35({ symbol: 'MLSR', name: 'Melisron', nameHe: 'מליסרון', sector: 'Real Estate', price: 424.6, weight: 1.28, mcapB: 20.25, vol: 0.017 }),
  ta35({ symbol: 'NWMD', name: 'NewMed Energy LP', nameHe: 'ניומד אנרג\'י', sector: 'Oil & Gas', price: 17.42, weight: 1.19, mcapB: 20.45, vol: 0.022 }),
  ta35({ symbol: 'DORL', name: 'Doral Group Renewable Energy', nameHe: 'דוראל', sector: 'Energy', price: 65.35, weight: 1.02, mcapB: 14.09, vol: 0.028 }),
  ta35({ symbol: 'SPEN', name: 'Shapir Engineering & Industry', nameHe: 'שפיר הנדסה', sector: 'Construction', price: 40.71, weight: 0.85, mcapB: 14.61, vol: 0.018 }),

  // ── TA-90 (TA-125 outside the TA-35), largest by market cap — prices ~11 Dec 2026 ──
  ...TA90_INPUT.map(ta90),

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
