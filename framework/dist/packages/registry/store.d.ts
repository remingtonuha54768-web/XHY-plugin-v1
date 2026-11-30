import { compileProfile, type Profile } from '../composition/profile.js';
import type { Inspection } from './types.js';
import { type RuntimePin } from './runtime.js';
import type { Json } from '../protocol/json.js';
export interface ModulePin {
    id: string;
    version: string;
    recordDigest: string;
}
export interface Installation extends ModulePin {
    schemaVersion: 1;
    packageDigest: string;
    hostApi: string;
    dependencyMode: 'prepacked';
    files: Record<string, string>;
    runtime: RuntimePin;
}
interface LoadedModule {
    installation: Installation;
    inspection: Inspection;
}
interface InstallOptions {
    executable?: string;
    packageDigest?: string;
}
export interface RegistryReference {
    schemaVersion: 1;
    storeId: string;
    ownerId: string;
    kind: 'task' | 'pending';
    plan: ReturnType<typeof compileProfile>;
    pins: ModulePin[];
    referenceDigest: string;
}
/** Trusted local registry; no business imports, no lifecycle scripts, no implicit task execution. */
export declare class ModuleStore {
    #private;
    readonly root: string;
    constructor(root: string);
    initialize(ifMissing?: boolean): import("./storage.js").StoreHeader;
    status(): {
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
    };
    recoverLock(token: string): {
        status: string;
        token: string;
    };
    list(filter?: {
        id?: string;
        version?: string;
    }): ({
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
        runtime: RuntimePin;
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
    })[];
    install(source: string, options?: InstallOptions): {
        id: string;
        version: string;
        recordDigest: string;
        schemaVersion: 1;
        packageDigest: string;
        hostApi: string;
        dependencyMode: 'prepacked';
        files: Record<string, string>;
        runtime: RuntimePin;
        status: 'already-installed';
        enabled: boolean;
    } | {
        id: string;
        version: string;
        recordDigest: string;
        schemaVersion: 1;
        packageDigest: string;
        hostApi: string;
        dependencyMode: 'prepacked';
        files: Record<string, string>;
        runtime: RuntimePin;
        status: 'installed';
        enabled: boolean;
    };
    installWhenAvailable(source: string, options?: InstallOptions): Promise<{
        id: string;
        version: string;
        recordDigest: string;
        schemaVersion: 1;
        packageDigest: string;
        hostApi: string;
        dependencyMode: 'prepacked';
        files: Record<string, string>;
        runtime: RuntimePin;
        status: 'already-installed';
        enabled: boolean;
    } | {
        id: string;
        version: string;
        recordDigest: string;
        schemaVersion: 1;
        packageDigest: string;
        hostApi: string;
        dependencyMode: 'prepacked';
        files: Record<string, string>;
        runtime: RuntimePin;
        status: 'installed';
        enabled: boolean;
    }>;
    setEnabled(pin: ModulePin, enabled: boolean): {
        id: string;
        version: string;
        recordDigest: string;
        enabled: boolean;
        state: 'installed' | 'removed';
        status: string;
    };
    setEnabledWhenAvailable(pin: ModulePin, enabled: boolean): Promise<{
        id: string;
        version: string;
        recordDigest: string;
        enabled: boolean;
        state: 'installed' | 'removed';
        status: string;
    }>;
    resolve(pin: ModulePin): Installation;
    explain(profile: Profile, bundles?: {
        source: string;
        profile: Profile;
    }[], override?: Profile): {
        schemaVersion: number;
        id: string;
        hostApi: string;
        modules: {
            id: string;
            version: string;
            digest: string;
            config: Record<string, Json>;
            source: string;
            operationPolicy?: import("../composition/profile.js").OperationPolicy | undefined;
        }[];
        services: Record<string, import("../composition/profile.js").Binding>;
        platformServices: Record<string, import("../services/contracts.js").ServiceBinding>;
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
    };
    pinProfile(profile: Profile, owner: string, kind: 'task' | 'pending', bundles?: {
        source: string;
        profile: Profile;
    }[], override?: Profile): RegistryReference;
    prepareProfile(profile: Profile, bundles?: {
        source: string;
        profile: Profile;
    }[], override?: Profile): {
        plan: {
            schemaVersion: number;
            id: string;
            hostApi: string;
            modules: {
                id: string;
                version: string;
                digest: string;
                config: Record<string, Json>;
                source: string;
                operationPolicy?: import("../composition/profile.js").OperationPolicy | undefined;
            }[];
            services: Record<string, import("../composition/profile.js").Binding>;
            platformServices: Record<string, import("../services/contracts.js").ServiceBinding>;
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
        };
        modules: ReadonlyMap<string, LoadedModule>;
        pin: (owner: string, kind: 'task' | 'pending') => RegistryReference;
    };
    resolveReference(owner: string): {
        reference: RegistryReference;
        installations: Installation[];
    };
    releaseReference(owner: string, expected: string): {
        status: string;
        ownerId: string;
    };
    /** Platform-only retention: derive exact pins from an existing task, including disabled versions. */
    retainPending(taskOwner: string, pendingOwner: string): RegistryReference;
    /** Workflow nodes inherit the frozen composition, never resolve the current enabled versions again. */
    retainTask(taskOwner: string, childOwner: string, expectedReference: string): RegistryReference;
    /** Read-only lifecycle status; inactive pins still have immutable reference metadata and a retirement proof. */
    pendingReferenceStatus(owner: string): {
        ownerId: string;
        active: boolean;
        referenceDigest: string;
        retirement: Record<string, Json> | null;
    };
    /** Platform-only transition. Re-read the live journal and scope evidence; caller strings alone never authorize release. */
    retirePending(request: {
        runDir: string;
        taskId: string;
        planDigest: string;
        effectKey: string;
        referenceDigest: string;
        preparedHash: string;
    }): {
        ownerId: string;
        referenceDigest: string;
        status: string;
        proofDigest: string;
    };
    remove(pin: ModulePin): {
        id: string;
        version: string;
        recordDigest: string;
        status: string;
    } | {
        id: string;
        version: string;
        recordDigest: string;
        status: string;
        cleanup: string;
    } | {
        id: string;
        version: string;
        recordDigest: string;
        status: string;
        quarantine: string | null;
        cleanup: string;
    };
}
export {};
