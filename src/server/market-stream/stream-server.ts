/**
 * WebSocket streaming service (/ws). Pushes session phase/clock, quotes + indices, order updates,
 * fills, portfolio and alerts; accepts order placement / preview / cancel requests.
 */
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  ClientMessage,
  FeedInfo,
  OrderRequest,
  OrderType,
  ServerMessage,
  Side,
  Snapshot,
} from '../../shared/types';
import type { OrderManager } from '../oms/order-manager';
import type { MarketDataFeed } from './types';

const MAX_BUFFERED_BYTES = 1_000_000;
const SIDES: Side[] = ['BUY', 'SELL'];
const TYPES: OrderType[] = ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT', 'TAL'];

export class ProtocolError extends Error {}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const optNum = (x: unknown, name: string): number | undefined => {
  if (x === undefined || x === null || x === '') return undefined;
  const n = Number(x);
  if (!Number.isFinite(n)) throw new ProtocolError(`${name} must be a number`);
  return n;
};

export function parseOrderRequest(x: unknown): OrderRequest {
  if (!isObj(x)) throw new ProtocolError('order must be an object');
  const symbol = String(x.symbol ?? '').trim().toUpperCase();
  const side = String(x.side ?? '').toUpperCase() as Side;
  const type = String(x.type ?? '').toUpperCase() as OrderType;
  if (!symbol) throw new ProtocolError('symbol is required');
  if (!SIDES.includes(side)) throw new ProtocolError('side must be BUY or SELL');
  if (!TYPES.includes(type)) throw new ProtocolError(`type must be one of ${TYPES.join(', ')}`);
  const quantity = optNum(x.quantity, 'quantity') ?? 0;
  const limitPrice = optNum(x.limitPrice, 'limitPrice');
  const stopPrice = optNum(x.stopPrice, 'stopPrice');
  return {
    symbol,
    side,
    type,
    quantity,
    ...(limitPrice !== undefined ? { limitPrice } : {}),
    ...(stopPrice !== undefined ? { stopPrice } : {}),
    ...(typeof x.clientOrderId === 'string' ? { clientOrderId: x.clientOrderId.slice(0, 64) } : {}),
  };
}

export function parseClientMessage(raw: string): ClientMessage {
  let x: unknown;
  try {
    x = JSON.parse(raw);
  } catch {
    throw new ProtocolError('Invalid JSON');
  }
  if (!isObj(x) || typeof x.type !== 'string') throw new ProtocolError('Missing message type');
  const requestId = typeof x.requestId === 'string' ? x.requestId.slice(0, 64) : '';
  switch (x.type) {
    case 'placeOrder':
    case 'previewOrder':
      return { type: x.type, requestId, order: parseOrderRequest(x.order) };
    case 'cancelOrder':
      if (typeof x.orderId !== 'string') throw new ProtocolError('orderId is required');
      return { type: 'cancelOrder', requestId, orderId: x.orderId };
    case 'simShock': {
      const pct = optNum(x.pct, 'pct') ?? 0;
      if (Math.abs(pct) > 30) throw new ProtocolError('pct must be within ±30');
      return { type: 'simShock', requestId, symbol: String(x.symbol ?? '').toUpperCase(), pct };
    }
    case 'ping':
      return { type: 'ping', requestId };
    default:
      throw new ProtocolError(`Unknown message type "${x.type}"`);
  }
}

export interface StreamServerDeps {
  feed: MarketDataFeed;
  oms: OrderManager;
  feedInfo: FeedInfo;
  /** Available only with the simulator */
  simulateShock?: (symbol: string, pct: number) => void;
}

export class StreamServer {
  private readonly wss: WebSocketServer;
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly unsubscribe: Array<() => void> = [];

  constructor(server: Server, private readonly deps: StreamServerDeps) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws) => this.onConnection(ws));

    const { feed, oms } = deps;
    this.unsubscribe.push(
      feed.on('tick', (session, quotes, indices) => {
        this.broadcast({ type: 'session', data: session }, true);
        this.broadcast({ type: 'market', data: { quotes, indices } }, true);
        this.broadcast({ type: 'portfolio', data: oms.snapshotPortfolio() }, true);
      }),
      feed.on('alert', (a) => this.broadcast({ type: 'alert', data: a })),
      oms.on('order', (o) => this.broadcast({ type: 'order', data: o })),
      oms.on('fill', (f) => this.broadcast({ type: 'fill', data: f })),
    );

    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (this.alive.get(ws) === false) {
          ws.terminate();
          continue;
        }
        this.alive.set(ws, false);
        ws.ping();
      }
    }, 30_000);
  }

  get clientCount(): number {
    return this.wss.clients.size;
  }

  buildSnapshot(): Snapshot {
    const { feed, oms, feedInfo } = this.deps;
    const instruments = feed.getInstruments();
    return {
      feed: feedInfo,
      session: feed.getSession(),
      instruments,
      quotes: feed.getQuotes(),
      indices: feed.getIndices(),
      orders: oms.getOrders(),
      fills: oms.getFills().slice(-500),
      portfolio: oms.snapshotPortfolio(),
      history: Object.fromEntries(instruments.map((i) => [i.symbol, feed.getHistory(i.symbol)])),
    };
  }

  private onConnection(ws: WebSocket): void {
    this.alive.set(ws, true);
    ws.on('pong', () => this.alive.set(ws, true));
    ws.on('message', (data) => this.onMessage(ws, data.toString()));
    this.send(ws, { type: 'snapshot', data: this.buildSnapshot() });
  }

  private onMessage(ws: WebSocket, raw: string): void {
    let requestId = '';
    try {
      // Recover the requestId first so validation errors still reach the right caller.
      const loose: unknown = JSON.parse(raw);
      if (isObj(loose) && typeof loose.requestId === 'string') requestId = loose.requestId.slice(0, 64);
    } catch {
      /* reported by parseClientMessage below */
    }
    try {
      const msg = parseClientMessage(raw);
      const { oms } = this.deps;
      switch (msg.type) {
        case 'placeOrder': {
          const order = oms.place(msg.order);
          const ok = order.status !== 'REJECTED';
          this.send(ws, { type: 'response', requestId, ok, data: order, ...(ok ? {} : { error: order.statusReason ?? 'Rejected' }) });
          break;
        }
        case 'previewOrder':
          this.send(ws, { type: 'response', requestId, ok: true, data: oms.preview(msg.order) });
          break;
        case 'cancelOrder':
          this.send(ws, { type: 'response', requestId, ok: true, data: oms.cancel(msg.orderId) });
          break;
        case 'simShock':
          if (!this.deps.simulateShock) throw new ProtocolError('Shocks are only available in simulator mode');
          this.deps.simulateShock(msg.symbol, msg.pct);
          this.send(ws, { type: 'response', requestId, ok: true });
          break;
        case 'ping':
          this.send(ws, { type: 'response', requestId, ok: true, data: { ts: Date.now() } });
          break;
        default:
          break;
      }
    } catch (err) {
      this.send(ws, { type: 'response', requestId, ok: false, error: (err as Error).message });
    }
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  /** `droppable` messages are skipped for slow consumers (they are superseded by the next tick). */
  private broadcast(msg: ServerMessage, droppable = false): void {
    if (this.wss.clients.size === 0) return;
    const payload = JSON.stringify(msg);
    for (const ws of this.wss.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (droppable && ws.bufferedAmount > MAX_BUFFERED_BYTES) continue;
      ws.send(payload);
    }
  }

  close(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const u of this.unsubscribe.splice(0)) u();
    for (const ws of this.wss.clients) ws.terminate();
    return new Promise((resolve) => this.wss.close(() => resolve()));
  }
}
