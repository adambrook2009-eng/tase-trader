/**
 * Composition root: wires schedule → market feed → broker adapter → OMS → portfolio → stream server.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FeedInfo } from '../shared/types';
import { createBrokerAdapter, type BrokerAdapter } from './broker-adapter';
import type { AppConfig } from './config';
import { createClock, MarketSchedule, TradingCalendar, type MarketClock } from './market-schedule';
import { CircuitBreaker } from './market-stream/circuit-breaker';
import { DEFAULT_INSTRUMENTS } from './market-stream/instruments';
import { SimulatedMarketFeed } from './market-stream/simulated-feed';
import { MarketSimulator } from './market-stream/simulator';
import { StreamServer } from './market-stream/stream-server';
import { OrderManager } from './oms/order-manager';
import { CommissionFeeModel } from './portfolio-tax/fees';
import { Portfolio } from './portfolio-tax/portfolio';
import { CapitalGainsTaxCalculator, FlatCpiProvider, StaticCpiProvider } from './portfolio-tax/tax';

const STATIC_ROOT = resolve(fileURLToPath(new URL('../../dist/web', import.meta.url)));
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export interface App {
  server: Server;
  feed: SimulatedMarketFeed;
  broker: BrokerAdapter;
  oms: OrderManager;
  stream: StreamServer;
  config: AppConfig;
  start(): Promise<number>;
  stop(): Promise<void>;
}

export function createApp(config: AppConfig, overrides: { clock?: MarketClock; autoTick?: boolean } = {}): App {
  const schedule = new MarketSchedule(new TradingCalendar(config.calendarOverrides), config.timezone);
  const clock =
    overrides.clock ??
    createClock(
      {
        mode: config.sim.clockMode,
        replaySpeed: config.sim.replaySpeed,
        replayStartTime: config.sim.replayStartTime,
        ...(config.sim.replayStartDate ? { replayStartDate: config.sim.replayStartDate } : {}),
      },
      schedule,
    );

  if (config.marketDataProvider !== 'NONE') {
    throw new Error(
      `MARKET_DATA_PROVIDER=${config.marketDataProvider} is not implemented. Implement MarketDataFeed ` +
        '(src/server/market-stream/types.ts) for your licensed TASE data vendor, or set MARKET_DATA_PROVIDER=NONE.',
    );
  }

  const cb = new CircuitBreaker(config.circuitBreaker);
  const sim = new MarketSimulator(DEFAULT_INSTRUMENTS, {
    seed: config.sim.seed,
    shockRatePerHour: config.sim.shockRatePerHour,
    circuitBreaker: cb,
    timezone: config.timezone,
  });
  const feed = new SimulatedMarketFeed(sim, schedule, clock, {
    tickMs: config.sim.tickMs,
    skipClosedPeriods: clock.mode === 'REPLAY',
  });

  const fees = new CommissionFeeModel(config.fees.rateBps, config.fees.minFee);
  const broker = createBrokerAdapter(config.brokerMode, { market: feed, fees, api: config.brokerApi });
  const cpi = config.tax.cpiSeries ? new StaticCpiProvider(config.tax.cpiSeries, config.timezone) : new FlatCpiProvider();
  const portfolio = new Portfolio(config.startingCash, cpi, new CapitalGainsTaxCalculator(config.tax.rate, config.timezone));
  const oms = new OrderManager({ broker, market: feed, portfolio, fees, limits: config.risk });

  const feedInfo: FeedInfo = {
    connection: feed.connection,
    brokerMode: broker.mode,
    brokerName: broker.name,
    clockMode: clock.mode,
    replaySpeed: clock.speed,
    timezone: config.timezone,
    feeRateBps: config.fees.rateBps,
    feeMinIls: config.fees.minFee,
    taxRate: config.tax.rate,
  };

  const server = createServer((req, res) => handleHttp(req, res));
  const stream = new StreamServer(server, {
    feed,
    oms,
    feedInfo,
    simulateShock: (symbol, pct) => feed.simulateShock(symbol, pct),
  });

  function json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  function handleHttp(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/api/health') {
      return json(res, 200, { status: 'ok', feed: feedInfo, session: feed.getSession(), clients: stream.clientCount });
    }
    if (url.pathname === '/api/snapshot') return json(res, 200, stream.buildSnapshot());
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' });

    if (!existsSync(STATIC_ROOT)) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('TASE Trader API is running. For the UI run `npm run dev` (http://localhost:5173) or `npm run build` first.');
      return;
    }
    let file = normalize(join(STATIC_ROOT, decodeURIComponent(url.pathname)));
    if (!file.startsWith(STATIC_ROOT)) return json(res, 403, { error: 'Forbidden' });
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(STATIC_ROOT, 'index.html');
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  }

  return {
    server,
    feed,
    broker,
    oms,
    stream,
    config,
    async start() {
      await broker.connect();
      if (overrides.autoTick !== false) feed.start();
      await new Promise<void>((resolveListen) => server.listen(config.port, resolveListen));
      const addr = server.address();
      return typeof addr === 'object' && addr ? addr.port : config.port;
    },
    async stop() {
      feed.stop();
      await stream.close();
      await broker.disconnect();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
