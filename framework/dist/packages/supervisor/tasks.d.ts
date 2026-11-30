import { type Json } from '../protocol/json.js';
import type { TaskPlan } from './types.js';
import { type Simulation } from '../runtime/simulation-contract.js';
import { type ExecutionIdentity } from '../services/contracts.js';
export { frameworkRoot, frameworkDigest } from '../runtime/framework.js';
export declare function loadPlan(directory: string): TaskPlan;
export interface SubmitOptions {
    store: string;
    profile?: string;
    module: string;
    operation: string;
    input: string;
    runDir: string;
    submissionId?: string;
    simulation?: string;
    extensionReview?: string;
    identity?: string;
    retainedIdentity?: ExecutionIdentity;
    retainedSimulation?: Simulation;
    retained?: NonNullable<TaskPlan['parentWorkflow']>;
    signal?: AbortSignal;
}
export declare function submissionStatus(store: string, submissionId: string, runDir: string): {
    taskId: string;
    submissionId: string;
    runDir: string;
    acceptance: string;
    state: {
        status: string;
    };
} | {
    taskId: string;
    submissionId: string;
    runDir: string;
    acceptance: string;
    duplicate: boolean;
    state: Record<string, Json>;
} | {
    submissionId: string;
    runDir: string;
    acceptance: string;
};
type SubmissionReceipt = {
    taskId: string;
    submissionId: string;
    runDir: string;
};
export declare function submissionForError(error: unknown): SubmissionReceipt | undefined;
export declare function submitTask(options: SubmitOptions): Promise<{
    taskId: string;
    submissionId: string;
    runDir: string;
    acceptance: string;
    state: {
        status: string;
    };
} | {
    taskId: string;
    submissionId: string;
    runDir: string;
    acceptance: string;
    duplicate: boolean;
    state: Record<string, Json>;
} | {
    submissionId: string;
    taskId: `${string}-${string}-${string}-${string}-${string}`;
    runDir: string;
    acceptance: string;
    state: Record<string, Json>;
} | {
    submissionId: string;
    taskId: `${string}-${string}-${string}-${string}-${string}`;
    runDir: string;
    acceptance: string;
    startup: string;
    state: Record<string, Json>;
}>;
export declare function taskStatus(runDir: string): Record<string, Json>;
export declare function cancelTask(runDir: string): Promise<Record<string, Json>>;
