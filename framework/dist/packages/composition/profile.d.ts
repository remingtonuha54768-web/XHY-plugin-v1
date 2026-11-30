import { type Json } from '../protocol/json.js';
import type { Discovery, Inspection, Operation } from '../registry/types.js';
import { type PlatformProvider, type ServiceBinding } from '../services/contracts.js';
export interface OperationPolicy {
    allowEffects?: Operation['effect'][];
    allowOperations?: string[];
    denyOperations?: string[];
}
interface Selection extends OperationPolicy {
    id: string;
    version: string;
    digest?: string;
    enabled?: boolean;
    config: Record<string, Json>;
}
export interface Profile {
    schemaVersion: 1;
    id: string;
    bundles?: string[];
    modules: Selection[];
    bindings: Record<string, string>;
    platformProviders?: PlatformProvider[];
}
export interface Binding {
    module: string;
    version: string;
    digest: string;
    operation: string;
    serviceVersion: string;
    source: string;
}
export declare function assertOperationAllowed(policy: OperationPolicy | undefined, operation: Pick<Operation, 'id' | 'effect'>): void;
export declare function readProfile(file: string): {
    profile: Profile;
    bundles: {
        source: string;
        profile: Profile;
    }[];
};
export declare function compileProfile(profile: Profile, discovered: Discovery[] | ((id: string, version: string) => Inspection | undefined), bundles?: {
    source: string;
    profile: Profile;
}[], override?: Profile): {
    schemaVersion: number;
    id: string;
    hostApi: string;
    modules: {
        id: string;
        version: string;
        digest: string;
        config: Record<string, Json>;
        source: string;
        operationPolicy?: OperationPolicy | undefined;
    }[];
    services: Record<string, Binding>;
    platformServices: Record<string, ServiceBinding>;
    edges: {
        from: string;
        to: string;
        interface: string;
        scope: string;
        optional: boolean;
    }[];
    order: string[];
    missingOptional: {
        module: string;
        interface: string;
    }[];
    digest: string;
};
/** The same deterministic matcher serves static discovery and frozen workflow candidates. */
export declare function matchExtension<T extends {
    priority: number;
    match: Record<string, Json>;
}>(candidates: T[], properties: Record<string, Json>): T;
export declare function selectExtension(modules: Inspection[], extension: string, properties: Record<string, Json>): {
    extension: string;
    operation: string;
    priority: number;
    match: Record<string, Json>;
    module: string;
    version: string;
    digest: string;
};
export {};
