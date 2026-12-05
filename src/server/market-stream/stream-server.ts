/**
 * WebSocket streaming service (/ws). Thin Node transport over the shared session protocol.
 */
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage, Snapshot } from '../../shared/types';
import { buildSnapshot, handleRawMessage, subscribeBroadcasts, type SessionDeps } from './protocol';

export { parseClientMessage, parseOrderRequest, ProtocolError } from './protocol';
export type StreamServerDeps = SessionDeps;

const MAX_BUFFERED_BYTES = 1_000_000;

export class StreamServer {
  private readonly wss: WebSocketServer;
  private readonly alive = new WeakMap<WebSocket, boolean>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly unsubscribe: () => void;

  constructor(server: Server, private readonly deps: SessionDeps) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws) => this.onConnection(ws));
    this.unsubscribe = subscribeBroadcasts(deps, (msg, droppable) => this.broadcast(msg, droppable));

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
    return buildSnapshot(this.deps);
  }

  private onConnection(ws: WebSocket): void {
    this.alive.set(ws, true);
    ws.on('pong', () => this.alive.set(ws, true));
    ws.on('message', (data) => this.send(ws, handleRawMessage(this.deps, data.toString())));
    this.send(ws, { type: 'snapshot', data: this.buildSnapshot() });
  }

  private send(ws: WebSocket, msg: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private broadcast(msg: ServerMessage, droppable: boolean): void {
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
    this.unsubscribe();
    for (const ws of this.wss.clients) ws.terminate();
    return new Promise((resolve) => this.wss.close(() => resolve()));
  }
}
