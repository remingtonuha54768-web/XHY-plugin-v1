import { type Json } from '../protocol/json.js';
import { ModuleStore } from '../registry/store.js';
import { Journal, type JournalEvent } from './journal.js';
import { type Simulation } from '../runtime/simulation-contract.js';
export interface EffectIntent {
    schemaVersion: 1;
    effectId: string;
    effectKey: string;
    taskId: string;
    planDigest: string;
    attemptId: string;
    scopeKey: string;
    serviceId: string;
    scope: string;
    requestDigest: string;
    frameworkDigest: string;
    referenceDigest: string;
}
export interface Receipt {
    effectId: string;
    effectKey: string;
    outcome: string;
    verification: string;
    receiptDigest: string;
}
export declare function simulationScopeKey(simulation: Simulation): string;
export declare function hasPendingResource(store: string, simulation: Simulation, binding: {
    taskId: string;
    planDigest: string;
}): boolean;
export declare function effectReceipts(events: JournalEvent[]): Receipt[];
export declare function unresolvedEffects(events: JournalEvent[]): Receipt[];
export declare function effectAllowsTaskOutput(receipt: Receipt, simulation: boolean): boolean;
/** Durable send gate for the explicit local fake authority; production transport is not wired. */
export declare class EffectCoordinator {
    #private;
    readonly journal: Journal;
    readonly store: ModuleStore;
    readonly simulation: Simulation;
    readonly frameworkDigest: string;
    readonly referenceDigest: string;
    readonly root: string;
    constructor(journal: Journal, store: ModuleStore, simulation: Simulation, frameworkDigest: string, referenceDigest: string);
    get scopeKey(): string;
    execute(attemptId: string, effectId: string, input: Json): Promise<Receipt>;
    /** Verification-only recovery: this method has no send/permit creation path. */
    reconcile(cleanupConfirmed: boolean): Promise<Receipt[]>;
    /** Retire only the derived effect pin, after terminal state and cleanup are durable. The original task pin remains. */
    retireResolved(recovery?: boolean): Promise<void>;
}
