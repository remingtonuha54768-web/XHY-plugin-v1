export type AdminHttpMethod = 'get' | 'form' | 'json';
export type AdminEndpointEffect = 'read' | 'write';
export declare const ADMIN_EXACT_ENDPOINTS: ReadonlyMap<string, AdminEndpointEffect>;
export interface AdminPatternEndpoint {
    readonly method: AdminHttpMethod;
    readonly pattern: string;
    readonly regex: RegExp;
    readonly effect: AdminEndpointEffect;
}
export declare const ADMIN_PATTERN_ENDPOINTS: readonly AdminPatternEndpoint[];
export declare function lookupAdminEndpointEffect(method: AdminHttpMethod, apiPath: string): AdminEndpointEffect | null;
