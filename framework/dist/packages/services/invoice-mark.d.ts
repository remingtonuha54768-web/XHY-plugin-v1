import { type Json } from '../protocol/json.js';
import type { Receipt } from '../persistence/effects.js';
import { type BoundService, type ExecutionIdentity, type XhyAdminProvider } from './contracts.js';
import { type AdminRequestInput, type AssociationSession } from './xhy-admin.js';
import type { WriteApprovalContext, WriteApprovalRef } from './write-approvals.js';
export declare const invoiceWriteContract: {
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
export declare const invoiceMarkPath: "/pay_notify/batchInvoice";
export declare const invoiceEffectId = "invoice-mark-invoiced";
export declare const isInvoiceMark: (moduleId: string, operation: string) => boolean;
export interface InvoiceTarget {
    notifyId: string;
    outTradeNo: string;
}
export interface InvoiceSelection extends InvoiceTarget {
    invoiceStatus: -1 | 0;
}
export type InvoiceScope = Pick<AssociationSession, 'shId' | 'branchId' | 'adminId'>;
export interface InvoiceWritePlan {
    contract: typeof invoiceWriteContract;
    approval?: WriteApprovalRef;
}
export interface InvoiceWriteContext extends InvoiceWritePlan {
    submissionId: string;
    input: Json;
}
export declare function invoiceScope(input: Json, identity: ExecutionIdentity | undefined): InvoiceScope;
export declare function invoiceReadProvider(plan: InvoiceWritePlan, services: BoundService[]): XhyAdminProvider;
export declare function invoiceApprovalContext(submissionId: string, scope: InvoiceScope, input: Json): WriteApprovalContext;
export declare function invoiceRequestParams(scope: InvoiceScope, orders: readonly InvoiceTarget[]): {
    shId: string;
    notifyIds: string;
};
export declare function invoiceApprovalTarget(scope: InvoiceScope, orders: readonly InvoiceSelection[]): {
    canonicalParamsDigest: string;
    targetDigest: string;
};
export declare function validateInvoiceTarget(input: Json, targets: readonly InvoiceTarget[]): boolean;
export declare function lookupInvoiceStatus(provider: XhyAdminProvider, session: AssociationSession, order: InvoiceTarget, signal: AbortSignal): Promise<number | null>;
export declare function checkInvoiceMark(provider: XhyAdminProvider, session: AssociationSession, request: AdminRequestInput, write: InvoiceWriteContext, signal: AbortSignal): Promise<InvoiceSelection[]>;
export declare function verifyInvoiceTargets(provider: XhyAdminProvider, session: AssociationSession, targets: readonly InvoiceTarget[], signal: AbortSignal): Promise<{
    orders: {
        notifyId: string;
        outTradeNo: string;
        invoiceStatus: number | null;
        verified: boolean;
    }[];
    verification: "failed" | "inconclusive" | "not_run" | "passed";
    readRequests: number;
}>;
export declare function recordInvoiceVerification(record: (type: string, payload: Record<string, Json>) => void, previous: Receipt, result: Awaited<ReturnType<typeof verifyInvoiceTargets>>): string;
