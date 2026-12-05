/**
 * Template adapter for a real Exchange Member (Israeli bank or licensed broker) API.
 *
 * To go live, implement the transport for your member firm (REST + WebSocket, or FIX 4.4):
 *   submitOrder  → NewOrderSingle / POST /orders     (map OrderType: MARKET→MKT, LIMIT→LMT, TAL→"at close")
 *   cancelOrder  → OrderCancelRequest / DELETE /orders/:id
 *   reports      → ExecutionReport stream → emit ACCEPTED / FILL / CANCELLED / REJECTED / STATUS(HALTED)
 * Keep pre-trade risk in the OMS; the member firm will apply its own checks as well.
 * Market data then comes from a licensed TASE data vendor implementing MarketDataFeed.
 */
import type { Order } from '../../shared/types';
import { TypedEmitter } from '../lib/emitter';
import type { BrokerAdapter, ExecutionReport } from './types';

export interface BrokerApiConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
  accountId: string;
}

export class BrokerApiNotImplementedError extends Error {
  constructor(what: string) {
    super(
      `BrokerApiAdapter.${what} is not implemented. Implement your Exchange Member's API in ` +
        'src/server/broker-adapter/broker-api-adapter.ts, or set BROKER_MODE=SIMULATOR.',
    );
    this.name = 'BrokerApiNotImplementedError';
  }
}

export class BrokerApiAdapter implements BrokerAdapter {
  readonly mode = 'BROKER_API' as const;
  readonly name: string;
  private readonly emitter = new TypedEmitter<{ report: [ExecutionReport] }>();

  constructor(private readonly config: BrokerApiConfig) {
    this.name = `Exchange Member API (${config.url || 'unconfigured'})`;
  }

  async connect(): Promise<void> {
    if (!this.config.url || !this.config.apiKey) {
      throw new Error('BROKER_MODE=BROKER_API requires BROKER_API_URL and BROKER_API_KEY in .env');
    }
    throw new BrokerApiNotImplementedError('connect');
  }

  async disconnect(): Promise<void> {}

  submitOrder(_order: Order): void {
    throw new BrokerApiNotImplementedError('submitOrder');
  }

  cancelOrder(_orderId: string): void {
    throw new BrokerApiNotImplementedError('cancelOrder');
  }

  onExecutionReport(listener: (report: ExecutionReport) => void): () => void {
    return this.emitter.on('report', listener);
  }
}
