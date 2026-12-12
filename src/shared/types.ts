/**
 * Shared domain model + wire protocol.
 * Imported by both the Node server and the React UI so the WebSocket contract is type-checked end to end.
 */

// ─── Session / schedule ─────────────────────────────────────────────────────

export type TradingPhase =
  | 'CLOSED'
  | 'PRE_OPENING'
  | 'OPENING_AUCTION'
  | 'CONTINUOUS_TRADING'
  | 'PRE_CLOSING_AND_CLOSING_AUCTION'
  | 'TAL';

export const TRADING_PHASES: readonly TradingPhase[] = [
  'PRE_OPENING',
  'OPENING_AUCTION',
  'CONTINUOUS_TRADING',
  'PRE_CLOSING_AND_CLOSING_AUCTION',
  'TAL',
];

/**
 * FULL    Mon–Thu, TAL ends 17:30
 * HALF    Friday, TAL ends 13:50
 * INTERIM Chol HaMoed Pesach/Sukkot (not Friday), TAL ends 14:30
 */
export type DayType = 'FULL' | 'HALF' | 'INTERIM' | 'CLOSED';

/**
 * TASE opening groups. A: shares in the Tamar universe + share-market ETFs (opening 09:59–10:00),
 * B: other shares / convertibles (opening 10:15), BOND: bonds, T-bills, bond-market ETFs (09:55–09:56).
 */
export type TradingGroup = 'A' | 'B' | 'BOND';

/** Daily timetable after the random sub-minute windows have been drawn. All epoch ms. */
export interface DayTimeline {
  date: string;
  dayType: Exclude<DayType, 'CLOSED'>;
  preOpening: number;
  /** Start of each group's opening window (orders still accepted until the uncross) */
  openingWindow: Record<TradingGroup, number>;
  /** Scheduled opening uncross per group (random within the window) */
  opening: Record<TradingGroup, number>;
  preClosing: number;
  closingAuction: number;
  end: number;
}

export interface SessionState {
  /** Market-clock time (epoch ms). In replay mode this is virtual time. */
  now: number;
  /** IST calendar date, YYYY-MM-DD */
  localDate: string;
  /** IST wall-clock time, HH:mm:ss */
  localTime: string;
  /** 0 = Sunday … 6 = Saturday (IST) */
  weekday: number;
  dayType: DayType;
  /** Holiday / special-day name, when the calendar has one */
  dayLabel: string | null;
  phase: TradingPhase;
  phaseStartedAt: number | null;
  nextPhase: TradingPhase | null;
  nextPhaseAt: number | null;
  msToNextPhase: number | null;
  /** Today's timetable (null on non-trading days) */
  timeline: DayTimeline | null;
}

export type ClockMode = 'REAL' | 'REPLAY';
export type ConnectionMode = 'LIVE' | 'SIMULATED';
export type BrokerMode = 'SIMULATOR' | 'BROKER_API';

// ─── Instruments & market data ──────────────────────────────────────────────

export type AssetClass = 'EQUITY' | 'ETF' | 'BOND' | 'MUTUAL_FUND' | 'DERIVATIVE';
export type IndexId = 'TA-35' | 'TA-125' | 'TA-90';
export const INDEX_IDS: readonly IndexId[] = ['TA-35', 'TA-125', 'TA-90'];

export interface Instrument {
  symbol: string;
  name: string;
  nameHe?: string;
  assetClass: AssetClass;
  sector?: string;
  dualListed?: { venue: 'NASDAQ' | 'NYSE'; usSymbol: string };
  indices: IndexId[];
  tradingGroup: TradingGroup;
  /** Row of TASE's price-tolerance table used by the volatility safeguard */
  volatilityClass: VolatilityClass;
  tickSize: number;
  lotSize: number;
  currency: 'ILS';
}

export type VolatilityClass = 'TA35' | 'TA90' | 'TAMAR_OTHER' | 'NON_TAMAR' | 'ETF' | 'GOV_BOND' | 'CORP_BOND';

export interface BookLevel {
  price: number;
  qty: number;
}

/** HaltStatus.until value meaning "halted until the end of the trading day" */
export const END_OF_DAY_HALT = Number.MAX_SAFE_INTEGER;

export interface HaltStatus {
  /**
   * SYMBOL: volatility interruption of one security (5–6 min, then a re-opening auction)
   * MARKET: TA-35 circuit breaker on the equities market (8% → 30 min, 12% → rest of day)
   */
  scope: 'SYMBOL' | 'MARKET';
  reason: string;
  since: number;
  /** Planned end. Number.MAX_SAFE_INTEGER = halted until the end of the trading day. */
  until: number;
  /** Move (%) that triggered the halt */
  triggerPct: number;
}

export interface DualListingInfo {
  usPrice: number;
  fxUsdIls: number;
  /** US price converted to ILS */
  parityIls: number;
  /** TASE price premium/discount vs US parity (%) */
  premiumPct: number;
  usMarketOpen: boolean;
}

export interface Quote {
  symbol: string;
  last: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
  spread: number;
  volume: number;
  turnover: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number;
  change: number;
  changePct: number;
  depth: { bids: BookLevel[]; asks: BookLevel[] };
  /** Indicative opening/closing price during auction phases */
  indicativePrice: number | null;
  /** Official closing price, set by the closing auction; TAL executes here */
  closingPrice: number | null;
  halt: HaltStatus | null;
  /** Phase of this instrument (bonds and group B open at different times than group A) */
  phase: TradingPhase;
  dual?: DualListingInfo;
  ts: number;
}

export interface IndexQuote {
  id: IndexId;
  value: number;
  prevClose: number;
  change: number;
  changePct: number;
  halted: boolean;
  ts: number;
}

export interface TickPoint {
  /** epoch ms (market clock) */
  t: number;
  /** price */
  p: number;
  /** true when the point is an indicative (auction) price rather than a trade */
  a?: boolean;
}

/** OHLCV candle. Intraday: t = epoch ms of the minute start. Daily: t = Date.UTC of the trading date. */
export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface BarsResponse {
  symbol: string;
  /** 1-minute bars (recent sessions); only bars with t >= `since` when `since` was given */
  intraday: Bar[];
  /** Completed trading days (today's bar is built from the live quote); omitted when `since` was given */
  daily?: Bar[];
  /** History before the simulator start is synthetic */
  syntheticBefore: number;
}

/** Performance periods shown in the watchlist (1D comes from the live quote) */
export type PerfPeriod = '1W' | '1M' | '3M' | 'YTD' | '1Y';

/** Reference closes (ILS) per symbol and period: change % = last / ref − 1 */
export type PerformanceRefs = Record<string, Partial<Record<PerfPeriod, number>>>;

// ─── Orders & executions ────────────────────────────────────────────────────

export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'STOP' | 'STOP_LIMIT' | 'TAL';
export type OrderStatus =
  | 'PENDING'
  | 'WORKING'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'HALTED';

export const TERMINAL_STATUSES: readonly OrderStatus[] = ['FILLED', 'CANCELLED', 'REJECTED'];

export interface OrderRequest {
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: number;
  limitPrice?: number;
  stopPrice?: number;
  clientOrderId?: string;
}

export interface Order extends OrderRequest {
  id: string;
  status: OrderStatus;
  filledQty: number;
  avgFillPrice: number | null;
  fees: number;
  createdAt: number;
  updatedAt: number;
  phaseAtEntry: TradingPhase;
  /** Human-readable reason for the latest status (rejection, halt, expiry …) */
  statusReason: string | null;
  warnings: string[];
}

/** REOPENING_AUCTION: auction after a volatility interruption or market-wide halt */
export type Liquidity = 'OPENING_AUCTION' | 'CONTINUOUS' | 'REOPENING_AUCTION' | 'CLOSING_AUCTION' | 'TAL';

export interface Fill {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  qty: number;
  price: number;
  fee: number;
  ts: number;
  phase: TradingPhase;
  liquidity: Liquidity;
}

// ─── Portfolio & tax ────────────────────────────────────────────────────────

export interface Position {
  symbol: string;
  qty: number;
  /** Average cost per unit, including buy fees (FIFO remaining lots) */
  avgPrice: number;
  costBasis: number;
  marketPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  realizedPnl: number;
}

export interface RealizedTrade {
  symbol: string;
  qty: number;
  buyTs: number;
  sellTs: number;
  costBasis: number;
  proceeds: number;
  nominalGain: number;
  /** Exempt inflationary amount (סכום אינפלציוני) */
  inflationaryAmount: number;
  realGain: number;
}

export interface TaxSummary {
  taxYear: number;
  rate: number;
  realizedNominalGain: number;
  inflationaryAmount: number;
  realizedRealGain: number;
  netTaxableGain: number;
  estimatedTax: number;
  /** Net real loss available to offset future gains (simplified) */
  lossCarryForward: number;
  disclaimer: string;
}

export interface PortfolioSnapshot {
  cash: number;
  reservedCash: number;
  buyingPower: number;
  positions: Position[];
  marketValue: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalFees: number;
  tax: TaxSummary;
  realizedTrades: RealizedTrade[];
  ts: number;
}

// ─── Risk / preview ─────────────────────────────────────────────────────────

export interface RiskCheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface OrderPreview {
  check: RiskCheckResult;
  referencePrice: number | null;
  estNotional: number;
  estFees: number;
  /** Cash out (buy) or in (sell), including fees */
  estTotal: number;
  taxImpact: { estRealizedGain: number; estTax: number } | null;
}

// ─── Feed metadata / alerts ─────────────────────────────────────────────────

export interface FeedInfo {
  connection: ConnectionMode;
  brokerMode: BrokerMode;
  brokerName: string;
  clockMode: ClockMode;
  replaySpeed: number;
  timezone: string;
  feeRateBps: number;
  feeMinIls: number;
  taxRate: number;
}

export interface Alert {
  id: string;
  level: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  symbol?: string;
  ts: number;
}

export interface Snapshot {
  feed: FeedInfo;
  session: SessionState;
  instruments: Instrument[];
  quotes: Quote[];
  indices: IndexQuote[];
  orders: Order[];
  fills: Fill[];
  portfolio: PortfolioSnapshot;
  history: Record<string, TickPoint[]>;
}

// ─── WebSocket protocol ─────────────────────────────────────────────────────

export type ServerMessage =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'session'; data: SessionState }
  | { type: 'market'; data: { quotes: Quote[]; indices: IndexQuote[] } }
  | { type: 'order'; data: Order }
  | { type: 'fill'; data: Fill }
  | { type: 'portfolio'; data: PortfolioSnapshot }
  | { type: 'alert'; data: Alert }
  | { type: 'response'; requestId: string; ok: boolean; data?: unknown; error?: string };

export type ClientMessage =
  | { type: 'placeOrder'; requestId: string; order: OrderRequest }
  | { type: 'previewOrder'; requestId: string; order: OrderRequest }
  | { type: 'cancelOrder'; requestId: string; orderId: string }
  | { type: 'simShock'; requestId: string; symbol: string; pct: number }
  | { type: 'getBars'; requestId: string; symbol: string; since?: number }
  | { type: 'getPerformance'; requestId: string }
  | { type: 'ping'; requestId: string };
