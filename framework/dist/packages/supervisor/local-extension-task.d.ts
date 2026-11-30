import type { Inspection, Operation } from '../registry/types.js';
import type { TaskPlan } from './types.js';
export declare function prepareTaskLocalExtension(reviewDir: string | undefined, store: string, installed: Inspection, operation: Operation): {
    review: {
        schemaVersion: 1;
        kind: 'local-extension-review';
        trust: {
            id: string;
            version: string;
            packageDigest: string;
            extraEndpointsDigest: string | null;
        } & {
            approvedAt: string;
        };
        reviewDigest: string;
    };
    endpoints: {
        schemaVersion: 1;
        endpoints: {
            method: import("../services/admin-endpoint-catalog.js").AdminHttpMethod;
            path: string;
            effect: 'read' | 'write';
        }[];
    } | null;
} | undefined;
export declare function verifyTaskLocalExtension(directory: string, plan: TaskPlan, module: Inspection, phase: 'start' | 'reconcile'): void;
