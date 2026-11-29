import { type Json } from './json.js';
export declare const PROTOCOL = "xhy-bus/1";
export declare const FEATURES: readonly ['services/1', 'artifacts/1', 'effects/1'];
export declare const MAX_PENDING_REQUESTS = 16, MAX_REQUESTS = 1024;
export interface Correlation {
    runId: string;
    invocationId: string;
    attemptId: string;
}
export interface WorkerPin {
    moduleId: string;
    moduleVersion: string;
    packageDigest: string;
    runtime: {
        kind: 'node' | 'python';
        version: string;
        sha256: string;
    };
    operations: string[];
}
export type MessageType = 'hello' | 'ready' | 'invoke' | 'result' | 'progress' | 'cancel' | 'cancelled' | 'error' | 'service.request' | 'service.response' | 'service.revoked' | 'artifact.propose' | 'artifact.committed' | 'artifact.rejected';
export interface Message extends Correlation {
    protocol: typeof PROTOCOL;
    sequence: number;
    type: MessageType;
    payload: Record<string, Json>;
}
type Payload = Record<string, Json>;
/** Per-attempt transport state. Terminal results and host receipts are not durable task success. */
export declare class ProtocolSession {
    #private;
    readonly role: 'host' | 'worker';
    readonly correlation: Readonly<Correlation>;
    readonly pin: WorkerPin;
    constructor(role: 'host' | 'worker', correlation: Correlation, pin: WorkerPin, features?: readonly string[]);
    get state(): "cancelling" | "hello" | "new" | "ready" | "running" | "terminal";
    get snapshot(): {
        state: "cancelling" | "hello" | "new" | "ready" | "running" | "terminal";
        sent: number;
        received: number;
        features: string[];
        pendingRequests: number;
        effects: Payload[];
    };
    send(type: MessageType, payload: Payload): Message;
    receive(value: unknown): Message;
}
export {};
