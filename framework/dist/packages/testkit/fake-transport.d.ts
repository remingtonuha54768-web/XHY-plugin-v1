import net from 'node:net';
import { type Json } from '../protocol/json.js';
import { type Simulation, type FakeRequest } from './fake-write.js';
export interface Endpoint {
    schemaVersion: 1;
    serviceId: string;
    instanceId: string;
    directory: string;
    pipe: string;
    token: string;
    pid: number;
    ticks: string;
    frameworkDigest: string;
}
export declare function receiveFrame(socket: net.Socket): Promise<Record<string, Json>>;
export declare function simulationHeader(directory: string): {
    directory: string;
    serviceId: string;
};
export declare function simulationStatus(directory: string): {
    directory: string;
    serviceId: string;
    status: string;
    pid: number | null;
    ticks: string | null;
} | {
    directory: string;
    serviceId: string;
    status: string;
    instanceId: string;
    pid: number;
    ticks: string;
    frameworkDigest: string;
};
export declare function requestSimulation(directory: string, action: 'write' | 'verify' | 'ping' | 'stop' | 'scoped-read', payload?: Record<string, Json>, expectedFramework?: string, binding?: {
    serviceId: string;
    instanceId: string;
    signal?: AbortSignal;
}): Promise<{
    [key: string]: Json;
}>;
export declare function startSimulation(directory: string): Promise<{
    directory: string;
    serviceId: string;
    status: string;
    pid: number | null;
    ticks: string | null;
} | {
    directory: string;
    serviceId: string;
    status: string;
    instanceId: `${string}-${string}-${string}-${string}-${string}`;
}>;
export declare function stopSimulation(directory: string): Promise<{
    directory: string;
    serviceId: string;
    status: string;
    pid: number | null;
    ticks: string | null;
}>;
export declare function sendSimulation(simulation: Simulation, request: FakeRequest, expectedFramework: string): Promise<{
    [key: string]: Json;
} | {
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
}>;
export declare function verifySimulation(simulation: Simulation, request: Omit<FakeRequest, 'input'>, expectedFramework: string): Promise<{
    outcome: string;
    verification: string;
    evidence: string | number | boolean | Json[] | {
        [key: string]: Json;
    } | null;
}>;
