import type { Context } from '@deepseek-ai/cordis';
import { ModuleStore } from './store.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        moduleRegistry: ModuleStore;
    }
}
export declare function apply(ctx: Context, config: {
    store: string;
}): void;
