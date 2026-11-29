export type ErrorCode = 'inputInvalid' | 'manifestInvalid' | 'dependencyUnavailable' | 'dependencyConflict' | 'protocolMismatch' | 'protocolViolation' | 'artifactInvalid' | 'versionMismatch' | 'storeBusy' | 'storeCorrupt' | 'storageUnavailable' | 'moduleInUse' | 'referenceReleased' | 'effectUnknown' | 'workerCrashed' | 'deadlineExceeded' | 'resourceExceeded' | 'isolationUnavailable' | 'identityDenied' | 'journalCorrupt';
export interface WireError {
    code: ErrorCode;
    phase: string;
    message: string;
}
/** Unknown exceptions are never copied onto the wire. Caller-supplied FrameworkError text must be public. */
export declare function publicError(error: unknown): WireError;
export declare class FrameworkError extends Error {
    readonly code: ErrorCode;
    readonly phase: string;
    constructor(code: ErrorCode, message: string, phase?: string);
}
export declare function fail(code: ErrorCode, message: string, phase?: string): never;
export declare function diagnostic(error: unknown): {
    code: string;
    phase: string;
    message: string;
};
