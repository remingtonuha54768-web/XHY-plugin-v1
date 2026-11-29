export type Json = null | boolean | number | string | Json[] | {
    [key: string]: Json;
};
export declare function freezeJson<T>(value: T): T;
export declare function assertJson(value: unknown): asserts value is Json;
export declare function canonicalJson(value: unknown): string;
export declare function digest(value: unknown): string;
export declare function parseJson(text: string): Json;
