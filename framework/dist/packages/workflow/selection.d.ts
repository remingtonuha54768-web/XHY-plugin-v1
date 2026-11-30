import { type Json } from '../protocol/json.js';
import type { JournalEvent } from '../persistence/journal.js';
import { type WorkflowNode } from './definition.js';
/** Selection is data-only. Any probe is an explicit supervised predecessor, never manifest code. */
export declare function selectionRecord(node: WorkflowNode, properties: Record<string, Json>): Record<string, Json>;
export declare function readSelection(node: WorkflowNode, events: JournalEvent[]): {
    target: import("./definition.js").WorkflowTarget;
    record?: undefined;
} | {
    target: null;
    record?: undefined;
} | {
    target: import("./definition.js").WorkflowTarget | null;
    record: Record<string, Json>;
};
