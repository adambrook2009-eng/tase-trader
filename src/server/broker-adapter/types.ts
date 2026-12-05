/**
 * BrokerAdapter: the seam between the OMS and an Exchange Member (חבר בורסה).
 * The OMS only ever talks to this interface; swapping the simulator for a bank/broker API
 * requires no change to order lifecycle, risk or portfolio code.
 */
import type { BrokerMode, Fill, Order } from '../../shared/types';

export type ExecutionReport =
  | { kind: 'ACCEPTED'; orderId: string; status: 'PENDING' | 'WORKING' | 'HALTED'; reason?: string; ts: number }
  | { kind: 'STATUS'; orderId: string; status: 'PENDING' | 'WORKING' | 'HALTED'; reason?: string; ts: number }
  | { kind: 'FILL'; orderId: string; fill: Fill; ts: number }
  /** Order amended by the exchange, e.g. TASE converts a MKT remainder into a LMT at the last price */
  | { kind: 'REPLACED'; orderId: string; type: 'LIMIT'; limitPrice: number; reason: string; ts: number }
  | { kind: 'CANCELLED'; orderId: string; reason: string; ts: number }
  | { kind: 'REJECTED'; orderId: string; reason: string; ts: number };

export interface BrokerAdapter {
  readonly mode: BrokerMode;
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** Route an order that already passed pre-trade risk. Results arrive as execution reports. */
  submitOrder(order: Order): void;
  cancelOrder(orderId: string): void;
  onExecutionReport(listener: (report: ExecutionReport) => void): () => void;
}
