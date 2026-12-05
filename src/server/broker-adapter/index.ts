import type { BrokerMode } from '../../shared/types';
import type { MarketDataFeed } from '../market-stream/types';
import type { FeeModel } from '../portfolio-tax/fees';
import { BrokerApiAdapter, type BrokerApiConfig } from './broker-api-adapter';
import { SimulatedBroker } from './simulated-broker';
import type { BrokerAdapter } from './types';

export * from './types';
export { SimulatedBroker } from './simulated-broker';
export { BrokerApiAdapter } from './broker-api-adapter';

export function createBrokerAdapter(
  mode: BrokerMode,
  deps: { market: MarketDataFeed; fees: FeeModel; api: BrokerApiConfig },
): BrokerAdapter {
  if (mode === 'BROKER_API') return new BrokerApiAdapter(deps.api);
  return new SimulatedBroker(deps.market, deps.fees);
}
