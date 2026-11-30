import { type Json } from '../protocol/json.js';
/** Explicit local repair/reconciliation, never a worker restart or send retry. */
export declare function reconcileTask(runDir: string): Promise<Record<string, Json>>;
