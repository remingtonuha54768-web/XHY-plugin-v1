import { type Json } from '../protocol/json.js';
import { FrameworkError } from '../protocol/errors.js';
import type { Correlation } from '../protocol/session.js';
import { type BoundService, type ExecutionIdentity } from './contracts.js';
import { type InvoiceWriteContext } from './invoice-mark.js';
type State = Record<string, Json>;
export interface ServiceReceipt {
    effectId: string;
    outcome: 'not_sent' | 'accepted' | 'rejected' | 'unknown';
    verification: 'not_run' | 'passed' | 'failed' | 'inconclusive';
    receiptDigest: string;
}
export interface ServiceInvokeResult {
    output?: Record<string, Json>;
    receipt?: ServiceReceipt;
    error?: FrameworkError;
}
export interface BrokerOptions {
    correlation: Correlation;
    identity: ExecutionIdentity;
    services: BoundService[];
    stateDir?: string;
    workDir?: string;
    invocationSignal?: AbortSignal;
    invoiceWrite?: InvoiceWriteContext;
    record(type: string, value: State): void;
}
/** Trusted host service. A handle is bound to all correlation fields and never selects identity from worker input. */
export declare class ServiceBroker {
    #private;
    private readonly options;
    readonly correlation: Correlation;
    readonly identity: ExecutionIdentity;
    constructor(options: BrokerOptions);
    grants(): {
        serviceHandle: string;
        interface: string;
        operation: string;
        effect: import("./contracts.js").ServiceEffect;
    }[];
    get active(): number;
    get closed(): boolean;
    revoke(reason?: string): void;
    invoke(correlation: Correlation, handle: string, requestId: string, input: Json): Promise<Record<string, Json>>;
    invokeService(correlation: Correlation, handle: string, requestId: string, input: Json, effectId?: string): Promise<ServiceInvokeResult>;
}
export {};
