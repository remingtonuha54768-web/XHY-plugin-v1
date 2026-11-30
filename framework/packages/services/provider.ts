import type { Context } from '@deepseek-ai/cordis';
import { ServiceBroker, type BrokerOptions } from './broker.js';
declare module '@deepseek-ai/cordis' { interface Context { serviceBroker: { create(options: BrokerOptions): ServiceBroker; release(broker: ServiceBroker): void } } }
export function apply(ctx: Context) {
  const brokers = new Set<ServiceBroker>();
  ctx.effect(() => () => { for (const broker of brokers) broker.revoke('平台服务停用'); brokers.clear(); });
  ctx.provide('serviceBroker', {
    create(options) { const broker = new ServiceBroker(options); brokers.add(broker); return broker; },
    release(broker) { broker.revoke(); brokers.delete(broker); },
  });
}
