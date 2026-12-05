/**
 * Full stack over a real socket: HTTP + WebSocket protocol → OMS → simulated exchange.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Order, OrderPreview, ServerMessage, Snapshot } from '../src/shared/types';
import { createApp, type App } from '../src/server/app';
import { loadConfig } from '../src/server/config';
import { istToEpoch, ManualClock } from '../src/server/market-schedule';
import { parseClientMessage } from '../src/server/market-stream/stream-server';

let app: App;
let port = 0;
let ws: WebSocket;
const inbox: ServerMessage[] = [];

function waitFor<T extends ServerMessage>(pred: (m: ServerMessage) => m is T, timeout = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const found = inbox.find(pred);
    if (found) return resolve(found);
    const timer = setTimeout(() => reject(new Error('timeout waiting for message')), timeout);
    const onMsg = () => {
      const m = inbox.find(pred);
      if (m) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(m);
      }
    };
    ws.on('message', onMsg);
  });
}

let reqSeq = 0;
async function request<T>(msg: Record<string, unknown>): Promise<{ ok: boolean; data?: T; error?: string }> {
  const requestId = `t${++reqSeq}`;
  ws.send(JSON.stringify({ ...msg, requestId }));
  const r = await waitFor((m): m is Extract<ServerMessage, { type: 'response' }> => m.type === 'response' && m.requestId === requestId);
  return { ok: r.ok, data: r.data as T, ...(r.error ? { error: r.error } : {}) };
}

beforeAll(async () => {
  const config = loadConfig({ PORT: '0', SIM_SEED: '7', SIM_SHOCK_RATE_PER_HOUR: '0' });
  app = createApp(config, { clock: new ManualClock(istToEpoch('2026-12-07', '11:00')), autoTick: false });
  port = await app.start();
  ws = new WebSocket(`ws://localhost:${port}/ws`);
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString()) as ServerMessage));
  await new Promise((r) => ws.once('open', r));
});

afterAll(async () => {
  ws?.close();
  await app?.stop();
});

describe('stream server', () => {
  it('serves health over HTTP', async () => {
    const res = await fetch(`http://localhost:${port}/api/health`);
    const body = (await res.json()) as { status: string; feed: { connection: string; brokerMode: string } };
    expect(body.status).toBe('ok');
    expect(body.feed).toMatchObject({ connection: 'SIMULATED', brokerMode: 'SIMULATOR' });
  });

  it('sends a snapshot on connect', async () => {
    const snap = await waitFor((m): m is { type: 'snapshot'; data: Snapshot } => m.type === 'snapshot');
    expect(snap.data.session.phase).toBe('CONTINUOUS_TRADING');
    expect(snap.data.instruments.length).toBeGreaterThan(10);
    expect(snap.data.indices.map((i) => i.id)).toEqual(['TA-35', 'TA-125', 'TA-90']);
    expect(snap.data.portfolio.cash).toBe(250_000);
  });

  it('streams market ticks', async () => {
    app.feed.tick();
    const m = await waitFor((x): x is Extract<ServerMessage, { type: 'market' }> => x.type === 'market');
    expect(m.data.quotes.find((q) => q.symbol === 'TEVA')?.last).toBeGreaterThan(0);
  });

  it('places an order, broadcasts the order + fill, and previews a sale with tax impact', async () => {
    const r = await request<Order>({ type: 'placeOrder', order: { symbol: 'teva', side: 'BUY', type: 'MARKET', quantity: 10 } });
    expect(r.ok).toBe(true);
    expect(r.data?.status).toBe('FILLED');
    await waitFor((m): m is Extract<ServerMessage, { type: 'fill' }> => m.type === 'fill' && m.data.symbol === 'TEVA');

    const p = await request<OrderPreview>({ type: 'previewOrder', order: { symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 10 } });
    expect(p.data?.check.ok).toBe(true);
    expect(p.data?.taxImpact).not.toBeNull();
  });

  it('returns rejections and protocol errors as failed responses', async () => {
    const rej = await request<Order>({ type: 'placeOrder', order: { symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 1_000 } });
    expect(rej.ok).toBe(false);
    expect(rej.error).toMatch(/Insufficient position/);
    const bad = await request({ type: 'placeOrder', order: { symbol: 'TEVA', side: 'HOLD', type: 'MARKET', quantity: 1 } });
    expect(bad).toMatchObject({ ok: false, error: 'side must be BUY or SELL' });
    expect(() => parseClientMessage('not json')).toThrow(/Invalid JSON/);
  });

  it('cancels working orders', async () => {
    const placed = await request<Order>({ type: 'placeOrder', order: { symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 100 } });
    expect(placed.data?.status).toBe('WORKING');
    const c = await request<Order>({ type: 'cancelOrder', orderId: placed.data!.id });
    expect(c.data?.status).toBe('CANCELLED');
  });
});

describe('config', () => {
  it('validates enums and numbers', () => {
    expect(() => loadConfig({ BROKER_MODE: 'YOLO' })).toThrow(/BROKER_MODE/);
    expect(() => loadConfig({ SIM_REPLAY_SPEED: 'fast' })).toThrow(/SIM_REPLAY_SPEED/);
    expect(loadConfig({}).tax.rate).toBe(0.25);
  });
});
