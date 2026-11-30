import { Context } from '@deepseek-ai/cordis';
import type { Json } from '../protocol/json.js';
export interface PlatformPlugin {
    readonly id: string;
    readonly url: string;
}
/** Only the host's reviewed platform catalog belongs here; business manifests never enter Loader. */
export declare function createPlatformHost(catalog: readonly PlatformPlugin[], setup?: (ctx: Context) => void): Promise<{
    ctx: Context;
    load(id: string, config?: Json): Promise<{
        id: string;
        state: import("@deepseek-ai/cordis").FiberState | undefined;
    }>;
    unload(id: string): Promise<void>;
    settle(): Promise<void>;
    state(id: string): number | undefined;
    close(): Promise<void>;
}>;
