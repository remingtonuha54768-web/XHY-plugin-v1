import { type Json } from '../protocol/json.js';
export interface StoreHeader {
    schemaVersion: 1;
    kind: 'xhy-module-store';
    storeId: string;
}
/** Wait only for failed lock acquisition. Never replay a callback that acquired the lock, or recover a lock here. */
export declare function waitForStore<T>(work: () => T, { signal, timeoutMs }?: {
    signal?: AbortSignal;
    timeoutMs?: number;
}): Promise<T>;
/** Registry paths are host-owned; reject links at every existing ancestor before writes. */
export declare function regularPath(file: string): string;
export declare function internalPath(root: string, relative: string): string;
export declare function durableWrite(file: string, value: unknown): void;
/** Retry a Windows sharing violation only while the original source and destination state still hold. */
export declare function renameStorePath(source: string, destination: string, replace?: boolean): void;
export declare function atomicWrite(file: string, value: unknown): void;
export declare function readHeader(root: string): StoreHeader;
export declare function initializeStore(root: string, ifMissing?: boolean): StoreHeader;
export declare function lockStatus(root: string): {
    locked: false;
} | {
    schemaVersion: 1;
    storeId: string;
    token: string;
    pid: number;
    host: string;
    ticks?: string;
    locked: true;
    process: "alive" | "dead" | "unknown";
};
export declare function recoverLock(root: string, token: string): {
    status: string;
    token: string;
};
export declare function withStoreLock<T>(root: string, work: () => T): T;
export declare function readSealed(file: string): Record<string, Json>;
