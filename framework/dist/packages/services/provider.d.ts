import type { Context } from '@deepseek-ai/cordis';
import { ServiceBroker, type BrokerOptions } from './broker.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        serviceBroker: {
            create(options: BrokerOptions): ServiceBroker;
            release(broker: ServiceBroker): void;
        };
    }
}
export declare function apply(ctx: Context): void;
