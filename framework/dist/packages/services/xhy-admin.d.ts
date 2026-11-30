import { type Json } from '../protocol/json.js';
import { FrameworkError } from '../protocol/errors.js';
import type { AssociationIdentity, XhyAdminProvider } from './contracts.js';
import { type AdminEndpointEffect, type AdminHttpMethod } from './admin-endpoint-catalog.js';
import type { InvoiceSelection } from './invoice-mark.js';
export interface AdminCookie {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
}
export interface AssociationSession {
    schema: 1;
    shId: string;
    branchId: string;
    adminId: string;
    token: string;
    zToken: string;
    version: string;
    chamberName?: string;
    adminName?: string;
    userAgent?: string;
    cookies?: AdminCookie[];
    expired?: boolean;
    currentIdentity?: {
        branchId?: string | number;
    };
}
export interface AdminRequestInput {
    method: 'get' | 'form' | 'json';
    path: string;
    params: Record<string, Json> | Json[];
    timeoutMs?: number;
    allowedErrnos?: number[];
    invoiceSelection?: InvoiceSelection[];
}
export interface AdminCosUploadInput {
    kind: 'cos';
    filePath: string;
    typeName: string;
    contentType: string;
    fileName?: string;
    registerCosInfo?: boolean;
    timeoutMs?: number;
}
export interface AdminMultipartUploadInput {
    kind: 'multipart';
    path: string;
    fieldName: string;
    filePath: string;
    contentType: string;
    fileName?: string;
    params?: Record<string, Json>;
    timeoutMs?: number;
}
export type AdminUploadInput = AdminCosUploadInput | AdminMultipartUploadInput;
export interface AdminExecutionResult {
    status: 'accepted' | 'rejected' | 'unknown';
    output?: Record<string, Json>;
    error?: FrameworkError;
}
export interface AdminFetchResponse {
    ok: boolean;
    status: number;
    headers?: {
        get(name: string): string | null;
    };
    text(): Promise<string>;
}
export interface AdminTransportOverride {
    loadSession?: (provider: XhyAdminProvider, identity: AssociationIdentity) => AssociationSession;
    fetcher?: (url: string, init: RequestInit) => Promise<AdminFetchResponse>;
}
/** Test-only injection seam (never exposed via Profile/CLI). */
export declare function registerAdminTransport(override: AdminTransportOverride): void;
export declare function resetAdminTransport(): void;
export declare function genAdminSignStr(params: unknown): string;
export declare function signAdminParams(params: unknown, timestamp?: number, secret?: string): {
    sign: string;
    signTimeStamp: string;
};
export declare function safeAdminPath(p: string): string;
export declare function scopeAdminParams(input: Record<string, Json> | Json[], session: Pick<AssociationSession, 'shId' | 'branchId'>): Record<string, Json> | Json[];
export declare function encodeAdminParams(obj: Record<string, Json>): string;
export declare function buildAdminRequest(session: AssociationSession, method: 'get' | 'form' | 'json', apiPath: string, input: Record<string, Json> | Json[], timestamp?: number): {
    url: string;
    init: {
        method: string;
        headers: Record<string, string>;
        body: string | undefined;
        redirect: 'error';
    };
};
export declare function parseLosslessJson(text: string): Json;
export declare function redactAdminValue(value: Json, session: AssociationSession): Json;
export declare function unprotectBatch(protectScript: string, ciphers: string[]): string[];
export declare function loadAssociationSession(provider: XhyAdminProvider, identity: AssociationIdentity): AssociationSession;
export declare function assertAdminEndpointAllowed(method: AdminHttpMethod, apiPath: string, mode: AdminEndpointEffect): void;
export declare function executeAdminRequest(provider: XhyAdminProvider, session: AssociationSession, input: AdminRequestInput, signal?: AbortSignal, mode?: AdminEndpointEffect): Promise<AdminExecutionResult>;
/** Zero-dependency Tencent COS XML v5 Authorization header (parity with cos-nodejs-sdk-v5 util.getAuth). */
export declare function signCosV5(opt: {
    secretId: string;
    secretKey: string;
    method: string;
    key: string;
    headers: Record<string, string>;
    keyTime?: string;
}): string;
export declare function prevalidateAdminUpload(provider: XhyAdminProvider, session: AssociationSession, input: AdminUploadInput, workDir?: string): void;
export declare function executeAdminUpload(provider: XhyAdminProvider, session: AssociationSession, input: AdminUploadInput, signal?: AbortSignal, workDir?: string): Promise<AdminExecutionResult>;
