import { type Json } from '../protocol/json.js';
import { acquireLease } from './lease.js';
export interface Binding {
    taskId: string;
    planDigest: string;
}
export interface JournalEvent extends Binding {
    schemaVersion: 1;
    sequence: number;
    previousHash: string;
    eventHash: string;
    type: string;
    time: string;
    payload: Record<string, Json>;
}
export declare function readJournal(directory: string, binding: Binding): {
    events: JournalEvent[];
    validBytes: number;
    tail: Buffer<ArrayBuffer>;
    bytes: number;
};
export declare function writeBytes(file: string, bytes: Buffer): void;
/** One writer, bounded hash chain. fsync precedes every acknowledgement. Snapshots are never read here. */
export declare class Journal {
    #private;
    readonly directory: string;
    readonly lease: ReturnType<typeof acquireLease>;
    readonly binding: Binding;
    events: JournalEvent[];
    constructor(directory: string, binding: Binding, recover?: boolean);
    append(type: string, payload: Record<string, Json>): JournalEvent;
    close(): void;
}
export declare function projectJournal(events: JournalEvent[]): Record<string, Json>;
