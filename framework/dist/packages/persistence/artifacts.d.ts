import type { Json } from '../protocol/json.js';
import { Journal, type JournalEvent } from './journal.js';
export declare function committedArtifacts(events: JournalEvent[]): Record<string, Json>[];
export declare function verifyArtifacts(directory: string, events: JournalEvent[]): Record<string, Json>[];
export declare function commitArtifact(journal: Journal, attemptId: string, metadata: Record<string, Json>): {
    artifactId: string;
    sha256: string;
    bytes: number;
    mediaType: string | number | boolean | Json[] | {
        [key: string]: Json;
    };
};
