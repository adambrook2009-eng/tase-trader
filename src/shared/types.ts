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

export type DayType = 'FULL' | 'HALF' | 'CLOSED';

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
  tickSize: number;
  lotSize: number;
  currency: 'ILS';
}

export interface BookLevel {
  price: number;
  qty: number;
}

export interface HaltStatus {
  scope: 'SYMBOL' | 'MARKET';
  reason: string;
  since: number;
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

export type Liquidity = 'OPENING_AUCTION' | 'CONTINUOUS' | 'CLOSING_AUCTION' | 'TAL';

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
  | { type: 'ping'; requestId: string };
