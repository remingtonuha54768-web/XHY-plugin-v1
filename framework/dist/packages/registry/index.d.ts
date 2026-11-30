import { type Json } from '../protocol/json.js';
import type { Discovery, Inspection, Limits, Manifest, Operation } from './types.js';
export declare const HOST_API = "1.0.0";
export declare function inspect(root: string): Inspection;
/** Static discovery only: neither imports entry points nor resolves arbitrary executable hooks. */
export declare function discover(root: string): Discovery[];
export declare function assertPinned(module: Inspection): void;
export declare function validateOperation(module: Inspection, operationId: string, direction: 'input' | 'output', value: unknown): void;
export declare function validateConfig(module: Inspection, value: Json): void;
export declare function effectiveLimits(manifest: Manifest, operation: Operation): Limits;
export declare function listOperations(module: Inspection, filter?: {
    effect?: string;
    group?: string;
}): {
    module: string;
    version: string;
    totalOperations: number;
    matched: number;
    operations: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        executor: "isolated" | "legacy-isolated" | "legacy-write-isolated";
        group?: string | undefined;
        summary?: string | undefined;
        limits: Limits;
        resourceScopes: string[];
    }[];
};
export declare function operationSchema(module: Inspection, operationId: string): {
    module: string;
    version: string;
    operation: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        identityType: "association" | "deployment" | "mms" | "none" | "source-wechat" | "super" | "synthetic";
        executor: "isolated" | "legacy-isolated" | "legacy-write-isolated";
        retryPolicy: "never" | "safe-read";
        resourceScopes: string[];
        group?: string | undefined;
        summary?: string | undefined;
        limits: Limits;
    };
    inputSchema: Json;
    outputSchema: Json;
};
