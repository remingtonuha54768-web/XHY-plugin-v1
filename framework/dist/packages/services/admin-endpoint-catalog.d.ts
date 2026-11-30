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
export declare const INVOICE_WRITE_CONTRACT: {
    readonly write: {
        readonly contractId: "admin.invoice.mark-invoiced.v1";
        readonly contractVersion: "v1";
        readonly contractPath: "contracts/endpoints/admin.invoice.mark-invoiced.v1.json";
        readonly contractDigest: "d1fa9fde60c897e07188dc97813464aa377426602f7626b6d4a406e4326b12a2";
        readonly method: "form";
        readonly path: "/pay_notify/batchInvoice";
    };
    readonly read: {
        readonly contractId: "admin.invoice.orders.list.v1";
        readonly contractVersion: "v1";
        readonly contractPath: "contracts/endpoints/admin.invoice.orders.list.v1.json";
        readonly contractDigest: "2336dd62c70adbec9a52ca31ffb0227efcb6a8574ac16f110d4f568b17539abe";
        readonly method: "json";
        readonly path: "/pay_notify/orderList";
    };
    readonly verification: {
        readonly readContractId: "admin.invoice.orders.list.v1";
        readonly targetParam: "notifyIds";
        readonly lookupParam: "outTradeNo";
        readonly rowIdField: "id";
        readonly statusField: "invoiceStatus";
        readonly equals: 1;
    };
};
export declare function lookupAdminEndpointEffect(method: AdminHttpMethod, apiPath: string): AdminEndpointEffect | null;
