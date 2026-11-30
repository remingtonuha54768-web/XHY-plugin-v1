import { type Json } from '../protocol/json.js';
import type { Manifest, Operation, Requirement } from '../registry/types.js';
export interface SyntheticIdentity {
    kind: 'synthetic';
    tenantId: string;
    subjectId: string;
}
export interface AssociationIdentity {
    kind: 'association';
    shId: string;
    branchId?: string;
    adminId?: string;
}
export interface SuperIdentity {
    kind: 'super';
    shId?: string;
    scope?: 'website' | 'field-pool' | 'all';
}
export type ExecutionIdentity = SyntheticIdentity | AssociationIdentity | SuperIdentity;
export interface SyntheticProvider {
    id: string;
    kind: 'synthetic-read';
    directory: string;
    serviceId: string;
    instanceId: string;
    frameworkDigest: string;
}
export interface XhyAdminProvider {
    id: string;
    kind: 'xhy-admin';
    origin: 'https://www.shanghuiyi.com';
    sessionDir: string;
    protectScript: string;
    allowedUploadDirs?: string[];
    frameworkDigest: string;
    timeoutMs?: number;
}
export interface XhySuperProvider {
    id: string;
    kind: 'xhy-super';
    origin: 'https://www.shanghuiyi.com';
    credentialFile: string;
    protectScript: string;
    consoleVersion?: string;
    chamberSessionDir?: string;
    deployOrigin?: 'https://wd.xiehuiyi.com';
    deployPasswordFile?: string;
    allowedUploadDirs?: string[];
    frameworkDigest: string;
    timeoutMs?: number;
}
export type PlatformProvider = SyntheticProvider | XhyAdminProvider | XhySuperProvider;
export type ServiceEffect = 'none' | 'externalRead' | 'externalWrite';
export interface ServiceBinding {
    provider: PlatformProvider;
    interface: string;
    operation: string;
    effect: ServiceEffect;
    serviceVersion: string;
    source: string;
}
export interface BoundService extends ServiceBinding {
    scope: Requirement['scope'];
}
export declare const serviceContracts: {
    'synthetic.identity/v1': {
        providerKind: 'synthetic-read';
        operation: string;
        effect: 'none';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
    'synthetic.request/v1': {
        providerKind: 'synthetic-read';
        operation: string;
        effect: 'externalRead';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
    'xhy.identity/v1': {
        providerKind: 'xhy-admin';
        operation: string;
        effect: 'none';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
    'xhy.admin.read/v1': {
        providerKind: 'xhy-admin';
        operation: string;
        effect: 'externalRead';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
    'xhy.admin.write/v1': {
        providerKind: 'xhy-admin';
        operation: string;
        effect: 'externalWrite';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            oneOf: {
                type: string;
                additionalProperties: boolean;
                required: string[];
                properties: Record<string, Json>;
            }[];
        };
    };
    'xhy.admin.upload/v1': {
        providerKind: 'xhy-admin';
        operation: string;
        effect: 'externalWrite';
        input: Record<string, Json>;
        output: Record<string, Json>;
    };
    'xhy.admin.ledger/v1': {
        providerKind: 'xhy-admin';
        operation: string;
        effect: 'none';
        input: Record<string, Json>;
        output: Record<string, Json>;
    };
    'xhy.super.read/v1': {
        providerKind: 'xhy-super';
        operation: string;
        effect: 'externalRead';
        input: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
    'xhy.super.write/v1': {
        providerKind: 'xhy-super';
        operation: string;
        effect: 'externalWrite';
        input: Record<string, Json>;
        output: {
            type: string;
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, Json>;
        };
    };
};
export declare function checkIdentity(value: unknown): ExecutionIdentity;
export declare function checkProvider(value: unknown): PlatformProvider;
export declare function validateServiceValue(key: string, direction: 'input' | 'output', value: Json): void;
export declare function checkBinding(binding: ServiceBinding): void;
export declare function executionServices(manifest: Manifest, operation: Operation, platforms: Record<string, ServiceBinding>, identity?: ExecutionIdentity, businessInterfaces?: Record<string, unknown>): BoundService[];
export declare const identityKey: (identity: ExecutionIdentity) => string;
