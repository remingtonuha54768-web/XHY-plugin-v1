import { type Json } from '../protocol/json.js';
import { type WorkflowNode, type WorkflowDefinition } from './definition.js';
export interface WorkflowPlan {
    schemaVersion: 3;
    kind: 'xhy-local-workflow';
    taskId: string;
    planDigest: string;
    frameworkDigest: string;
    store: string;
    referenceDigest: string;
    definition: WorkflowDefinition;
    input: Json;
    nodes: WorkflowNode[];
    order: string[];
}
type State = Record<string, Json>;
export declare function readWorkflow(runDir: string): {
    directory: string;
    plan: WorkflowPlan;
};
export declare function prepareWorkflow(options: {
    store: string;
    profile: string;
    workflow: string;
    input: string;
    runDir: string;
    identity?: string;
    simulation?: string;
}): Promise<{
    taskId: `${string}-${string}-${string}-${string}-${string}`;
    directory: string;
    status: string;
    planDigest: string;
    referenceDigest: string;
    nodes: number;
    maxParallel: number;
}>;
export declare function workflowStatus(runDir: string): State;
export declare function cancelWorkflow(runDir: string): State;
export declare function launchWorkflow(runDir: string, mode: 'start' | 'resume'): Promise<State>;
/** Durable scheduler: each node uses the existing task launcher/Job/journal; accepted nodes are only observed, never rerun. */
export declare function runWorkflow(runDir: string, launchId: string): Promise<State>;
export {};
