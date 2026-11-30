import type net from 'node:net';
import { type Json } from '../protocol/json.js';
export declare function configureIdentities(directory: string, input: string): {
    directory: string;
    serviceId: string;
    identities: number;
    effect: string;
};
export declare function serviceProvider(directory: string, id: string): import("../services/contracts.js").PlatformProvider;
export declare function scopedRead(directory: string, instanceId: string, payload: Record<string, Json>, socket: net.Socket): Promise<{
    tenantId: string;
    subjectId: string;
} | {
    tenantId: string;
    subjectId: string;
    key: string;
    value: string;
} | null>;
