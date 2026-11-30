import { type AdminHttpMethod } from '../services/admin-endpoint-catalog.js';
import type { Inspection } from './types.js';
type ExtensionPin = {
    id: string;
    version: string;
    packageDigest: string;
    extraEndpointsDigest: string | null;
};
type TrustedEntry = ExtensionPin & {
    approvedAt: string;
};
type ExtraEndpoints = {
    schemaVersion: 1;
    endpoints: {
        method: AdminHttpMethod;
        path: string;
        effect: 'read' | 'write';
    }[];
};
export declare const isLocalExtensionId: (id: string) => boolean;
declare function reviewRecord(trust: TrustedEntry): {
    schemaVersion: 1;
    kind: 'local-extension-review';
    trust: TrustedEntry;
    reviewDigest: string;
};
export type LocalExtensionReview = ReturnType<typeof reviewRecord>;
export declare function inspectLocalExtension(directory: string, endpointsFile?: string): {
    id: string;
    version: string;
    packageDigest: string;
    extraEndpointsDigest: string | null;
    status: string;
    runtime: "node" | "python";
    requires: import("./types.js").Requirement[];
    operations: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        identityType: "association" | "deployment" | "mms" | "none" | "source-wechat" | "super" | "synthetic";
    }[];
    endpoints: {
        method: AdminHttpMethod;
        path: string;
        effect: 'read' | 'write';
    }[];
};
export declare function freezeLocalExtension({ directory, endpointsFile, trustFile, out }: {
    directory: string;
    endpointsFile?: string;
    trustFile: string;
    out: string;
}): {
    schemaVersion: 1;
    kind: 'local-extension-review';
    trust: TrustedEntry;
    reviewDigest: string;
    status: string;
    directory: string;
};
export declare function readReviewedLocalExtension(directory: string, authority: {
    trustFile: string;
} | {
    frozenReview: LocalExtensionReview;
}, inspectedPackage?: Inspection): {
    review: {
        schemaVersion: 1;
        kind: 'local-extension-review';
        trust: TrustedEntry;
        reviewDigest: string;
    };
    endpoints: ExtraEndpoints | null;
};
export declare function verifyLocalExtension(directory: string, trustFile: string): {
    schemaVersion: 1;
    kind: 'local-extension-review';
    trust: TrustedEntry;
    reviewDigest: string;
    status: string;
};
export {};
