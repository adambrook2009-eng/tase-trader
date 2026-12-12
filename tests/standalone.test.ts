/**
 * The GitHub Pages build runs the engine in the browser through LocalSocket.
 * Verify it speaks the same protocol as the WebSocket server.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { BarsResponse, Order, PerformanceRefs, ServerMessage } from '../src/shared/types';
import { LocalSocket } from '../src/web/lib/localSocket';

const sockets: LocalSocket[] = [];
afterAll(() => sockets.forEach((s) => s.close()));

function open(): Promise<{ socket: LocalSocket; inbox: ServerMessage[] }> {
  const socket = new LocalSocket();
  sockets.push(socket);
  const inbox: ServerMessage[] = [];
  socket.onmessage = (ev) => inbox.push(JSON.parse(ev.data) as ServerMessage);
  return new Promise((resolve) => {
    socket.onopen = () => resolve({ socket, inbox });
  });
}

const until = async (pred: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('standalone in-browser engine', () => {
  it('sends a snapshot, streams ticks and answers requests', async () => {
    const { socket, inbox } = await open();
    await until(() => inbox.some((m) => m.type === 'snapshot'));
    await until(() => inbox.some((m) => m.type === 'market'), 2000);

    socket.send(JSON.stringify({ type: 'previewOrder', requestId: 'p1', order: { symbol: 'TEVA', side: 'BUY', type: 'LIMIT', quantity: 10, limitPrice: 60 } }));
    await until(() => inbox.some((m) => m.type === 'response' && m.requestId === 'p1'));
    const r = inbox.find((m): m is Extract<ServerMessage, { type: 'response' }> => m.type === 'response' && m.requestId === 'p1')!;
    expect(r.ok).toBe(true);

    socket.send(JSON.stringify({ type: 'placeOrder', requestId: 'o1', order: { symbol: 'TEVA', side: 'SELL', type: 'MARKET', quantity: 1 } }));
    await until(() => inbox.some((m) => m.type === 'response' && m.requestId === 'o1'));
    const o = inbox.find((m): m is Extract<ServerMessage, { type: 'response' }> => m.type === 'response' && m.requestId === 'o1')!;
    expect(o.ok).toBe(false); // no position → rejected by risk (or market closed)
    expect((o.data as Order).status).toBe('REJECTED');
  });

  it('serves chart candles (getBars): synthetic history, valid OHLC, incremental since', async () => {
    const { socket, inbox } = await open();
    await until(() => inbox.some((m) => m.type === 'snapshot'));
    const ask = async (id: string, extra: Record<string, unknown>) => {
      socket.send(JSON.stringify({ type: 'getBars', requestId: id, ...extra }));
      await until(() => inbox.some((m) => m.type === 'response' && m.requestId === id));
      return inbox.find((m): m is Extract<ServerMessage, { type: 'response' }> => m.type === 'response' && m.requestId === id)!;
    };
    const r = await ask('b1', { symbol: 'teva' });
    expect(r.ok).toBe(true);
    const data = r.data as BarsResponse;
    expect(data.symbol).toBe('TEVA');
    expect(data.daily!.length).toBeGreaterThan(200);
    expect(data.intraday.length).toBeGreaterThan(100);
    for (const b of [...data.daily!, ...data.intraday]) {
      expect(b.h).toBeGreaterThanOrEqual(Math.max(b.o, b.c) - 1e-9);
      expect(b.l).toBeLessThanOrEqual(Math.min(b.o, b.c) + 1e-9);
      expect(b.v).toBeGreaterThanOrEqual(0);
    }
    for (let i = 1; i < data.intraday.length; i++) expect(data.intraday[i]!.t).toBeGreaterThan(data.intraday[i - 1]!.t);
    const last = data.intraday[data.intraday.length - 1]!.t;
    const inc = (await ask('b2', { symbol: 'TEVA', since: last })).data as BarsResponse;
    expect(inc.intraday.every((b) => b.t >= last)).toBe(true);
    expect((await ask('b3', { symbol: 'NOPE' })).ok).toBe(false);
  });

  it('serves multi-period performance references for every stock', async () => {
    const { socket, inbox } = await open();
    await until(() => inbox.some((m) => m.type === 'snapshot'));
    socket.send(JSON.stringify({ type: 'getPerformance', requestId: 'perf1' }));
    await until(() => inbox.some((m) => m.type === 'response' && m.requestId === 'perf1'));
    const r = inbox.find((m): m is Extract<ServerMessage, { type: 'response' }> => m.type === 'response' && m.requestId === 'perf1')!;
    expect(r.ok).toBe(true);
    const refs = r.data as PerformanceRefs;
    for (const sym of ['TEVA', 'CYBR', 'NWMD', 'SAE', 'ISCD']) {
      const x = refs[sym]!;
      for (const k of ['1W', '1M', '3M', 'YTD', '1Y'] as const) expect(x[k]).toBeGreaterThan(0);
    }
  });

  it('shares one engine across reconnects', async () => {
    const a = await open();
    const b = await open();
    await until(() => a.inbox.some((m) => m.type === 'snapshot') && b.inbox.some((m) => m.type === 'snapshot'));
    const snapA = a.inbox.find((m) => m.type === 'snapshot');
    const snapB = b.inbox.find((m) => m.type === 'snapshot');
    expect(snapA && snapB && snapA.type === 'snapshot' && snapB.type === 'snapshot' && snapA.data.feed.brokerName === snapB.data.feed.brokerName).toBe(true);
  });
});
