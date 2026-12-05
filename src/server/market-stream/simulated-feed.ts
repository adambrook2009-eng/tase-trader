/**
 * Drives the MarketSimulator from a MarketClock: walks every phase boundary in order (even when the
 * replay clock runs fast), skips dead overnight/weekend time in replay mode, and publishes events.
 */
import type {
  Alert,
  HaltStatus,
  IndexQuote,
  Instrument,
  Quote,
  SessionState,
  TickPoint,
  TradingPhase,
} from '../../shared/types';
import { nextId, TypedEmitter } from '../lib/emitter';
import type { MarketClock, MarketSchedule } from '../market-schedule';
import type { InstrumentSpec } from './instruments';
import type { MarketSimulator, SimEvent } from './simulator';
import type { MarketDataFeed, MarketFeedEvents } from './types';

export interface SimulatedFeedOptions {
  tickMs: number;
  /** In replay mode, fast-forward closed periods to 2 minutes before the next session. */
  skipClosedPeriods: boolean;
}

const PHASE_LABEL: Record<TradingPhase, string> = {
  CLOSED: 'Market closed',
  PRE_OPENING: 'Pre-opening — order entry, indicative opening price',
  OPENING_AUCTION: 'Opening auction — uncrossing at a single price',
  CONTINUOUS_TRADING: 'Continuous trading',
  PRE_CLOSING_AND_CLOSING_AUCTION: 'Pre-closing & closing auction',
  TAL: 'Trading at Last — executions at the official closing price only',
};

function stripSpec(spec: InstrumentSpec): Instrument {
  const { symbol, name, nameHe, assetClass, sector, dualListed, indices, tickSize, lotSize, currency } = spec;
  return {
    symbol,
    name,
    assetClass,
    indices,
    tickSize,
    lotSize,
    currency,
    ...(nameHe ? { nameHe } : {}),
    ...(sector ? { sector } : {}),
    ...(dualListed ? { dualListed } : {}),
  };
}

export class SimulatedMarketFeed implements MarketDataFeed {
  readonly connection = 'SIMULATED' as const;
  private readonly emitter = new TypedEmitter<MarketFeedEvents>();
  private readonly instruments: Instrument[];
  private readonly bySymbol: Map<string, Instrument>;
  private lastTime: number;
  private session: SessionState;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly sim: MarketSimulator,
    readonly schedule: MarketSchedule,
    readonly clock: MarketClock,
    private readonly opts: SimulatedFeedOptions,
  ) {
    this.instruments = sim.specs.map(stripSpec);
    this.bySymbol = new Map(this.instruments.map((i) => [i.symbol, i]));
    this.lastTime = clock.now();
    this.session = schedule.getSessionState(this.lastTime);
    sim.initialize(this.session.phase, this.lastTime);
  }

  start(): void {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.opts.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  now(): number {
    return this.lastTime;
  }

  /** Advance the market to the clock's current time. Public for deterministic tests. */
  tick(): void {
    let now = this.clock.now();

    if (this.opts.skipClosedPeriods && this.clock.jumpTo) {
      const s = this.schedule.getSessionState(now);
      if (s.phase === 'CLOSED' && s.nextPhaseAt !== null && s.nextPhaseAt - now > 3 * 60_000) {
        this.clock.jumpTo(s.nextPhaseAt - 2 * 60_000);
        now = this.clock.now();
        this.alert('info', 'Replay', `Fast-forwarding to the next session (${this.schedule.getSessionState(now).localDate})`);
      }
    }
    if (now < this.lastTime) now = this.lastTime;

    // Cross each phase boundary in order so no phase is ever skipped.
    let t = this.lastTime;
    for (let guard = 0; guard < 100; guard++) {
      const s = this.schedule.getSessionState(t);
      if (s.nextPhaseAt === null || s.nextPhaseAt > now) break;
      const boundary = s.nextPhaseAt;
      this.handleEvents(this.sim.step(boundary, boundary - t));
      const next = this.schedule.getSessionState(boundary);
      this.session = next;
      this.lastTime = boundary;
      this.handleEvents(this.sim.onPhaseChange(s.phase, next.phase, boundary));
      this.emitter.emit('phase', s.phase, next.phase, next);
      this.alert(
        next.phase === 'CLOSED' ? 'warning' : 'info',
        `Phase: ${next.phase.replace(/_/g, ' ')}`,
        PHASE_LABEL[next.phase],
      );
      t = boundary;
    }

    this.handleEvents(this.sim.step(now, now - t));
    this.lastTime = now;
    this.session = this.schedule.getSessionState(now);
    this.emitter.emit('tick', this.session, this.sim.getQuotes(), this.sim.getIndices());
  }

  simulateShock(symbol: string, pct: number): void {
    if (!this.bySymbol.has(symbol)) throw new Error(`Unknown symbol ${symbol}`);
    this.handleEvents(this.sim.applyShock(symbol, pct, this.lastTime));
    this.emitter.emit('tick', this.session, this.sim.getQuotes(), this.sim.getIndices());
  }

  private handleEvents(events: SimEvent[]): void {
    for (const e of events) {
      const level = e.kind === 'HALT' ? 'critical' : e.kind === 'SHOCK' ? 'warning' : 'info';
      const title = e.kind === 'HALT' ? 'Circuit breaker — trading halted' : e.kind === 'RESUME' ? 'Trading resumed' : 'Price shock';
      this.alert(level, title, e.message, e.symbol);
    }
  }

  private alert(level: Alert['level'], title: string, message: string, symbol?: string): void {
    this.emitter.emit('alert', {
      id: nextId('A'),
      level,
      title,
      message,
      ts: this.lastTime,
      ...(symbol ? { symbol } : {}),
    });
  }

  getSession(): SessionState {
    return this.session;
  }
  getInstruments(): Instrument[] {
    return this.instruments;
  }
  getInstrument(symbol: string): Instrument | undefined {
    return this.bySymbol.get(symbol);
  }
  getQuote(symbol: string): Quote | undefined {
    return this.sim.getQuote(symbol);
  }
  getQuotes(): Quote[] {
    return this.sim.getQuotes();
  }
  getIndices(): IndexQuote[] {
    return this.sim.getIndices();
  }
  getHistory(symbol: string): TickPoint[] {
    return this.sim.getHistory(symbol);
  }
  getHalt(symbol: string): HaltStatus | null {
    return this.sim.getHalt(symbol);
  }
  on<K extends keyof MarketFeedEvents>(event: K, fn: (...args: MarketFeedEvents[K]) => void): () => void {
    return this.emitter.on(event, fn);
  }
}
