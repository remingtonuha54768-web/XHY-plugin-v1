import { type Json } from '../protocol/json.js';
import { FrameworkError } from '../protocol/errors.js';
import type { SuperIdentity, XhySuperProvider } from './contracts.js';
import { type AdminFetchResponse } from './xhy-admin.js';
export interface SuperSession {
    schema: 1;
    token: string;
    zToken: string;
    savedAt?: string;
    expired?: boolean;
}
export interface SuperRequestInput {
    apiGroup: 'superAdmin' | 'admin';
    method: 'get' | 'form' | 'json';
    path: string;
    params: Record<string, Json> | Json[];
    timeoutMs?: number;
}
export interface SuperSslDeployInput {
    apiGroup: 'sslDeploy';
    siteId: string;
    domain: string;
    yunType: string;
    certFile: string;
    keyFile: string;
    timeoutMs?: number;
}
export type SuperWriteInput = SuperRequestInput | SuperSslDeployInput;
export interface SuperExecutionResult {
    status: 'accepted' | 'rejected' | 'unknown';
    output?: Record<string, Json>;
    error?: FrameworkError;
}
export interface SuperTransportOverride {
    loadSession?: (provider: XhySuperProvider, identity: SuperIdentity) => SuperSession;
    fetcher?: (url: string, init: RequestInit) => Promise<AdminFetchResponse>;
    deployPassword?: string;
}
/** Test-only injection seam (never exposed via Profile/CLI). */
export declare function registerSuperTransport(override: SuperTransportOverride): void;
export declare function resetSuperTransport(): void;
export declare function redactSuperValue(value: Json, session: SuperSession, extraSecrets?: string[]): Json;
export declare function loadSuperSession(provider: XhySuperProvider, identity: SuperIdentity): SuperSession;
export declare function resolveSuperConsoleVersion(provider: XhySuperProvider, shId: string): string;
export declare function buildSuperRequest(provider: XhySuperProvider, session: SuperSession, identity: SuperIdentity, input: SuperRequestInput, mode: 'read' | 'write', timestamp?: number): {
    url: string;
    init: {
        method: string;
        headers: Record<string, string>;
        body: string | undefined;
        redirect: 'error';
    };
};
export declare function executeSuperRequest(provider: XhySuperProvider, session: SuperSession, identity: SuperIdentity, input: SuperRequestInput, mode: 'read' | 'write', signal?: AbortSignal): Promise<SuperExecutionResult>;
export declare function prevalidateSuperSslDeploy(provider: XhySuperProvider, identity: SuperIdentity, input: SuperSslDeployInput, workDir?: string): {
    domain: string;
    siteId: string;
    yunType: string;
    certBytes: Buffer<ArrayBufferLike>;
    keyBytes: Buffer<ArrayBufferLike>;
    certName: string;
    keyName: string;
    fingerprint: string;
    validTo: string;
    password: string;
};
export declare function executeSuperSslDeploy(provider: XhySuperProvider, session: SuperSession, identity: SuperIdentity, input: SuperSslDeployInput, signal?: AbortSignal, workDir?: string): Promise<SuperExecutionResult>;
