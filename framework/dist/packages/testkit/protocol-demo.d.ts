import { type Message } from '../protocol/session.js';
import { type Json } from '../protocol/json.js';
import { type WireError } from '../protocol/errors.js';
export type FixtureMode = 'normal' | 'cancel' | 'unknown' | 'error' | 'malformed' | 'old-attempt';
/** Real stdio with fixed synthetic fixtures; NOT an ExecutionProvider or OS isolation guarantee. */
export declare function runProtocolFixture(language: 'node' | 'python', executable: string, mode?: FixtureMode): Promise<{
    language: "node" | "python";
    mode: FixtureMode;
    runtime: {
        kind: 'node' | 'python';
        version: string;
        sha256: string;
    };
    terminal: Message | null;
    failure: WireError | null;
    serviceCalls: number;
    artifactSha256: null;
    effects: {
        [x: string]: Json;
    }[];
    processExit: {
        code: number | null;
        signal: NodeJS.Signals | null;
    };
    scope: string;
    processIsolation: string;
}>;
export declare function protocolDemo(python: string): Promise<{
    status: string;
    node: {
        language: "node" | "python";
        mode: FixtureMode;
        runtime: {
            kind: 'node' | 'python';
            version: string;
            sha256: string;
        };
        terminal: Message | null;
        failure: WireError | null;
        serviceCalls: number;
        artifactSha256: null;
        effects: {
            [x: string]: Json;
        }[];
        processExit: {
            code: number | null;
            signal: NodeJS.Signals | null;
        };
        scope: string;
        processIsolation: string;
    };
    python: {
        language: "node" | "python";
        mode: FixtureMode;
        runtime: {
            kind: 'node' | 'python';
            version: string;
            sha256: string;
        };
        terminal: Message | null;
        failure: WireError | null;
        serviceCalls: number;
        artifactSha256: null;
        effects: {
            [x: string]: Json;
        }[];
        processExit: {
            code: number | null;
            signal: NodeJS.Signals | null;
        };
        scope: string;
        processIsolation: string;
    };
    scope: string;
    persistence: string;
    processIsolation: string;
}>;
