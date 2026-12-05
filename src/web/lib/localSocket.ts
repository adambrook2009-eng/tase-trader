/**
 * Standalone mode (GitHub Pages): runs the full trading engine — schedule, simulator, simulated
 * broker, OMS, portfolio & tax — inside the browser and exposes it through a WebSocket-like object
 * speaking the exact same protocol as the Node server.
 */
import { createEngine, type Engine } from '../../server/engine';
import { DEFAULT_CIRCUIT_BREAKER } from '../../server/market-stream/circuit-breaker';
import { buildSnapshot, handleRawMessage, subscribeBroadcasts } from '../../server/market-stream/protocol';
import { DEFAULT_RISK_LIMITS } from '../../server/oms/risk';
import type { ServerMessage } from '../../shared/types';
import type { SocketLike } from './useTaseStream';

let engine: Engine | null = null;

function getEngine(): Engine {
  if (!engine) {
    engine = createEngine(
      {
        timezone: 'Asia/Jerusalem',
        brokerMode: 'SIMULATOR',
        marketDataProvider: 'NONE',
        brokerApi: { url: '', apiKey: '', apiSecret: '', accountId: '' },
        sim: {
          clockMode: 'AUTO',
          replaySpeed: 30,
          replayStartTime: '09:20',
          tickMs: 500,
          shockRatePerHour: 0.02,
          seed: Math.floor(Math.random() * 2 ** 31),
        },
        startingCash: 250_000,
        risk: DEFAULT_RISK_LIMITS,
        fees: { rateBps: 10, minFee: 5 },
        tax: { rate: 0.25, cpiSeries: null },
        circuitBreaker: DEFAULT_CIRCUIT_BREAKER,
        calendarOverrides: [],
      },
      { brokerName: 'In-browser TASE simulator (standalone demo)' },
    );
    engine.feed.start();
  }
  return engine;
}

export class LocalSocket implements SocketLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor() {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      const { session } = getEngine();
      this.readyState = 1;
      this.onopen?.();
      this.emit({ type: 'snapshot', data: buildSnapshot(session) });
      this.unsubscribe = subscribeBroadcasts(session, (msg) => this.emit(msg));
    }, 0);
  }

  send(raw: string): void {
    const response = handleRawMessage(getEngine().session, raw);
    setTimeout(() => this.emit(response), 0);
  }

  close(): void {
    this.readyState = 3;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.onclose?.();
  }

  private emit(msg: ServerMessage): void {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(msg) });
  }
}
