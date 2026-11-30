import { ModuleStore } from './store.js';
export function apply(ctx, config) {
    ctx.provide('moduleRegistry', new ModuleStore(config.store));
}
