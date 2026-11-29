import { createPlatformHost } from '../composition/host.js';
import { newProbe } from './services.js';
export const demoCatalog = ['provider-a', 'provider-b', 'consumer'].map(id => ({ id, url: new URL('./' + id + '.js', import.meta.url).href }));
export async function compositionDemo() {
    const probe = newProbe();
    const host = await createPlatformHost(demoCatalog, ctx => ctx.provide('demoProbe', probe));
    try {
        await host.load('consumer');
        const waitingForProvider = !host.ctx.get('demoConsumer');
        await host.load('provider-a');
        const first = host.ctx.get('demoConsumer').echo('hello');
        host.ctx.emit('demo/pulse');
        await host.unload('provider-a');
        const waitingAfterRemoval = !host.ctx.get('demoConsumer');
        const released = probe.timers === 0 && probe.subscriptions === 0;
        await host.load('provider-b');
        const second = host.ctx.get('demoConsumer').echo('hello');
        await host.close();
        return { waitingForProvider, first, waitingAfterRemoval, released, second, probe, scope: 'synthetic-platform-composition', processIsolation: 'not-implemented' };
    }
    finally {
        await host.close();
    }
}
