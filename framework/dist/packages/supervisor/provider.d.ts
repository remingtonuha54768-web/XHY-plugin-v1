import type { Context } from '@deepseek-ai/cordis';
import { runTask } from './run.js';
import '../services/provider.js';
declare module '@deepseek-ai/cordis' {
    interface Context {
        taskSupervisor: {
            run(directory: string): ReturnType<typeof runTask>;
        };
    }
}
export declare const inject: string[];
export declare function apply(ctx: Context): void;
