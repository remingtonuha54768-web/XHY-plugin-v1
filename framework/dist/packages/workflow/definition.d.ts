import { type Json } from '../protocol/json.js';
import { ModuleStore } from '../registry/store.js';
import { type Profile } from '../composition/profile.js';
import type { RuntimePin } from '../registry/runtime.js';
import type { Manifest } from '../registry/types.js';
import { type ExecutionIdentity, type BoundService } from '../services/contracts.js';
import { type Simulation } from '../runtime/simulation-contract.js';
export type MappingValue = {
    literal: Json;
} | {
    input: string;
} | {
    node: string;
    path: string;
};
export type Mapping = Record<string, MappingValue>;
export interface WorkflowDefinition {
    schemaVersion: 1;
    id: string;
    maxParallel: number;
    failurePolicy: 'continueIndependent' | 'failFast';
    inputSchema: Record<string, Json>;
    outputSchema: Record<string, Json>;
    nodes: {
        id: string;
        select: {
            module: string;
            operation: string;
        } | {
            interface: string;
        } | {
            extension: string;
            properties: Mapping;
            mode: 'required' | 'observe';
        };
        needs: string[];
        inputs: Mapping;
    }[];
    outputs: Mapping;
}
export interface WorkflowTarget {
    module: string;
    version: string;
    operation: string;
    packageDigest: string;
    recordDigest: string;
    inputSchema: Record<string, Json>;
    outputSchema: Record<string, Json>;
    config: Record<string, Json>;
    runtime: RuntimePin;
    limits: Manifest['limits'];
    identity?: ExecutionIdentity;
    services?: BoundService[];
}
export interface WorkflowNode {
    id: string;
    needs: string[];
    inputs: Mapping;
    mode: 'required' | 'observe';
    inputSchema: Record<string, Json>;
    outputSchema: Record<string, Json>;
    target: WorkflowTarget | null;
    simulation?: Simulation;
    extension?: {
        name: string;
        properties: Mapping;
        candidates: {
            target: WorkflowTarget;
            priority: number;
            match: Record<string, Json>;
        }[];
    };
}
export declare const nodeTargets: (node: WorkflowNode) => WorkflowTarget[];
/** Explicit local test authority only. Bind once at prepare, never from worker output or an edited input file. */
export declare function bindSimulations(nodes: WorkflowNode[], value: Json): void;
export declare const MAX_VALUE_BYTES: number;
export declare function bounded(value: Json): Json;
export declare function pointer(value: Json, at: string): Json;
export declare function checkMapping(mapping: Mapping, target: Record<string, Json>, input: Json, nodes: WorkflowNode[], allowedNodes: Set<string>): void;
export declare function mapValues(mapping: Mapping, input: Json, output: (nodeId: string) => Json): Record<string, Json>;
export declare function compileWorkflow(store: ModuleStore, profile: {
    profile: Profile;
    bundles: {
        source: string;
        profile: Profile;
    }[];
}, definition: WorkflowDefinition, input: Json, identity?: ExecutionIdentity): {
    composition: {
        schemaVersion: number;
        id: string;
        hostApi: string;
        modules: {
            id: string;
            version: string;
            digest: string;
            config: Record<string, Json>;
            source: string;
            operationPolicy?: import("../composition/profile.js").OperationPolicy | undefined;
        }[];
        services: Record<string, import("../composition/profile.js").Binding>;
        platformServices: Record<string, import("../services/contracts.js").ServiceBinding>;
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
    nodes: WorkflowNode[];
    order: string[];
};
