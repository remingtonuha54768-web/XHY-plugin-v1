import type { Context } from '@deepseek-ai/cordis';
import './services.js';
export declare const inject: string[];
export declare function apply(ctx: Context, config: {
    prefix?: string;
    failDuringInit?: boolean;
}): void;
