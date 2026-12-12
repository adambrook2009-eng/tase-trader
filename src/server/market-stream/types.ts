import type {
  Alert,
  BarsResponse,
  PerformanceRefs,
  ConnectionMode,
  HaltStatus,
  IndexQuote,
  Instrument,
  Liquidity,
  Quote,
  SessionState,
  TickPoint,
  TradingPhase,
} from '../../shared/types';
import type { MarketClock } from '../market-schedule';

export type MarketFeedEvents = {
  /** Emitted once per engine tick after all state has been updated. */
  tick: [session: SessionState, quotes: Quote[], indices: IndexQuote[]];
  /** Market-level (group A shares) phase change, in order, after the market model processed it. */
  phase: [from: TradingPhase, to: TradingPhase, session: SessionState];
  /** One instrument changed phase (opening groups and delayed openings differ per instrument). */
  instrumentPhase: [symbol: string, from: TradingPhase, to: TradingPhase];
  /** An auction uncrossed (opening, re-opening after a halt, closing) at a single price. */
  auction: [symbol: string, liquidity: Exclude<Liquidity, 'CONTINUOUS' | 'TAL'>, price: number, phase: TradingPhase];
  alert: [alert: Alert];
};

/**
 * Source of market data. The simulator implements it today; a real provider
 * (TASE Data Hub / vendor feed) can implement the same contract.
 */
export interface MarketDataFeed {
  readonly connection: ConnectionMode;
  readonly clock: MarketClock;
  start(): void;
  stop(): void;
  now(): number;
  getSession(): SessionState;
  getInstruments(): Instrument[];
  getInstrument(symbol: string): Instrument | undefined;
  getQuote(symbol: string): Quote | undefined;
  getQuotes(): Quote[];
  getIndices(): IndexQuote[];
  getHistory(symbol: string): TickPoint[];
  getHalt(symbol: string): HaltStatus | null;
  /** Candles for charting (undefined for unknown symbols) */
  getBars(symbol: string, since?: number): BarsResponse | undefined;
  /** Reference closes for multi-period performance (empty when no history is available) */
  getPerformance(): PerformanceRefs;
  /** Phase of one instrument (falls back to the market phase for unknown symbols). */
  getPhase(symbol: string): TradingPhase;
  on<K extends keyof MarketFeedEvents>(event: K, fn: (...args: MarketFeedEvents[K]) => void): () => void;
}
