import type { Json } from '../protocol/json.js';
export interface Requirement {
    interface: string;
    version: string;
    optional: boolean;
    scope: 'task' | 'identity' | 'invocation';
}
export interface Provision {
    interface: string;
    operation: string;
    version?: string;
}
export interface Limits {
    timeoutMs: number;
    memoryMiB: number;
    maxProcesses: number;
    maxParallel: number;
}
export interface Operation {
    id: string;
    inputSchema: string;
    outputSchema: string;
    effect: 'none' | 'local' | 'externalRead' | 'externalWrite';
    identityType: 'none' | 'synthetic' | 'source-wechat' | 'association' | 'mms' | 'super' | 'deployment';
    resourceScopes: string[];
    retryPolicy: 'never' | 'safe-read';
    /** Defaults to isolated. legacy-* keeps credentials and remote I/O inside the original executor. */
    executor?: 'isolated' | 'legacy-isolated' | 'legacy-write-isolated';
    summary?: string;
    group?: string;
    limits?: Partial<Limits>;
}
export interface Manifest {
    manifestVersion: 1;
    id: string;
    version: string;
    hostApi: string;
    kind: 'business';
    runtime: {
        kind: 'node' | 'python';
        entry: string;
        version?: string;
    };
    provides: Provision[];
    requires: Requirement[];
    operations: Operation[];
    contributes: {
        extension: string;
        operation: string;
        priority: number;
        match: Record<string, Json>;
    }[];
    configSchema?: string;
    limits: Limits;
    tests: {
        entry: string;
    };
}
export interface Inspection {
    root: string;
    status: 'available';
    manifest: Manifest;
    digest: string;
    files: Record<string, string>;
}
export type Discovery = Inspection | {
    root: string;
    status: 'unavailable';
    error: {
        code: string;
        phase: string;
        message: string;
    };
};
