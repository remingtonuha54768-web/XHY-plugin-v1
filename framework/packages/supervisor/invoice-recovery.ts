import { digest, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { unresolvedEffects } from '../persistence/effects.js';
import type { Journal } from '../persistence/journal.js';
import { identityKey, type AssociationIdentity } from '../services/contracts.js';
import { invoiceEffectId, invoiceReadProvider, invoiceScope, isInvoiceMark, recordInvoiceVerification,
  validateInvoiceTarget, verifyInvoiceTargets, type InvoiceTarget } from '../services/invoice-mark.js';
import { loadAssociationSession } from '../services/xhy-admin.js';
import type { TaskPlan } from './types.js';

/** Query only the frozen read contract for an authorized effect. Neither a worker nor a write service is started. */
export async function reconcileInvoiceWrite(plan: TaskPlan, journal: Journal) {
  if (!plan.invoiceWrite) return 0;
  if (!isInvoiceMark(plan.module, plan.operation)) fail('versionMismatch', '开票核验不属于原操作。');
  const scope = invoiceScope(plan.input, plan.identity);
  const identity: AssociationIdentity = { kind: 'association', ...scope };
  const provider = invoiceReadProvider(plan.invoiceWrite, plan.services ?? []);

  const effect = unresolvedEffects(journal.events).find(receipt => receipt.effectId === invoiceEffectId);
  if (!effect) return 0;
  const prepared = journal.events.find(event => event.type === 'effect.prepared' &&
    (event.payload.intent as Record<string, Json> | undefined)?.effectKey === effect.effectKey);
  const intent = prepared?.payload.intent as Record<string, Json> | undefined;
  const targets = intent?.invoiceTargets as unknown as InvoiceTarget[];
  if (!intent || intent.taskId !== plan.taskId || intent.effectId !== invoiceEffectId || intent.providerId !== provider.id ||
      intent.contractDigest !== digest(plan.invoiceWrite.contract) || intent.identityDigest !== identityKey(identity) ||
      intent.path !== plan.invoiceWrite.contract.write.path || intent.method !== plan.invoiceWrite.contract.write.method ||
      !validateInvoiceTarget(plan.input, targets)) {
    fail('journalCorrupt', '未决开票效果与冻结契约、身份或目标不一致。', 'recovery');
  }
  const authorized = journal.events.filter(event => event.type === 'effect.authorized' && event.payload.effectKey === effect.effectKey);
  if (authorized.length > 1 || authorized.some(event => event.sequence <= prepared!.sequence ||
    event.payload.requestDigest !== intent.requestDigest || event.payload.attemptId !== intent.attemptId)) {
    fail('journalCorrupt', '开票派发授权与原意图不一致。', 'recovery');
  }
  if (!authorized.length) {
    // The broker durably records authorization before dispatch. Recovery holds the writer lock and has verified cleanup.
    const body = { effectId: effect.effectId, effectKey: effect.effectKey, outcome: 'not_sent', verification: 'not_run' };
    const receiptDigest = digest({ intent, ...body });
    if (effect.outcome === 'unknown' && effect.receiptDigest === prepared!.eventHash) {
      journal.append('effect.receipt', { receipt: { ...body, receiptDigest } });
    } else if (effect.outcome !== 'not_sent' || effect.receiptDigest !== receiptDigest) {
      fail('journalCorrupt', '无派发授权的开票效果存在不匹配的回执。', 'recovery');
    }
    journal.append('effect.closed', { effectKey: effect.effectKey, receiptDigest });
    return 0;
  }
  if (effect.outcome === 'rejected' || effect.verification === 'passed') {
    journal.append('effect.closed', { effectKey: effect.effectKey, receiptDigest: effect.receiptDigest });
    return 0;
  }
  if (effect.outcome !== 'accepted' && effect.outcome !== 'unknown') return 0;
  // A read observes the business state only. An unknown transport outcome stays unknown.
  const session = loadAssociationSession(provider, identity);
  const result = await verifyInvoiceTargets(provider, session, targets, AbortSignal.timeout(180_000));
  recordInvoiceVerification((type, payload) => journal.append(type, payload), effect, result);
  return result.readRequests;
}
