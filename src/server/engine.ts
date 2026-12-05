/**
 * Trading engine composition (no Node-only imports): schedule → clock → simulated market →
 * broker adapter → OMS → portfolio. Shared by the Node server (app.ts) and the in-browser
 * standalone build.
 */
import type { FeedInfo } from '../shared/types';
import { createBrokerAdapter, type BrokerAdapter } from './broker-adapter';
import type { AppConfig } from './config';
import { createClock, MarketSchedule, TradingCalendar, type MarketClock } from './market-schedule';
import { CircuitBreaker } from './market-stream/circuit-breaker';
import { DEFAULT_INSTRUMENTS } from './market-stream/instruments';
import type { SessionDeps } from './market-stream/protocol';
import { SimulatedMarketFeed } from './market-stream/simulated-feed';
import { MarketSimulator } from './market-stream/simulator';
import { OrderManager } from './oms/order-manager';
import { CommissionFeeModel } from './portfolio-tax/fees';
import { Portfolio } from './portfolio-tax/portfolio';
import { CapitalGainsTaxCalculator, FlatCpiProvider, StaticCpiProvider } from './portfolio-tax/tax';

export type EngineOptions = Omit<AppConfig, 'port' | 'marketDataApi'>;

export interface Engine {
  schedule: MarketSchedule;
  clock: MarketClock;
  feed: SimulatedMarketFeed;
  broker: BrokerAdapter;
  oms: OrderManager;
  feedInfo: FeedInfo;
  session: SessionDeps;
}

export function createEngine(opts: EngineOptions, overrides: { clock?: MarketClock; brokerName?: string } = {}): Engine {
  if (opts.marketDataProvider !== 'NONE') {
    throw new Error(
      `MARKET_DATA_PROVIDER=${opts.marketDataProvider} is not implemented. Implement MarketDataFeed ` +
        '(src/server/market-stream/types.ts) for your licensed TASE data vendor, or set MARKET_DATA_PROVIDER=NONE.',
    );
  }
  const schedule = new MarketSchedule(new TradingCalendar(opts.calendarOverrides), opts.timezone);
  const clock =
    overrides.clock ??
    createClock(
      {
        mode: opts.sim.clockMode,
        replaySpeed: opts.sim.replaySpeed,
        replayStartTime: opts.sim.replayStartTime,
        ...(opts.sim.replayStartDate ? { replayStartDate: opts.sim.replayStartDate } : {}),
      },
      schedule,
    );

  const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, {
    seed: opts.sim.seed,
    shockRatePerHour: opts.sim.shockRatePerHour,
    circuitBreaker: new CircuitBreaker(opts.circuitBreaker),
    schedule,
    timezone: opts.timezone,
  });
  const feed = new SimulatedMarketFeed(sim, schedule, clock, {
    tickMs: opts.sim.tickMs,
    skipClosedPeriods: clock.mode === 'REPLAY',
  });

  const fees = new CommissionFeeModel(opts.fees.rateBps, opts.fees.minFee);
  const broker = createBrokerAdapter(opts.brokerMode, { market: feed, fees, api: opts.brokerApi });
  const cpi = opts.tax.cpiSeries ? new StaticCpiProvider(opts.tax.cpiSeries, opts.timezone) : new FlatCpiProvider();
  const portfolio = new Portfolio(opts.startingCash, cpi, new CapitalGainsTaxCalculator(opts.tax.rate, opts.timezone));
  const oms = new OrderManager({ broker, market: feed, portfolio, fees, limits: opts.risk });

  const feedInfo: FeedInfo = {
    connection: feed.connection,
    brokerMode: broker.mode,
    brokerName: overrides.brokerName ?? broker.name,
    clockMode: clock.mode,
    replaySpeed: clock.speed,
    timezone: opts.timezone,
    feeRateBps: opts.fees.rateBps,
    feeMinIls: opts.fees.minFee,
    taxRate: opts.tax.rate,
  };

  return {
    schedule,
    clock,
    feed,
    broker,
    oms,
    feedInfo,
    session: { feed, oms, feedInfo, simulateShock: (symbol, pct) => feed.simulateShock(symbol, pct) },
  };
}
