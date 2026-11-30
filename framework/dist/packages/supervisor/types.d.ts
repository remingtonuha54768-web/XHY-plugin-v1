import type { Json } from '../protocol/json.js';
import type { Correlation, WorkerPin } from '../protocol/session.js';
import type { RuntimePin } from '../registry/runtime.js';
import type { Manifest } from '../registry/types.js';
import type { Simulation } from '../runtime/simulation-contract.js';
import type { ExecutionIdentity, BoundService } from '../services/contracts.js';
import type { InvoiceWritePlan } from '../services/invoice-mark.js';
import type { LocalExtensionReview } from '../registry/local-extensions.js';
export interface Bootstrap {
    correlation: Correlation;
    pin: WorkerPin;
    runtime: RuntimePin;
    packageRoot: string;
    entry: string;
    files: Record<string, string>;
}
export interface TaskPlan {
    schemaVersion: 2;
    kind: 'xhy-journal-task';
    taskId: string;
    planDigest: string;
    store: string;
    referenceDigest: string;
    module: string;
    version: string;
    operation: string;
    input: Json;
    config: Record<string, Json>;
    packageDigest: string;
    runtime: RuntimePin;
    limits: Manifest['limits'];
    frameworkDigest: string;
    submissionId: string;
    requestDigest: string;
    simulation?: Simulation;
    executionBoundary?: 'isolated' | 'legacy-isolated' | 'legacy-write-isolated';
    identity?: ExecutionIdentity;
    services?: BoundService[];
    invoiceWrite?: InvoiceWritePlan;
    localExtension?: LocalExtensionReview;
    parentWorkflow?: {
        directory: string;
        taskId: string;
        planDigest: string;
        nodeId: string;
        referenceOwner: string;
        referenceDigest: string;
    };
}
