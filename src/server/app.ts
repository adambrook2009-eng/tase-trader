/**
 * Node composition root: trading engine + HTTP (/api/*, static UI) + WebSocket stream server.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrokerAdapter } from './broker-adapter';
import type { AppConfig } from './config';
import { createEngine } from './engine';
import type { MarketClock } from './market-schedule';
import type { SimulatedMarketFeed } from './market-stream/simulated-feed';
import { StreamServer } from './market-stream/stream-server';
import type { OrderManager } from './oms/order-manager';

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
  const engine = createEngine(config, overrides.clock ? { clock: overrides.clock } : {});
  const { feed, broker, oms, feedInfo } = engine;

  const server = createServer((req, res) => handleHttp(req, res));
  const stream = new StreamServer(server, engine.session);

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
