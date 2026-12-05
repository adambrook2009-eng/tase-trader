import type {
  Alert,
  ConnectionMode,
  HaltStatus,
  IndexQuote,
  Instrument,
  Quote,
  SessionState,
  TickPoint,
  TradingPhase,
} from '../../shared/types';
import type { MarketClock } from '../market-schedule';

export type MarketFeedEvents = {
  /** Emitted once per engine tick after all state has been updated. */
  tick: [session: SessionState, quotes: Quote[], indices: IndexQuote[]];
  /** Emitted for every phase boundary crossed, in order, after the market model processed it. */
  phase: [from: TradingPhase, to: TradingPhase, session: SessionState];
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
  on<K extends keyof MarketFeedEvents>(event: K, fn: (...args: MarketFeedEvents[K]) => void): () => void;
}
