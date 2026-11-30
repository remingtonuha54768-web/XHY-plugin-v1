import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from '../protocol/json.js';
import { fail, publicError } from '../protocol/errors.js';
import { readJson } from '../registry/files.js';
import { durableWrite, regularPath } from '../registry/storage.js';
import { ModuleStore } from '../registry/store.js';
import { acquireLease } from './lease.js';
import { Journal, projectJournal } from './journal.js';
import { requireSimulationDriver } from '../runtime/simulation-contract.js';
export function simulationScopeKey(simulation) {
    return digest({ namespace: 'synthetic.write/v1', serviceId: simulation.serviceId, directory: simulation.directory.toLowerCase(), scope: simulation.scope });
}
export function hasPendingResource(store, simulation, binding) {
    const file = regularPath(path.join(store, 'effect-resources', simulationScopeKey(simulation), 'pending.json'));
    if (!fs.existsSync(file))
        return false;
    const record = readJson(file), { recordDigest, ...body } = record;
    if (recordDigest !== digest(body))
        fail('effectUnknown', '资源占用记录损坏', 'recovery');
    return record.taskId === binding.taskId && record.planDigest === binding.planDigest;
}
function eventIntent(event) { return event.payload.intent; }
export function effectReceipts(events) {
    const map = new Map();
    for (const event of events) {
        if (event.type === 'effect.prepared') {
            const intent = eventIntent(event);
            map.set(intent.effectKey, { effectId: intent.effectId, effectKey: intent.effectKey, outcome: 'unknown', verification: 'not_run', receiptDigest: event.eventHash });
        }
        if (event.type === 'effect.receipt' || event.type === 'effect.verified') {
            const receipt = event.payload.receipt;
            map.set(receipt.effectKey, receipt);
        }
    }
    return [...map.values()];
}
export function unresolvedEffects(events) {
    const closed = new Set(events.filter(e => e.type === 'effect.closed').map(e => e.payload.effectKey));
    return effectReceipts(events).filter(r => !closed.has(r.effectKey));
}
export function effectAllowsTaskOutput(receipt, simulation) {
    // Closed production effects without a business rule preserve their transport-based completion.
    return receipt.outcome === 'accepted' && (receipt.verification === 'passed' || (!simulation && receipt.verification === 'not_run'));
}
/** Durable send gate for the explicit local fake authority; production transport is not wired. */
export class EffectCoordinator {
    journal;
    store;
    simulation;
    frameworkDigest;
    referenceDigest;
    root;
    constructor(journal, store, simulation, frameworkDigest, referenceDigest) {
        this.journal = journal;
        this.store = store;
        this.simulation = simulation;
        this.frameworkDigest = frameworkDigest;
        this.referenceDigest = referenceDigest;
        requireSimulationDriver('checkSimulation')(simulation);
        this.root = regularPath(path.join(store.root, 'effect-resources'));
        fs.mkdirSync(this.root, { recursive: true });
    }
    get scopeKey() { return simulationScopeKey(this.simulation); }
    #scope() { const dir = regularPath(path.join(this.root, this.scopeKey)); fs.mkdirSync(dir, { recursive: true }); return dir; }
    #readIntent(file) {
        const record = readJson(regularPath(file)), { recordDigest, ...body } = record;
        if (digest(body) !== recordDigest)
            fail('effectUnknown', '资源意图收据损坏；保留占用', 'recovery');
        return body;
    }
    #assertIntent(a, b) {
        if (digest(a) !== digest(b))
            fail('effectUnknown', '资源/任务/调用的写入意图冲突', 'recovery');
    }
    async #phase(phase) {
        if (phase && this.simulation.pauseAt === phase) {
            this.journal.append('simulation.paused', { phase });
            // Explicit synthetic fault configuration only. Tests kill this owner at the durable boundary.
            await new Promise(() => { });
        }
    }
    #writeMarker(directory, name, body) {
        durableWrite(path.join(directory, name + '.json'), { ...body, recordDigest: digest(body) });
    }
    async execute(attemptId, effectId, input) {
        this.journal.lease.assert();
        const attempt = this.journal.events.find(e => e.type === 'attempt.started');
        if (attempt?.payload.attemptId !== attemptId)
            fail('versionMismatch', '发送调用不属于原 attempt');
        if (this.journal.events.some(e => e.type.startsWith('effect.')))
            fail('effectUnknown', '当前合成任务只允许一个稳定写入意图，不重发');
        if (attempt.payload.supervisorPid !== this.journal.lease.owner.pid || attempt.payload.supervisorTicks !== this.journal.lease.owner.ticks) {
            fail('versionMismatch', '当前持锁进程不是原执行 attempt 的监护进程，不能取得发送许可');
        }
        const intent = { schemaVersion: 1, effectId, effectKey: digest({ taskId: this.journal.binding.taskId, effectId }),
            ...this.journal.binding, attemptId, scopeKey: this.scopeKey, serviceId: this.simulation.serviceId, scope: this.simulation.scope,
            requestDigest: digest(input), frameworkDigest: this.frameworkDigest, referenceDigest: this.referenceDigest };
        const directory = this.#scope();
        const lease = acquireLease(path.join(directory, '.writer'));
        try {
            if (fs.existsSync(path.join(directory, 'pending.json')))
                fail('effectUnknown', '同一资源有未决写入；未发送新的请求');
            this.store.retainPending(intent.taskId, 'effect-' + intent.effectKey);
            this.#writeMarker(directory, 'pending', intent);
            await this.#phase('after-pending');
            this.journal.append('effect.prepared', { intent: intent });
            await this.#phase('after-prepared');
            const permitId = randomUUID();
            this.journal.append('effect.authorized', { effectKey: intent.effectKey, attemptId, permitId, requestDigest: intent.requestDigest });
            this.#writeMarker(directory, intent.effectKey + '-permit', { intent: intent, permitId });
            await this.#phase('after-authorized');
            // Consumption is persisted before transmission. Lost acknowledgement never creates another permit/send.
            this.#writeMarker(directory, intent.effectKey + '-consumed', { intent: intent, permitId });
            await this.#phase('after-consumed');
            this.journal.lease.assert();
            lease.assert();
            let sent;
            try {
                sent = await requireSimulationDriver('sendSimulation')(this.simulation, { effectKey: intent.effectKey, scope: intent.scope, requestDigest: intent.requestDigest, input }, this.frameworkDigest);
            }
            catch (error) {
                const receipt = this.#receipt(intent, 'unknown', 'not_run');
                this.journal.append('effect.receipt', { receipt: receipt, transportError: publicError(error) });
                return receipt;
            }
            await this.#phase('after-send');
            if (this.simulation.delayMs)
                await new Promise(resolve => setTimeout(resolve, this.simulation.delayMs));
            let receipt = this.#receipt(intent, this.simulation.behavior === 'drop-response' ? 'unknown' : sent.outcome, 'not_run');
            this.journal.append('effect.receipt', { receipt: receipt });
            await this.#phase('after-receipt');
            if (receipt.outcome !== 'unknown') {
                const verified = await requireSimulationDriver('verifySimulation')(this.simulation, intent, this.frameworkDigest);
                receipt = this.#receipt(intent, receipt.outcome, verified.verification);
                this.journal.append('effect.verified', { receipt: receipt, evidence: verified.evidence });
                await this.#phase('before-close');
                if (receipt.verification === 'passed')
                    this.#close(directory, intent, receipt);
            }
            return receipt;
        }
        finally {
            lease.release();
        }
    }
    #receipt(intent, outcome, verification) {
        const body = { effectId: intent.effectId, effectKey: intent.effectKey, outcome, verification };
        return { ...body, receiptDigest: digest({ intent, ...body }) };
    }
    #close(directory, intent, receipt) {
        const file = path.join(directory, 'pending.json');
        if (fs.existsSync(file))
            this.#assertIntent(intent, this.#readIntent(file));
        else if (!this.journal.events.some(e => e.type === 'effect.closed' && e.payload.effectKey === intent.effectKey))
            fail('effectUnknown', '资源占用消失而无结清记录', 'recovery');
        if (!this.journal.events.some(e => e.type === 'effect.closed' && e.payload.effectKey === intent.effectKey))
            this.journal.append('effect.closed', { effectKey: intent.effectKey, receiptDigest: receipt.receiptDigest });
        if (fs.existsSync(file))
            fs.renameSync(file, path.join(directory, intent.effectKey + '-resolved.json'));
    }
    /** Verification-only recovery: this method has no send/permit creation path. */
    async reconcile(cleanupConfirmed) {
        const directory = this.#scope(), lease = acquireLease(path.join(directory, '.writer'), true);
        try {
            const pending = path.join(directory, 'pending.json');
            const prepared = this.journal.events.find(e => e.type === 'effect.prepared');
            let intent = prepared ? eventIntent(prepared) : undefined;
            if (fs.existsSync(pending)) {
                const actual = this.#readIntent(pending);
                if (actual.taskId !== this.journal.binding.taskId || actual.planDigest !== this.journal.binding.planDigest) {
                    if (!intent || this.journal.events.some(e => e.type === 'effect.closed' && e.payload.effectKey === intent.effectKey))
                        return effectReceipts(this.journal.events);
                    fail('effectUnknown', '同一资源被另一意图占用；保留原事实', 'recovery');
                }
                if (intent)
                    this.#assertIntent(intent, actual);
                else {
                    intent = actual;
                    this.journal.append('effect.prepared', { intent: intent, recoveredOrphan: true });
                }
            }
            if (!intent)
                return effectReceipts(this.journal.events);
            if (intent.frameworkDigest !== this.frameworkDigest || intent.referenceDigest !== this.referenceDigest || intent.scopeKey !== this.scopeKey ||
                intent.attemptId !== this.journal.events.find(e => e.type === 'attempt.started')?.payload.attemptId)
                fail('versionMismatch', '效果恢复必须使用原绑定');
            const authorization = this.journal.events.find(e => e.type === 'effect.authorized' && e.payload.effectKey === intent.effectKey);
            for (const suffix of ['permit', 'consumed']) {
                const marker = regularPath(path.join(directory, intent.effectKey + '-' + suffix + '.json'));
                if (!fs.existsSync(marker))
                    continue;
                const value = readJson(marker), { recordDigest, ...body } = value;
                if (digest(body) !== recordDigest || !authorization || authorization.payload.permitId !== value.permitId ||
                    authorization.payload.attemptId !== intent.attemptId || authorization.payload.requestDigest !== intent.requestDigest ||
                    digest(value.intent) !== digest(intent))
                    fail('effectUnknown', '发送许可或消费证据不属于原意图；未重发', 'recovery');
            }
            const previous = effectReceipts(this.journal.events).find(r => r.effectKey === intent.effectKey);
            // A previously closed result is durable evidence, even while the authority is offline.
            if (this.journal.events.some(e => e.type === 'effect.closed' && e.payload.effectKey === intent.effectKey)) {
                if (fs.existsSync(pending))
                    this.#close(directory, intent, previous);
                this.#assertIntent(intent, this.#readIntent(path.join(directory, intent.effectKey + '-resolved.json')));
                return effectReceipts(this.journal.events);
            }
            let verified;
            try {
                verified = await requireSimulationDriver('verifySimulation')(this.simulation, intent, this.frameworkDigest);
            }
            catch (error) {
                const receipt = this.#receipt(intent, previous?.outcome ?? 'unknown', 'inconclusive');
                this.journal.append('effect.verified', { receipt: receipt, evidence: null, verificationError: publicError(error) });
                return effectReceipts(this.journal.events);
            }
            if (previous && ['accepted', 'rejected'].includes(previous.outcome) && verified.outcome !== previous.outcome)
                fail('effectUnknown', '服务回查与已保存写入事实矛盾', 'recovery');
            let outcome = verified.outcome, verification = verified.verification;
            const authorized = !!authorization;
            const tainted = fs.existsSync(path.join(this.journal.directory, 'journal/quarantine')) || this.journal.events.some(e => e.payload.recoveredOrphan);
            if (outcome === 'unknown' && cleanupConfirmed && !authorized && !tainted &&
                !fs.existsSync(path.join(directory, intent.effectKey + '-permit.json')) && !fs.existsSync(path.join(directory, intent.effectKey + '-consumed.json'))) {
                outcome = 'not_sent';
                verification = 'not_run';
            }
            const receipt = this.#receipt(intent, outcome, verification);
            this.journal.append('effect.verified', { receipt: receipt, evidence: verified.evidence });
            if (cleanupConfirmed && ((['accepted', 'rejected'].includes(outcome) && verification === 'passed') || outcome === 'not_sent'))
                this.#close(directory, intent, receipt);
            return effectReceipts(this.journal.events);
        }
        finally {
            lease.release();
        }
    }
    /** Retire only the derived effect pin, after terminal state and cleanup are durable. The original task pin remains. */
    async retireResolved(recovery = false) {
        this.journal.lease.assert();
        const state = projectJournal(this.journal.events);
        if (!['completed', 'failed', 'cancelled'].includes(state.status) || !['verified', 'not-started'].includes(state.cleanupStatus))
            return;
        const prepared = this.journal.events.find(e => e.type === 'effect.prepared');
        if (!prepared)
            return;
        const intent = eventIntent(prepared), closed = this.journal.events.find(e => e.type === 'effect.closed' && e.payload.effectKey === intent.effectKey);
        if (!closed)
            return;
        const ownerId = 'effect-' + intent.effectKey, reference = this.store.pendingReferenceStatus(ownerId);
        const released = this.journal.events.find(e => e.type === 'reference.released' && e.payload.ownerId === ownerId);
        if (released) {
            if (reference.active || !reference.retirement || released.payload.referenceDigest !== reference.referenceDigest ||
                released.payload.proofDigest !== reference.retirement.recordDigest)
                fail('storeCorrupt', '日志退役状态与仓库不一致');
            return;
        }
        const directory = this.#scope(), lease = acquireLease(path.join(directory, '.writer'), recovery);
        try {
            let release = this.journal.events.find(e => e.type === 'reference.release.prepared' && e.payload.ownerId === ownerId);
            if (!release) {
                release = this.journal.append('reference.release.prepared', { ownerId, referenceDigest: reference.referenceDigest, effectKey: intent.effectKey, closedEventHash: closed.eventHash });
                if (!recovery)
                    await this.#phase('after-retirement-prepared');
            }
            const result = this.store.retirePending({ runDir: this.journal.directory, ...this.journal.binding, effectKey: intent.effectKey,
                referenceDigest: reference.referenceDigest, preparedHash: release.eventHash });
            if (!recovery)
                await this.#phase('after-retirement-commit');
            this.journal.append('reference.released', result);
        }
        finally {
            lease.release();
        }
    }
}
