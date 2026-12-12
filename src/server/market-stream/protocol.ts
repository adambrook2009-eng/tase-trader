/**
 * Transport-agnostic session protocol: validates client messages, executes them against the OMS,
 * builds snapshots and wires the broadcast stream. Used by the WebSocket server (Node) and by the
 * in-browser standalone engine (GitHub Pages build). Must not import Node-only modules.
 */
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

const SIDES: Side[] = ['BUY', 'SELL'];
const TYPES: OrderType[] = ['MARKET', 'LIMIT', 'STOP', 'STOP_LIMIT', 'TAL'];

export class ProtocolError extends Error {}

export interface SessionDeps {
  feed: MarketDataFeed;
  oms: OrderManager;
  feedInfo: FeedInfo;
  /** Available only with the simulator */
  simulateShock?: (symbol: string, pct: number) => void;
}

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
    case 'getBars': {
      const symbol = String(x.symbol ?? '').trim().toUpperCase();
      if (!symbol) throw new ProtocolError('symbol is required');
      const since = optNum(x.since, 'since');
      return { type: 'getBars', requestId, symbol, ...(since !== undefined ? { since } : {}) };
    }
    case 'getPerformance':
      return { type: 'getPerformance', requestId };
    default:
      throw new ProtocolError(`Unknown message type "${x.type}"`);
  }
}

/** Best-effort requestId recovery so validation errors still reach the right caller. */
function extractRequestId(raw: string): string {
  try {
    const loose: unknown = JSON.parse(raw);
    if (isObj(loose) && typeof loose.requestId === 'string') return loose.requestId.slice(0, 64);
  } catch {
    /* reported by parseClientMessage */
  }
  return '';
}

export function buildSnapshot(deps: SessionDeps): Snapshot {
  const { feed, oms, feedInfo } = deps;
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

/** Execute one raw client message; always returns the response to send back. */
export function handleRawMessage(deps: SessionDeps, raw: string): ServerMessage {
  const requestId = extractRequestId(raw);
  try {
    const msg = parseClientMessage(raw);
    const { oms } = deps;
    switch (msg.type) {
      case 'placeOrder': {
        const order = oms.place(msg.order);
        const ok = order.status !== 'REJECTED';
        return { type: 'response', requestId, ok, data: order, ...(ok ? {} : { error: order.statusReason ?? 'Rejected' }) };
      }
      case 'previewOrder':
        return { type: 'response', requestId, ok: true, data: oms.preview(msg.order) };
      case 'cancelOrder':
        return { type: 'response', requestId, ok: true, data: oms.cancel(msg.orderId) };
      case 'simShock':
        if (!deps.simulateShock) throw new ProtocolError('Shocks are only available in simulator mode');
        deps.simulateShock(msg.symbol, msg.pct);
        return { type: 'response', requestId, ok: true };
      case 'ping':
        return { type: 'response', requestId, ok: true, data: { ts: Date.now() } };
      case 'getBars': {
        const bars = deps.feed.getBars(msg.symbol, msg.since);
        if (!bars) throw new ProtocolError(`Unknown symbol ${msg.symbol}`);
        return { type: 'response', requestId, ok: true, data: bars };
      }
      case 'getPerformance':
        return { type: 'response', requestId, ok: true, data: deps.feed.getPerformance() };
      default:
        throw new ProtocolError('Unsupported message');
    }
  } catch (err) {
    return { type: 'response', requestId, ok: false, error: (err as Error).message };
  }
}

/**
 * Subscribe a broadcaster to every stream event. `droppable` messages may be skipped for slow
 * consumers because the next tick supersedes them. Returns an unsubscribe function.
 */
export function subscribeBroadcasts(deps: SessionDeps, broadcast: (msg: ServerMessage, droppable: boolean) => void): () => void {
  const { feed, oms } = deps;
  const subs = [
    feed.on('tick', (session, quotes, indices) => {
      broadcast({ type: 'session', data: session }, true);
      broadcast({ type: 'market', data: { quotes, indices } }, true);
      broadcast({ type: 'portfolio', data: oms.snapshotPortfolio() }, true);
    }),
    feed.on('alert', (a) => broadcast({ type: 'alert', data: a }, false)),
    oms.on('order', (o) => broadcast({ type: 'order', data: o }, false)),
    oms.on('fill', (f) => broadcast({ type: 'fill', data: f }, false)),
  ];
  return () => subs.forEach((u) => u());
}
