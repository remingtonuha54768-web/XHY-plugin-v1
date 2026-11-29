import { type Json } from '../protocol/json.js';
import type { ServiceBroker, BrokerOptions } from '../services/broker.js';
export declare function runTask(directory: string, serviceFactory: {
    create(options: BrokerOptions): ServiceBroker;
    release(broker: ServiceBroker): void;
}): Promise<Record<string, Json>>;
