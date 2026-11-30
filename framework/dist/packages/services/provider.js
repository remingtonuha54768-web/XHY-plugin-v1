import { ServiceBroker } from './broker.js';
export function apply(ctx) {
    const brokers = new Set();
    ctx.effect(() => () => { for (const broker of brokers)
        broker.revoke('平台服务停用'); brokers.clear(); });
    ctx.provide('serviceBroker', {
        create(options) { const broker = new ServiceBroker(options); brokers.add(broker); return broker; },
        release(broker) { broker.revoke(); brokers.delete(broker); },
    });
}
