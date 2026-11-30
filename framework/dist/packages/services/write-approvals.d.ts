export declare const writeApprovalEnv = "XHY_DSH_WRITE_APPROVAL";
export interface WriteApprovalContext {
    submissionId: string;
    taskInputDigest: string;
    identityDigest: string;
    contractId: string;
    contractVersion: string;
    contractDigest: string;
    method: string;
    path: string;
}
export interface WriteApprovalTarget {
    canonicalParamsDigest: string;
    targetDigest: string;
}
export interface WriteApprovalRef {
    directory: string;
    approvalId: string;
    recordDigest: string;
}
/** The trusted host calls this after receiving a human decision. The reference stays in host metadata. */
export declare function issueWriteApproval(directory: string, binding: WriteApprovalContext & WriteApprovalTarget, now?: number): WriteApprovalRef;
export declare function parseWriteApprovalRef(raw: string): WriteApprovalRef;
export declare function verifyWriteApproval(ref: WriteApprovalRef, expected: WriteApprovalContext & Partial<WriteApprovalTarget>, now?: number): string;
export declare function consumeWriteApproval(ref: WriteApprovalRef, binding: WriteApprovalContext & WriteApprovalTarget, taskId: string): void;
