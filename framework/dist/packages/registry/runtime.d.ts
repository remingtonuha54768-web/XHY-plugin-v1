import type { Manifest } from './types.js';
export interface RuntimePin {
    kind: 'node' | 'python';
    version: string;
    sha256: string;
    executable: string;
}
/** Probe an explicitly trusted interpreter, never a business entry point or a package install script. */
export declare function pinRuntime(runtime: Manifest['runtime'], executable?: string): RuntimePin;
export declare function verifyRuntime(pin: RuntimePin): void;
