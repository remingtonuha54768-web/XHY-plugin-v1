import { PassThrough, Writable } from 'node:stream';
import type { RuntimePin } from '../registry/runtime.js';
import type { Manifest } from '../registry/types.js';
export declare function nativeExecutable(): string;
export declare function secureDirectory(directory: string): void;
export declare function processIdentity(pid: number, ticks?: string): {
    state: string;
    ticks?: string;
};
export declare function cleanEnvironment(work: string): NodeJS.ProcessEnv;
export interface JobExit {
    type: 'exit';
    pid: number;
    guardianPid: number;
    created: boolean;
    resumed: boolean;
    exitCode: number;
    reason: string | null;
    cleanupStatus: 'verified' | 'unknown' | 'not-started';
    activeProcesses: number;
    notifications: number[];
    peakJobMemory: number;
    stdoutBytes: number;
    stderrBytes: number;
    nativeError: number;
}
export interface JobStart {
    type: 'started';
    pid: number;
    guardianPid: number;
    atomicJobAssignment: boolean;
    memoryMiB: number;
    maxProcesses: number;
    cpuRate: number;
}
export declare function startJob(options: {
    runtime: RuntimePin;
    args: string[];
    work: string;
    directory: string;
    limits: Manifest['limits'];
    leaseKey: string;
    onStart: (value: JobStart) => void;
}): {
    input: Writable;
    stdout: PassThrough;
    stderr: PassThrough;
    completion: Promise<{
        exit: JobExit | null;
        ownerExit: number | null;
    }>;
    terminate: () => void;
    guardianPid: number | undefined;
};
