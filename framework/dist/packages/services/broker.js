import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, freezeJson } from '../protocol/json.js';
import { FrameworkError, fail, publicError } from '../protocol/errors.js';
import { requireSimulationDriver } from '../runtime/simulation-contract.js';
import { checkBinding, checkIdentity, identityKey, validateServiceValue, } from './contracts.js';
import { assertAdminEndpointAllowed, buildAdminRequest, executeAdminRequest, executeAdminUpload, loadAssociationSession, prevalidateAdminUpload, } from './xhy-admin.js';
import { checkInvoiceMark, invoiceApprovalContext, invoiceApprovalTarget, invoiceEffectId, invoiceMarkPath, invoiceReadProvider, invoiceScope, recordInvoiceVerification, verifyInvoiceTargets } from './invoice-mark.js';
import { consumeWriteApproval } from './write-approvals.js';
import { buildSuperRequest, executeSuperRequest, executeSuperSslDeploy, loadSuperSession, prevalidateSuperSslDeploy, } from './xhy-super.js';
/** Trusted host service. A handle is bound to all correlation fields and never selects identity from worker input. */
export class ServiceBroker {
    options;
    correlation;
    identity;
    #grants = new Map();
    #requests = new Set();
    #effects = new Set();
    #sessionCache = new Map();
    #superSessionCache = new Map();
    #ledgerLocks = new Map();
    #active = 0;
    #closed = false;
    constructor(options) {
        this.options = options;
        this.correlation = freezeJson(structuredClone(options.correlation));
        this.identity = checkIdentity(options.identity);
        if (options.services.length > 16)
            fail('resourceExceeded', '每次调用最多授予 16 个服务');
        const seen = new Set();
        for (const input of options.services) {
            const binding = freezeJson(structuredClone(input));
            checkBinding(binding);
            if (!['task', 'identity', 'invocation'].includes(binding.scope))
                fail('inputInvalid', '未声明的服务作用域');
            if (seen.has(binding.interface))
                fail('dependencyConflict', '服务接口重复');
            seen.add(binding.interface);
            this.#grants.set(randomUUID(), { binding, revoked: false, controller: new AbortController() });
        }
        this.options.record('service.bound', { ...this.correlation, identityDigest: identityKey(this.identity), bindings: options.services });
    }
    grants() {
        return [...this.#grants].map(([serviceHandle, { binding }]) => ({
            serviceHandle,
            interface: binding.interface,
            operation: binding.operation,
            effect: binding.effect,
        }));
    }
    get active() { return this.#active; }
    get closed() { return this.#closed; }
    revoke(reason = '调用结束') {
        if (this.#closed)
            return;
        this.#closed = true;
        this.#sessionCache.clear();
        this.#superSessionCache.clear();
        for (const lock of this.#ledgerLocks.values()) {
            try {
                fs.unlinkSync(lock.lockPath);
            }
            catch { /* best-effort lock cleanup */ }
        }
        this.#ledgerLocks.clear();
        for (const grant of this.#grants.values()) {
            grant.revoked = true;
            grant.controller.abort();
        }
        this.options.record('service.revoked', { ...this.correlation, reason });
    }
    #getSession(provider) {
        if (this.identity.kind !== 'association')
            fail('identityDenied', '协会生产服务要求 association 身份', 'service');
        const existing = this.#sessionCache.get(provider.id);
        if (existing)
            return existing;
        const loaded = loadAssociationSession(provider, this.identity);
        this.#sessionCache.set(provider.id, loaded);
        return loaded;
    }
    #getSuperSession(provider) {
        if (this.identity.kind !== 'super')
            fail('identityDenied', '超管服务要求 super 身份', 'service');
        const existing = this.#superSessionCache.get(provider.id);
        if (existing)
            return existing;
        const loaded = loadSuperSession(provider, this.identity);
        this.#superSessionCache.set(provider.id, loaded);
        return loaded;
    }
    async invoke(correlation, handle, requestId, input) {
        const res = await this.invokeService(correlation, handle, requestId, input);
        if (res.error)
            throw res.error;
        return res.output;
    }
    async invokeService(correlation, handle, requestId, input, effectId) {
        const grant = this.#grants.get(handle);
        if (this.#closed || !grant || grant.revoked || digest(correlation) !== digest(this.correlation)) {
            fail('identityDenied', '服务句柄已撤销或不属于当前任务、调用及 attempt', 'service');
        }
        if (!/^[a-zA-Z0-9._-]{1,128}$/.test(requestId) || this.#requests.has(requestId)) {
            fail('protocolViolation', '服务请求标识无效或已使用', 'service');
        }
        if (this.#requests.size >= 512 || this.#active >= 4) {
            fail('resourceExceeded', '服务请求数量或并发超过预算', 'service');
        }
        const isWrite = grant.binding.effect === 'externalWrite';
        if (isWrite !== (effectId !== undefined)) {
            fail('protocolViolation', '写服务必须提供 effectId，非写服务禁止携带 effectId', 'service');
        }
        if (effectId !== undefined) {
            if (!/^[a-zA-Z0-9._-]{1,128}$/.test(effectId) || this.#effects.has(effectId)) {
                fail('protocolViolation', 'effectId 无效或已使用；禁止重放写入', 'service');
            }
            this.#effects.add(effectId);
        }
        validateServiceValue(grant.binding.interface, 'input', input);
        this.#requests.add(requestId);
        this.#active++;
        const { provider } = grant.binding;
        const requestMeta = {
            ...this.correlation,
            requestId,
            identityDigest: identityKey(this.identity),
            providerId: provider.id,
            interface: grant.binding.interface,
            inputDigest: digest(input),
            ...(provider.kind === 'synthetic-read' ? { instanceId: provider.instanceId } : { origin: provider.origin }),
        };
        try {
            this.options.record('service.requested', requestMeta);
            if (provider.kind === 'synthetic-read') {
                if (this.identity.kind !== 'synthetic')
                    fail('identityDenied', '合成服务要求 synthetic 身份', 'service');
                const result = await requireSimulationDriver('requestSimulation')(provider.directory, 'scoped-read', { correlation: this.correlation, identity: this.identity, interface: grant.binding.interface, input }, provider.frameworkDigest, { instanceId: provider.instanceId, serviceId: provider.serviceId, signal: grant.controller.signal });
                if (this.#closed || grant.revoked)
                    fail('identityDenied', '已撤销服务的应答不能发布', 'service');
                validateServiceValue(grant.binding.interface, 'output', result);
                if (result.tenantId !== this.identity.tenantId || result.subjectId !== this.identity.subjectId) {
                    fail('identityDenied', '服务应答身份与冻结作用域不匹配', 'service');
                }
                if (grant.binding.interface === 'synthetic.request/v1' && result.key !== input.key) {
                    fail('protocolViolation', '服务应答与读取键不匹配', 'service');
                }
                this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(result) });
                return { output: result };
            }
            // Production xhy-super provider (shared super-admin DPAPI credentials & SSL deploy secrets strictly isolated in trusted host)
            if (provider.kind === 'xhy-super') {
                const superSession = this.#getSuperSession(provider);
                const superIdentity = this.identity;
                if (grant.binding.interface === 'xhy.super.read/v1') {
                    const superInput = input;
                    const res = await executeSuperRequest(provider, superSession, superIdentity, superInput, 'read', grant.controller.signal);
                    if (this.#closed || grant.revoked)
                        fail('identityDenied', '已撤销服务的应答不能发布', 'service');
                    if (res.status !== 'accepted' || !res.output) {
                        throw res.error ?? new FrameworkError('dependencyUnavailable', '超管只读请求失败', 'service');
                    }
                    validateServiceValue('xhy.super.read/v1', 'output', res.output);
                    this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(res.output) });
                    return { output: res.output };
                }
                // xhy.super.write/v1 — durable effect lifecycle in task journal, single-send no-replay
                const superWriteInput = input;
                const isSslDeploy = superWriteInput.apiGroup === 'sslDeploy';
                const effectKey = digest({ runId: this.correlation.runId, effectId: effectId });
                const intent = {
                    effectId: effectId,
                    effectKey,
                    taskId: this.correlation.runId,
                    attemptId: this.correlation.attemptId,
                    providerId: provider.id,
                    path: isSslDeploy ? '/webDeploy/addHttps' : superWriteInput.path,
                    method: isSslDeploy ? 'sslDeploy' : superWriteInput.method,
                    requestDigest: digest(input),
                    identityDigest: identityKey(this.identity),
                };
                try {
                    if (isSslDeploy) {
                        prevalidateSuperSslDeploy(provider, superIdentity, superWriteInput, this.options.workDir);
                    }
                    else {
                        buildSuperRequest(provider, superSession, superIdentity, superWriteInput, 'write');
                    }
                }
                catch (preError) {
                    const receiptBody = { effectId: effectId, effectKey, outcome: 'not_sent', verification: 'not_run' };
                    const receiptDigest = digest({ intent, ...receiptBody });
                    const err = preError instanceof FrameworkError ? preError : new FrameworkError('inputInvalid', '超管写请求预检失败，未发送', 'service');
                    this.options.record('service.responded', { ...requestMeta, status: 'error', error: publicError(err), receiptDigest });
                    return { receipt: { effectId: effectId, outcome: 'not_sent', verification: 'not_run', receiptDigest }, error: err };
                }
                this.options.record('effect.prepared', { intent });
                this.options.record('effect.authorized', { effectKey, attemptId: this.correlation.attemptId, requestDigest: intent.requestDigest });
                const res = isSslDeploy
                    ? await executeSuperSslDeploy(provider, superSession, superIdentity, superWriteInput, grant.controller.signal, this.options.workDir)
                    : await executeSuperRequest(provider, superSession, superIdentity, superWriteInput, 'write', grant.controller.signal);
                const outcome = res.status;
                const verification = 'not_run';
                const receiptBody = { effectId: effectId, effectKey, outcome, verification };
                const receiptDigest = digest({ intent, ...receiptBody });
                const fullReceipt = { ...receiptBody, receiptDigest };
                const wireReceipt = { effectId: effectId, outcome, verification, receiptDigest };
                this.options.record('effect.receipt', { receipt: fullReceipt });
                if (outcome === 'accepted' || outcome === 'rejected') {
                    this.options.record('effect.closed', { effectKey, receiptDigest });
                }
                if (outcome === 'accepted' && res.output) {
                    validateServiceValue('xhy.super.write/v1', 'output', res.output);
                    this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(res.output), receiptDigest });
                    return { output: res.output, receipt: wireReceipt };
                }
                const err = res.error ?? new FrameworkError(outcome === 'unknown' ? 'effectUnknown' : 'inputInvalid', '超管写入未确认成功；保留效果事实且未重试', 'service');
                this.options.record('service.responded', { ...requestMeta, status: 'error', error: publicError(err), receiptDigest });
                return { receipt: wireReceipt, error: err };
            }
            // Production xhy-admin provider (credentials & HTTP strictly isolated in trusted host)
            const session = this.#getSession(provider);
            if (grant.binding.interface === 'xhy.identity/v1') {
                const result = {
                    shId: session.shId,
                    branchId: session.branchId,
                    adminId: session.adminId,
                    ...(typeof session.chamberName === 'string' ? { chamberName: session.chamberName } : {}),
                    ...(typeof session.version === 'string' ? { version: session.version } : {}),
                };
                validateServiceValue('xhy.identity/v1', 'output', result);
                this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(result) });
                return { output: result };
            }
            if (grant.binding.interface === 'xhy.admin.ledger/v1') {
                const ledgerReq = input;
                const ledgerRoot = path.resolve(this.options.stateDir ?? path.join(os.tmpdir(), 'xhy-broker-state'), 'ledger');
                fs.mkdirSync(ledgerRoot, { recursive: true });
                let result;
                if (ledgerReq.action === 'acquire') {
                    const namespace = String(ledgerReq.namespace);
                    const key = String(ledgerReq.key);
                    const entryHash = digest({ origin: provider.origin, shId: session.shId, branchId: session.branchId, namespace, key });
                    const filePath = path.join(ledgerRoot, `${entryHash}.json`);
                    const lockPath = path.join(ledgerRoot, `${entryHash}.lock`);
                    try {
                        const fd = fs.openSync(lockPath, 'wx', 0o600);
                        try {
                            fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, runId: this.correlation.runId, attemptId: this.correlation.attemptId, at: new Date().toISOString() }) + '\n', 'utf8');
                            fs.fsyncSync(fd);
                        }
                        finally {
                            fs.closeSync(fd);
                        }
                    }
                    catch (err) {
                        if (err?.code === 'EEXIST') {
                            fail('dependencyConflict', `相同来源的宿主持久化账本正被另一任务占用：${namespace}/${key}`, 'service');
                        }
                        throw err;
                    }
                    let existing = null;
                    if (fs.existsSync(filePath)) {
                        try {
                            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
                                throw Error();
                            const rec = parsed;
                            if (rec.origin !== provider.origin || rec.shId !== session.shId || rec.branchId !== session.branchId || rec.namespace !== namespace || rec.key !== key) {
                                throw Error();
                            }
                            existing = rec;
                        }
                        catch {
                            try {
                                fs.unlinkSync(lockPath);
                            }
                            catch { /* ignore */ }
                            fail('storeCorrupt', `宿主持久化账本记录损坏或作用域不匹配，停止写入：${namespace}/${key}`, 'service');
                        }
                    }
                    const lockToken = randomUUID();
                    this.#ledgerLocks.set(lockToken, { lockPath, filePath, origin: provider.origin, shId: session.shId, branchId: session.branchId, namespace, key });
                    result = { action: 'acquire', lockToken, existing };
                }
                else if (ledgerReq.action === 'put') {
                    const lockToken = String(ledgerReq.lockToken);
                    const held = this.#ledgerLocks.get(lockToken);
                    if (!held)
                        fail('identityDenied', '账本锁令牌无效或不属于当前调用', 'service');
                    const entry = ledgerReq.entry;
                    const recordBody = {
                        schemaVersion: 1,
                        ...entry,
                        origin: held.origin,
                        shId: held.shId,
                        branchId: held.branchId,
                        namespace: held.namespace,
                        key: held.key,
                        updatedAt: new Date().toISOString(),
                    };
                    const tmp = `${held.filePath}.${process.pid}.${randomUUID()}.tmp`;
                    const fd = fs.openSync(tmp, 'wx', 0o600);
                    try {
                        fs.writeFileSync(fd, JSON.stringify(recordBody, null, 2) + '\n', 'utf8');
                        fs.fsyncSync(fd);
                    }
                    finally {
                        fs.closeSync(fd);
                    }
                    fs.renameSync(tmp, held.filePath);
                    result = { action: 'put', stored: true };
                }
                else {
                    const lockToken = String(ledgerReq.lockToken);
                    const held = this.#ledgerLocks.get(lockToken);
                    if (!held)
                        fail('identityDenied', '账本锁令牌无效或不属于当前调用', 'service');
                    this.#ledgerLocks.delete(lockToken);
                    try {
                        fs.unlinkSync(held.lockPath);
                    }
                    catch { /* ignore */ }
                    result = { action: 'release', released: true };
                }
                validateServiceValue('xhy.admin.ledger/v1', 'output', result);
                this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(result) });
                return { output: result };
            }
            const reqInput = input;
            if (grant.binding.interface === 'xhy.admin.read/v1') {
                assertAdminEndpointAllowed(reqInput.method, reqInput.path, 'read');
                const res = await executeAdminRequest(provider, session, reqInput, grant.controller.signal, 'read');
                if (this.#closed || grant.revoked)
                    fail('identityDenied', '已撤销服务的应答不能发布', 'service');
                if (res.status !== 'accepted' || !res.output) {
                    throw res.error ?? new FrameworkError('dependencyUnavailable', '生产只读请求失败', 'service');
                }
                validateServiceValue('xhy.admin.read/v1', 'output', res.output);
                this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(res.output) });
                return { output: res.output };
            }
            // xhy.admin.write/v1 & xhy.admin.upload/v1 — durable effect lifecycle in task journal, single-send no-replay
            const isUpload = grant.binding.interface === 'xhy.admin.upload/v1';
            const uploadInput = isUpload ? input : undefined;
            const effectKey = digest({ runId: this.correlation.runId, effectId: effectId });
            const intent = {
                effectId: effectId,
                effectKey,
                taskId: this.correlation.runId,
                attemptId: this.correlation.attemptId,
                providerId: provider.id,
                path: isUpload ? (uploadInput.kind === 'cos' ? '/resource/cos/authV2' : uploadInput.path) : reqInput.path,
                method: isUpload ? uploadInput.kind : reqInput.method,
                requestDigest: digest(input),
                identityDigest: identityKey(this.identity),
            };
            // Validate endpoint effect contract, scope, path, and file BEFORE recording prepared/sending, so pre-send blocks yield not_sent
            const notSentReceipt = () => {
                const receiptBody = { effectId: effectId, effectKey, outcome: 'not_sent', verification: 'not_run' };
                const receiptDigest = digest({ intent, ...receiptBody });
                return { effectId: effectId, outcome: receiptBody.outcome, verification: receiptBody.verification, receiptDigest };
            };
            let invoiceRead;
            let approvedByUser = false;
            try {
                const write = this.options.invoiceWrite;
                if (write && (isUpload || reqInput.path !== invoiceMarkPath || effectId !== invoiceEffectId)) {
                    fail('identityDenied', '当前开票操作只授权一次精确的开票写入。', 'service');
                }
                if (isUpload) {
                    prevalidateAdminUpload(provider, session, uploadInput, this.options.workDir);
                }
                else {
                    assertAdminEndpointAllowed(reqInput.method, reqInput.path, 'write');
                    buildAdminRequest(session, reqInput.method, reqInput.path, reqInput.params);
                    if (reqInput.path === invoiceMarkPath) {
                        if (!write)
                            fail('identityDenied', '开票端点需要已冻结的专用任务契约。', 'service');
                        const readProvider = invoiceReadProvider(write, this.options.services);
                        const scope = invoiceScope(write.input, this.identity);
                        const signal = this.options.invocationSignal
                            ? AbortSignal.any([grant.controller.signal, this.options.invocationSignal])
                            : grant.controller.signal;
                        try {
                            const orders = await checkInvoiceMark(provider, session, reqInput, write, signal);
                            const targets = orders.map(({ notifyId, outTradeNo }) => ({ notifyId, outTradeNo }));
                            if (write.approval) {
                                const binding = { ...invoiceApprovalContext(write.submissionId, scope, write.input), ...invoiceApprovalTarget(scope, orders) };
                                consumeWriteApproval(write.approval, binding, this.correlation.runId);
                                approvedByUser = true;
                            }
                            invoiceRead = { provider: readProvider, targets, signal };
                            intent.invoiceTargets = targets;
                            intent.contractDigest = digest(write.contract);
                        }
                        catch (error) {
                            const reason = error instanceof FrameworkError ? error.message : '无法确认开票范围或一次性授权，未发送写入。';
                            const output = { status: 'blocked', reason };
                            const receipt = notSentReceipt();
                            validateServiceValue(grant.binding.interface, 'output', output);
                            this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(output), receiptDigest: receipt.receiptDigest });
                            return { output, receipt };
                        }
                    }
                    else if (reqInput.invoiceSelection !== undefined) {
                        fail('inputInvalid', '只有标记已开票接口接受开票预检范围', 'service');
                    }
                }
            }
            catch (preError) {
                const receipt = notSentReceipt();
                const err = preError instanceof FrameworkError ? preError : new FrameworkError('inputInvalid', '写请求预检失败，未发送', 'service');
                this.options.record('service.responded', { ...requestMeta, status: 'error', error: publicError(err), receiptDigest: receipt.receiptDigest });
                return { receipt, error: err };
            }
            this.options.record('effect.prepared', { intent });
            this.options.record('effect.authorized', { effectKey, attemptId: this.correlation.attemptId, requestDigest: intent.requestDigest,
                ...(approvedByUser ? { invoiceApproval: 'dsh-chat', approvalId: this.options.invoiceWrite.approval.approvalId } : {}),
            });
            const res = isUpload
                ? await executeAdminUpload(provider, session, uploadInput, grant.controller.signal, this.options.workDir)
                : await executeAdminRequest(provider, session, reqInput, invoiceRead?.signal ?? grant.controller.signal, 'write');
            const outcome = res.status;
            const verification = 'not_run';
            const receiptBody = { effectId: effectId, effectKey, outcome, verification };
            const receiptDigest = digest({ intent, ...receiptBody });
            const fullReceipt = { ...receiptBody, receiptDigest };
            const wireReceipt = { effectId: effectId, outcome, verification, receiptDigest };
            this.options.record('effect.receipt', { receipt: fullReceipt });
            if (outcome === 'rejected' || (outcome === 'accepted' && !invoiceRead)) {
                this.options.record('effect.closed', { effectKey, receiptDigest });
            }
            if (outcome === 'accepted' && res.output) {
                let output = res.output;
                if (invoiceRead) {
                    const result = await verifyInvoiceTargets(invoiceRead.provider, session, invoiceRead.targets, invoiceRead.signal);
                    wireReceipt.verification = result.verification;
                    wireReceipt.receiptDigest = recordInvoiceVerification(this.options.record, fullReceipt, result);
                    output = { ...output, invoiceVerification: result.orders };
                }
                validateServiceValue(grant.binding.interface, 'output', output);
                this.options.record('service.responded', { ...requestMeta, status: 'ok', outputDigest: digest(output), receiptDigest: wireReceipt.receiptDigest });
                return { output, receipt: wireReceipt };
            }
            const err = res.error ?? new FrameworkError(outcome === 'unknown' ? 'effectUnknown' : 'inputInvalid', '生产写入未确认成功；保留效果事实且未重试', 'service');
            this.options.record('service.responded', { ...requestMeta, status: 'error', error: publicError(err), receiptDigest });
            return { receipt: wireReceipt, error: err };
        }
        catch (error) {
            grant.revoked = true;
            grant.controller.abort();
            const safe = publicError(error);
            this.options.record('service.responded', { ...requestMeta, status: 'error', error: safe });
            const fwError = error instanceof FrameworkError ? error : new FrameworkError('dependencyUnavailable', '受控平台服务不可用；没有重试或切换提供者', 'service');
            return { error: fwError };
        }
        finally {
            this.#active--;
        }
    }
}
