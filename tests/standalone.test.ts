/**
 * The GitHub Pages build runs the engine in the browser through LocalSocket.
 * Verify it speaks the same protocol as the WebSocket server.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { Order, ServerMessage } from '../src/shared/types';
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

  it('shares one engine across reconnects', async () => {
    const a = await open();
    const b = await open();
    await until(() => a.inbox.some((m) => m.type === 'snapshot') && b.inbox.some((m) => m.type === 'snapshot'));
    const snapA = a.inbox.find((m) => m.type === 'snapshot');
    const snapB = b.inbox.find((m) => m.type === 'snapshot');
    expect(snapA && snapB && snapA.type === 'snapshot' && snapB.type === 'snapshot' && snapA.data.feed.brokerName === snapB.data.feed.brokerName).toBe(true);
  });
});
