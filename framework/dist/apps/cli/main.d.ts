#!/usr/bin/env node
export declare function main(argv: string[]): Promise<import("../../packages/registry/types.js").Discovery[] | ({
    id: string;
    version: string;
    recordDigest: string;
    enabled: boolean;
    state: 'installed' | 'removed';
    status: 'removed';
} | {
    id: string;
    version: string;
    recordDigest: string;
    enabled: boolean;
    state: 'installed' | 'removed';
    status: "available" | "disabled";
    packageDigest: string;
    runtime: import("../../packages/registry/runtime.js").RuntimePin;
} | {
    id: string;
    version: string;
    recordDigest: string;
    enabled: boolean;
    state: 'installed' | 'removed';
    status: 'unavailable';
    error: {
        code: string;
        phase: string;
        message: string;
    };
})[] | import("../../packages/registry/types.js").Inspection | import("../../packages/registry/store.js").Installation | Record<string, import("../../packages/protocol/json.js").Json> | import("../../packages/registry/store.js").RegistryReference | import("../../packages/registry/storage.js").StoreHeader | {
    module: string;
    version: string;
    totalOperations: number;
    matched: number;
    operations: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        executor: "isolated" | "legacy-isolated" | "legacy-write-isolated";
        group?: string | undefined;
        summary?: string | undefined;
        limits: import("../../packages/registry/types.js").Limits;
        resourceScopes: string[];
    }[];
} | {
    module: string;
    version: string;
    operation: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        identityType: "association" | "deployment" | "mms" | "none" | "source-wechat" | "super" | "synthetic";
        executor: "isolated" | "legacy-isolated" | "legacy-write-isolated";
        retryPolicy: "never" | "safe-read";
        resourceScopes: string[];
        group?: string | undefined;
        summary?: string | undefined;
        limits: import("../../packages/registry/types.js").Limits;
    };
    inputSchema: import("../../packages/protocol/json.js").Json;
    outputSchema: import("../../packages/protocol/json.js").Json;
} | {
    schemaVersion: number;
    id: string;
    hostApi: string;
    modules: {
        id: string;
        version: string;
        digest: string;
        config: Record<string, import("../../packages/protocol/json.js").Json>;
        source: string;
        operationPolicy?: import("../../packages/composition/profile.js").OperationPolicy | undefined;
    }[];
    services: Record<string, import("../../packages/composition/profile.js").Binding>;
    platformServices: Record<string, import("../../packages/services/contracts.js").ServiceBinding>;
    edges: {
        from: string;
        to: string;
        interface: string;
        scope: string;
        optional: boolean;
    }[];
    order: string[];
    missingOptional: {
        module: string;
        interface: string;
    }[];
    digest: string;
} | {
    status: string;
    token: string;
} | {
    storeId: string;
    revision: number;
    installed: number;
    activeReferences: number;
    lock: {
        locked: false;
    } | {
        schemaVersion: 1;
        storeId: string;
        token: string;
        pid: number;
        host: string;
        ticks?: string;
        locked: true;
        process: "alive" | "dead" | "unknown";
    };
} | {
    reference: import("../../packages/registry/store.js").RegistryReference;
    installations: import("../../packages/registry/store.js").Installation[];
} | {
    status: string;
    ownerId: string;
} | {
    id: string;
    version: string;
    recordDigest: string;
    status: string;
} | {
    id: string;
    version: string;
    packageDigest: string;
    extraEndpointsDigest: string | null;
    status: string;
    runtime: "node" | "python";
    requires: import("../../packages/registry/types.js").Requirement[];
    operations: {
        id: string;
        effect: "externalRead" | "externalWrite" | "local" | "none";
        identityType: "association" | "deployment" | "mms" | "none" | "source-wechat" | "super" | "synthetic";
    }[];
    endpoints: {
        method: import("../../packages/services/admin-endpoint-catalog.js").AdminHttpMethod;
        path: string;
        effect: 'read' | 'write';
    }[];
} | {
    schemaVersion: 1;
    kind: 'local-extension-review';
    trust: {
        id: string;
        version: string;
        packageDigest: string;
        extraEndpointsDigest: string | null;
    } & {
        approvedAt: string;
    };
    reviewDigest: string;
    status: string;
} | {
    submissionId: string;
    runDir: string;
    acceptance: string;
} | {
    waitingForProvider: boolean;
    first: string;
    waitingAfterRemoval: boolean;
    released: boolean;
    second: string;
    probe: import("../../packages/testkit/services.js").Probe;
    scope: string;
    processIsolation: string;
} | {
    schemaVersion: number;
    kind: string;
    serviceId: `${string}-${string}-${string}-${string}-${string}`;
    directory: string;
} | {
    directory: string;
    serviceId: string;
    status: string;
    pid: number | null;
    ticks: string | null;
} | {
    directory: string;
    serviceId: string;
    status: string;
    instanceId: `${string}-${string}-${string}-${string}-${string}`;
} | {
    directory: string;
    serviceId: string;
    identities: number;
    effect: string;
} | {
    status: string;
    node: {
        language: "node" | "python";
        mode: import("../../packages/testkit/protocol-demo.js").FixtureMode;
        runtime: {
            kind: 'node' | 'python';
            version: string;
            sha256: string;
        };
        terminal: import("../../packages/protocol/session.js").Message | null;
        failure: import("../../packages/protocol/errors.js").WireError | null;
        serviceCalls: number;
        artifactSha256: null;
        effects: {
            [x: string]: import("../../packages/protocol/json.js").Json;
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
        mode: import("../../packages/testkit/protocol-demo.js").FixtureMode;
        runtime: {
            kind: 'node' | 'python';
            version: string;
            sha256: string;
        };
        terminal: import("../../packages/protocol/session.js").Message | null;
        failure: import("../../packages/protocol/errors.js").WireError | null;
        serviceCalls: number;
        artifactSha256: null;
        effects: {
            [x: string]: import("../../packages/protocol/json.js").Json;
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
} | {
    taskId: `${string}-${string}-${string}-${string}-${string}`;
    directory: string;
    status: string;
    planDigest: string;
    referenceDigest: string;
    nodes: number;
    maxParallel: number;
} | import("../../packages/services/contracts.js").PlatformProvider>;
