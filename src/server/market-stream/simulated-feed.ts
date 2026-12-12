/**
 * Drives the MarketSimulator from a MarketClock: walks every phase boundary in order (even when the
 * replay clock runs fast) — including delayed openings — skips dead overnight/weekend time in replay
 * mode, and publishes events.
 */
import type {
  Alert,
  BarsResponse,
  PerformanceRefs,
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
  PRE_OPENING: 'Pre-opening — order entry (LMT / at-the-opening / stop), theoretical opening prices',
  OPENING_AUCTION: 'Opening window — the opening uncross happens at a random moment inside the window',
  CONTINUOUS_TRADING: 'Continuous trading',
  PRE_CLOSING_AND_CLOSING_AUCTION: 'Pre-closing — LMT and TAL orders only; closing auction follows',
  TAL: 'Trading at Last — TAL orders execute at the official closing price only',
};

function stripSpec(spec: InstrumentSpec): Instrument {
  const { symbol, name, nameHe, assetClass, sector, dualListed, indices, tradingGroup, volatilityClass, tickSize, lotSize, currency } = spec;
  return {
    symbol,
    name,
    assetClass,
    indices,
    tradingGroup,
    volatilityClass,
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
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly sim: MarketSimulator,
    readonly schedule: MarketSchedule,
    readonly clock: MarketClock,
    private readonly opts: SimulatedFeedOptions,
  ) {
    this.instruments = sim.specs.map(stripSpec);
    this.bySymbol = new Map(this.instruments.map((i) => [i.symbol, i]));
    this.lastTime = clock.now();
    sim.initialize(this.lastTime);
    this.session = this.sessionAt(this.lastTime);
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

  /** Scheduled session state, corrected for a delayed / postponed opening of the shares market. */
  private sessionAt(t: number): SessionState {
    const s = this.schedule.getSessionState(t);
    const mp = this.sim.marketPhase();
    if (mp === s.phase) return s;
    const pending = this.sim.pendingOpening('A');
    if (mp === 'OPENING_AUCTION' && pending !== null) {
      return { ...s, phase: mp, nextPhase: 'CONTINUOUS_TRADING', nextPhaseAt: pending, msToNextPhase: pending - t };
    }
    return { ...s, phase: mp };
  }

  /** Advance the market to the clock's current time. Public for deterministic tests. */
  tick(): void {
    let now = this.clock.now();

    if (this.opts.skipClosedPeriods && this.clock.jumpTo) {
      const s = this.schedule.getSessionState(now);
      if (s.phase === 'CLOSED' && this.sim.marketPhase() === 'CLOSED' && s.nextPhaseAt !== null && s.nextPhaseAt - now > 3 * 60_000) {
        this.clock.jumpTo(s.nextPhaseAt - 2 * 60_000);
        now = this.clock.now();
        this.alert('info', 'Replay', `Fast-forwarding to the next session (${this.schedule.getSessionState(now).localDate})`);
      }
    }
    if (now < this.lastTime) now = this.lastTime;

    // Cross each boundary in order so no phase (or delayed opening) is ever skipped.
    let t = this.lastTime;
    for (let guard = 0; guard < 500; guard++) {
      const boundary = this.sim.nextBoundary(t);
      if (boundary > now) break;
      this.handleEvents(this.sim.step(boundary, boundary - t));
      this.lastTime = boundary;
      this.handleEvents(this.sim.advance(boundary));
      this.updateSession(boundary);
      t = boundary;
    }

    this.handleEvents(this.sim.step(now, now - t));
    this.lastTime = now;
    this.updateSession(now);
    this.emitter.emit('tick', this.session, this.sim.getQuotes(), this.sim.getIndices());
  }

  private updateSession(t: number): void {
    const from = this.session.phase;
    this.session = this.sessionAt(t);
    const to = this.session.phase;
    if (from === to) return;
    this.emitter.emit('phase', from, to, this.session);
    this.alert(to === 'CLOSED' ? 'warning' : 'info', `Phase: ${to.replace(/_/g, ' ')}`, PHASE_LABEL[to]);
  }

  simulateShock(symbol: string, pct: number): void {
    if (!this.bySymbol.has(symbol)) throw new Error(`Unknown symbol ${symbol}`);
    this.handleEvents(this.sim.applyShock(symbol, pct, this.lastTime));
    this.emitter.emit('tick', this.session, this.sim.getQuotes(), this.sim.getIndices());
  }

  private handleEvents(events: SimEvent[]): void {
    for (const e of events) {
      switch (e.kind) {
        case 'AUCTION':
          this.emitter.emit('auction', e.symbol, e.liquidity, e.price, e.phase);
          break;
        case 'PHASE':
          this.emitter.emit('instrumentPhase', e.symbol, e.from, e.to);
          break;
        default: {
          const level = e.kind === 'HALT' ? 'critical' : e.kind === 'RESUME' ? 'info' : 'warning';
          const title =
            e.kind === 'HALT'
              ? e.scope === 'MARKET'
                ? 'TA-35 circuit breaker — equities halted'
                : 'Volatility interruption'
              : e.kind === 'RESUME'
                ? 'Trading resumes (re-opening auction)'
                : e.kind === 'DELAY'
                  ? 'Opening delayed'
                  : 'Price shock';
          this.alert(level, title, e.message, e.symbol);
        }
      }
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
  getPerformance(): PerformanceRefs {
    return this.sim.getPerformance();
  }

  getBars(symbol: string, since?: number): BarsResponse | undefined {
    return this.sim.getBars(symbol, since);
  }
  getPhase(symbol: string): TradingPhase {
    return this.sim.getPhase(symbol) ?? this.session.phase;
  }
  on<K extends keyof MarketFeedEvents>(event: K, fn: (...args: MarketFeedEvents[K]) => void): () => void {
    return this.emitter.on(event, fn);
  }
}
