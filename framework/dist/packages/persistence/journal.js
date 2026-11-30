import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, digest, parseJson } from '../protocol/json.js';
import { regularPath } from '../registry/storage.js';
import { fail } from '../protocol/errors.js';
import { acquireLease } from './lease.js';
import { INVOICE_WRITE_CONTRACT } from '../services/admin-endpoint-catalog.js';
const ZERO = '0'.repeat(64), MAX_BYTES = 64 * 1024 * 1024, MAX_FRAME = 1024 * 1024;
const types = new Set(['task.accepted', 'attempt.started', 'state.recorded', 'artifact.committed', 'effect.prepared', 'effect.authorized',
    'effect.receipt', 'effect.verified', 'effect.closed', 'task.reconciled', 'tail.quarantined', 'simulation.paused', 'reference.release.prepared', 'reference.released',
    'workflow.accepted', 'workflow.launch.requested', 'workflow.cancel.requested', 'extension.resolved', 'node.prepared', 'node.accepted', 'node.observed',
    'service.bound', 'service.requested', 'service.responded', 'service.revoked']);
export function readJournal(directory, binding) {
    const file = regularPath(path.join(directory, 'journal/events.jsonl'));
    if (!fs.existsSync(file))
        return { events: [], validBytes: 0, tail: Buffer.alloc(0), bytes: 0 };
    if (!fs.statSync(file).isFile() || fs.statSync(file).size > MAX_BYTES)
        fail('journalCorrupt', '日志类型或总量不符合限制', 'recovery');
    const bytes = fs.readFileSync(file);
    if (bytes.length > MAX_BYTES)
        fail('journalCorrupt', '日志超过预算', 'recovery');
    const events = [];
    let offset = 0, previousHash = ZERO;
    while (offset < bytes.length) {
        const newline = bytes.indexOf(10, offset);
        if (newline < 0)
            break; // Even a valid JSON object without its delimiter is an unacknowledged tail.
        if (newline - offset + 1 > MAX_FRAME || events.length >= 10000)
            fail('journalCorrupt', '日志帧或事件数量超过预算', 'recovery');
        try {
            const event = parseJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(offset, newline)));
            const { eventHash, ...body } = event;
            if (event.schemaVersion !== 1 || event.taskId !== binding.taskId || event.planDigest !== binding.planDigest || event.sequence !== events.length + 1 ||
                event.previousHash !== previousHash || eventHash !== digest(body) || !types.has(event.type) || typeof event.time !== 'string' ||
                !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload) || Object.keys(event).length !== 9)
                throw Error();
            events.push(event);
            previousHash = eventHash;
            offset = newline + 1;
        }
        catch {
            fail('journalCorrupt', '完整日志帧损坏、绑定不匹配或摘要链断裂；未跳过', 'recovery');
        }
    }
    if (bytes.length - offset > MAX_FRAME)
        fail('journalCorrupt', '尾部残片超过预算', 'recovery');
    return { events, validBytes: offset, tail: bytes.subarray(offset), bytes: bytes.length };
}
export function writeBytes(file, bytes) {
    const fd = fs.openSync(regularPath(file), 'wx');
    try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
    }
    finally {
        fs.closeSync(fd);
    }
}
/** One writer, bounded hash chain. fsync precedes every acknowledgement. Snapshots are never read here. */
export class Journal {
    directory;
    lease;
    binding;
    events;
    #bytes;
    #closed = false;
    constructor(directory, binding, recover = false) {
        this.directory = directory;
        this.binding = { taskId: binding.taskId, planDigest: binding.planDigest };
        this.lease = acquireLease(path.join(directory, 'journal/.writer'), recover);
        try {
            const state = readJournal(directory, binding);
            this.events = state.events;
            this.#bytes = state.validBytes;
            if (state.tail.length) {
                if (!recover)
                    fail('journalCorrupt', '日志有未确认尾部，必须先恢复并保留证据', 'recovery');
                const hash = digest({ bytes: state.tail.toString('base64') });
                const evidenceDir = regularPath(path.join(directory, 'journal/quarantine'));
                fs.mkdirSync(evidenceDir, { recursive: true });
                const evidence = path.join(evidenceDir, hash + '.bin');
                if (fs.existsSync(evidence)) {
                    if (!fs.readFileSync(evidence).equals(state.tail))
                        fail('journalCorrupt', '尾部隔离证据冲突', 'recovery');
                }
                else
                    writeBytes(evidence, state.tail);
                const fd = fs.openSync(path.join(directory, 'journal/events.jsonl'), 'r+');
                try {
                    fs.ftruncateSync(fd, state.validBytes);
                    fs.fsyncSync(fd);
                }
                finally {
                    fs.closeSync(fd);
                }
                this.append('tail.quarantined', { bytes: state.tail.length, evidence: 'journal/quarantine/' + hash + '.bin' });
            }
        }
        catch (error) {
            this.lease.release();
            throw error;
        }
    }
    append(type, payload) {
        if (this.#closed || !types.has(type))
            fail('journalCorrupt', '日志已关闭或事件类型不支持', 'runtime');
        this.lease.assert();
        const body = { schemaVersion: 1, ...this.binding, sequence: this.events.length + 1,
            previousHash: this.events.at(-1)?.eventHash ?? ZERO, type, time: new Date().toISOString(), payload };
        const event = { ...body, eventHash: digest(body) }, bytes = Buffer.from(canonicalJson(event) + '\n');
        if (bytes.length > MAX_FRAME || this.#bytes + bytes.length > MAX_BYTES || this.events.length >= 10000)
            fail('journalCorrupt', '日志预算已用完', 'runtime');
        const file = regularPath(path.join(this.directory, 'journal/events.jsonl'));
        const fd = fs.openSync(file, 'a');
        try {
            if (fs.fstatSync(fd).size !== this.#bytes)
                fail('journalCorrupt', '日志被其他写入者更改', 'runtime');
            fs.writeFileSync(fd, bytes);
            fs.fsyncSync(fd);
        }
        finally {
            fs.closeSync(fd);
        }
        this.#bytes += bytes.length;
        this.events.push(event);
        return event;
    }
    close() { if (!this.#closed) {
        this.lease.release();
        this.#closed = true;
    } }
}
export function projectJournal(events) {
    const states = events.filter(e => e.type === 'state.recorded');
    const state = states.at(-1)?.payload.state;
    const head = events.at(-1);
    const attempt = events.find(e => e.type === 'attempt.started');
    const serviceRequests = events.filter(e => e.type === 'service.requested'), serviceResponses = events.filter(e => e.type === 'service.responded');
    const projected = { ...(state ? structuredClone(state) : { taskId: head?.taskId ?? null, planDigest: head?.planDigest ?? null,
            status: attempt ? 'running' : 'prepared', cleanupStatus: 'not-started', ...(attempt?.payload ?? {}) }),
        effectReferences: events.filter(e => e.type === 'reference.released').map(e => e.payload),
        ...(serviceRequests.length || events.some(e => e.type === 'service.bound') ? {
            serviceRequests: serviceRequests.length, serviceErrors: serviceResponses.filter(e => e.payload.status === 'error').length,
            serviceUnanswered: serviceRequests.filter(e => !serviceResponses.some(r => r.payload.attemptId === e.payload.attemptId && r.payload.requestId === e.payload.requestId)).length,
            serviceRevoked: events.some(e => e.type === 'service.revoked'),
        } : {}),
        journal: { sequence: head?.sequence ?? 0, hash: head?.eventHash ?? ZERO }, persistence: 'F3-journal' };
    delete projected.businessWriteAccepted;
    delete projected.acceptedWriteCount;
    delete projected.acceptedWrites;
    const invoice = events.findLast(event => event.type === 'effect.verified' &&
        event.payload.contractId === INVOICE_WRITE_CONTRACT.write.contractId);
    if (invoice) {
        const receipt = invoice.payload.receipt;
        const { orders } = invoice.payload.evidence;
        const businessVerified = receipt.verification === 'passed';
        projected.invoiceReadback = { status: businessVerified ? 'verified' : 'needsReview',
            writeAccepted: receipt.outcome === 'accepted' ? true : null, businessVerified,
            orders: orders.map(order => ({ ...order, eligible: true })) };
    }
    // Keep accepted effects visible during recovery as well as after a terminal failure.
    if (projected.status === 'failed' || projected.status === 'needsReview') {
        const intents = new Map();
        const latestReceipt = new Map();
        for (const ev of events) {
            if (ev.type === 'effect.prepared') {
                const intent = ev.payload.intent;
                if (intent && typeof intent.effectKey === 'string')
                    intents.set(intent.effectKey, intent);
            }
            else if (ev.type === 'effect.receipt' || ev.type === 'effect.verified') {
                const rec = ev.payload.receipt;
                if (rec && typeof rec.effectKey === 'string')
                    latestReceipt.set(rec.effectKey, rec);
            }
        }
        const acceptedWrites = [];
        for (const [effectKey, rec] of latestReceipt.entries()) {
            if (rec.outcome !== 'accepted')
                continue;
            const intent = intents.get(effectKey);
            acceptedWrites.push({
                effectId: rec.effectId ?? null,
                effectKey,
                ...(typeof intent?.method === 'string' ? { method: intent.method } : {}),
                ...(typeof intent?.path === 'string' ? { path: intent.path } : {}),
                outcome: rec.outcome,
                verification: rec.verification ?? 'not_run',
                receiptDigest: rec.receiptDigest ?? null,
            });
        }
        if (acceptedWrites.length > 0) {
            projected.businessWriteAccepted = true;
            projected.acceptedWriteCount = acceptedWrites.length;
            projected.acceptedWrites = acceptedWrites;
        }
    }
    return projected;
}
