import type { Readable, Writable } from 'node:stream';
import { ProtocolSession } from '../protocol/session.js';
import type { Json } from '../protocol/json.js';
import { NodeChannel } from './channel.js';
type Payload = Record<string, Json>;
export declare class Cancelled extends Error {
    constructor();
}
/** A worker-side proxy only. It never chooses identities, retries effects or persists receipts. */
export declare class WorkerClient {
    #private;
    readonly session: ProtocolSession;
    readonly channel: NodeChannel;
    constructor(session: ProtocolSession, input: Readable, output: Writable);
    get signal(): AbortSignal;
    start(features?: readonly string[], requiredFeatures?: readonly string[]): Promise<Payload>;
    service(serviceHandle: string, input: Json, effectId?: string): Promise<Payload>;
    artifact(metadata: {
        path: string;
        sha256: string;
        bytes: number;
        mediaType: string;
    }): Promise<Payload>;
    progress(completed: number, total: number): Promise<void>;
    result(output: Json, artifacts?: Payload[]): Promise<void>;
    cancelled(reason?: string): Promise<void>;
    error(error: unknown): Promise<void>;
    close(): void;
}
export {};
