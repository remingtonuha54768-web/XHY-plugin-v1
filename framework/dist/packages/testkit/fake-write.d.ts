import { type Json } from '../protocol/json.js';
import { type Simulation, type FakeRequest } from '../runtime/simulation-contract.js';
export type { Simulation, FakeRequest };
export declare function initializeSimulation(directory: string): {
    schemaVersion: number;
    kind: string;
    serviceId: `${string}-${string}-${string}-${string}-${string}`;
    directory: string;
};
export declare function checkSimulation(value: Simulation): {
    kind: 'fake-write';
    serviceId: string;
    scope: string;
    behavior: 'normal' | 'drop-response' | 'reject' | 'verification-fails';
    delayMs: number;
    transport?: 'inline' | 'process';
    processFault?: 'exit-before-write' | 'exit-after-write' | 'hold-after-write';
    pauseAt?: 'after-pending' | 'after-prepared' | 'after-authorized' | 'after-consumed' | 'after-send' | 'after-receipt' | 'before-close' | 'after-retirement-prepared' | 'after-retirement-commit';
    directory: string;
};
export declare function sendFakeWrite(simulation: Simulation, request: FakeRequest): {
    effectKey: string;
    scope: string;
    requestDigest: string;
    input: Json;
    schemaVersion: number;
    serviceId: string;
    outcome: string;
    verification: string;
    callId: `${string}-${string}-${string}-${string}-${string}`;
    recordDigest: string;
};
export declare function verifyFakeWrite(simulation: Simulation, request: Omit<FakeRequest, 'input'>): {
    outcome: string;
    verification: string;
    evidence: null;
} | {
    outcome: string;
    verification: string;
    evidence: string | number | boolean | Json[] | {
        [key: string]: Json;
    };
};
