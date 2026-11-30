import path from 'node:path';
import net from 'node:net';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { ProtocolSession } from '../protocol/session.js';
import { NodeChannel } from '../sdk-node/channel.js';
import { FrameworkError, fail, publicError } from '../protocol/errors.js';
import { digest } from '../protocol/json.js';
import { ModuleStore } from '../registry/store.js';
import { inspect, validateOperation } from '../registry/index.js';
import { readJson } from '../registry/files.js';
import { atomicWrite, durableWrite, waitForStore } from '../registry/storage.js';
import { verifyRuntime } from '../registry/runtime.js';
import { processIdentity, startJob } from '../windows-process/index.js';
import { loadPlan, frameworkRoot, frameworkDigest } from './tasks.js';
import { Journal } from '../persistence/journal.js';
import { commitArtifact, verifyArtifacts } from '../persistence/artifacts.js';
import { EffectCoordinator, effectAllowsTaskOutput, effectReceipts, unresolvedEffects } from '../persistence/effects.js';
import { executionServices } from '../services/contracts.js';
import { verifyTaskLocalExtension } from './local-extension-task.js';
export async function runTask(directory, serviceFactory) {
    const plan = loadPlan(directory);
    const identity = processIdentity(process.pid);
    if (identity.state !== 'alive' || !identity.ticks)
        fail('isolationUnavailable', '无法固定监护进程身份');
    const journal = new Journal(directory, plan);
    if (!journal.events.some(e => e.type === 'task.accepted') || journal.events.some(e => e.type === 'attempt.started')) {
        journal.close();
        fail('effectUnknown', '任务尚未接受或已有 attempt；不自动重跑');
    }
    const attemptId = randomUUID();
    try {
        journal.append('attempt.started', { attemptId, supervisorPid: process.pid, supervisorTicks: identity.ticks });
    }
    catch (error) {
        journal.close();
        throw error;
    }
    const state = { taskId: plan.taskId, planDigest: plan.planDigest, status: 'running', supervisorPid: process.pid,
        supervisorTicks: identity.ticks, cleanupStatus: 'not-started', progress: null, progressCount: 0, artifacts: [], output: null,
        startedAt: new Date().toISOString(), persistence: 'F3-journal',
        effect: plan.executionBoundary === 'legacy-write-isolated' ? 'legacy-write-isolated'
            : plan.executionBoundary === 'legacy-isolated' ? 'legacy-isolated'
                : plan.simulation ? 'synthetic-write'
                    : plan.services?.some(s => (s.provider.kind === 'xhy-admin' || s.provider.kind === 'xhy-super') && s.effect === 'externalWrite') ? 'production-write'
                        : plan.services?.some(s => s.provider.kind === 'xhy-admin' || s.provider.kind === 'xhy-super') ? 'production-read'
                            : plan.services?.length ? 'synthetic-read' : 'local-only',
        attemptId };
    const save = () => {
        state.effects = effectReceipts(journal.events);
        journal.append('state.recorded', { state: structuredClone(state) });
        try {
            atomicWrite(path.join(directory, 'state.json'), state);
        }
        catch { /* Disposable cache; journal remains authoritative. */ }
    };
    let failure = null, terminal = null, cancelRequested = false;
    let job, channel, grace;
    let coordinator = null;
    let broker, serviceFailure = null;
    let events = 0, queue = Promise.resolve();
    const sockets = new Set();
    const startup = new AbortController();
    const control = readJson(path.join(directory, 'control.json'));
    const cancel = async () => {
        if (cancelRequested || state.status !== 'running')
            return;
        cancelRequested = true;
        state.cancelRequested = true;
        save();
        startup.abort();
        broker?.revoke('任务取消');
        if (channel?.session.state === 'running') {
            queue = queue.then(() => channel.send('cancel', { reason: 'user requested cancellation' })).catch(() => { });
        }
        grace = setTimeout(() => job?.terminate(), 250);
    };
    const server = net.createServer(socket => {
        if (sockets.size >= 8) {
            socket.destroy();
            return;
        }
        sockets.add(socket);
        socket.setTimeout(2000, () => socket.destroy());
        let text = '';
        socket.on('error', () => { });
        socket.on('close', () => sockets.delete(socket));
        socket.on('data', chunk => {
            text += chunk.toString('utf8');
            if (Buffer.byteLength(text) > 1024) {
                socket.destroy();
                return;
            }
            if (!text.includes('\n'))
                return;
            try {
                const message = JSON.parse(text);
                const token = Buffer.from(typeof message.token === 'string' ? message.token : '');
                const expected = Buffer.from(control.token);
                if (token.length !== expected.length || !timingSafeEqual(token, expected) || message.action !== 'cancel')
                    throw Error();
                void cancel().then(() => socket.end(JSON.stringify({ taskId: plan.taskId, cancellation: 'requested' }) + '\n')).catch(() => socket.destroy());
            }
            catch {
                socket.destroy();
            }
        });
    });
    const stop = (error) => { failure ??= publicError(error); job?.terminate(); };
    try {
        if (frameworkDigest() !== plan.frameworkDigest)
            fail('versionMismatch', '框架版本与准备时不一致');
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(control.pipe, resolve); });
        const store = new ModuleStore(plan.store);
        const retained = await waitForStore(() => store.resolveReference(plan.taskId), { signal: startup.signal });
        startup.signal.throwIfAborted();
        if (retained.reference.referenceDigest !== plan.referenceDigest)
            fail('versionMismatch', '任务版本引用不匹配');
        verifyRuntime(plan.runtime);
        const module = inspect(path.join(directory, 'package'));
        if (module.digest !== plan.packageDigest)
            fail('versionMismatch', '私有模块包摘要不匹配');
        verifyTaskLocalExtension(directory, plan, module, 'start');
        validateOperation(module, plan.operation, 'input', plan.input);
        const operation = module.manifest.operations.find(o => o.id === plan.operation);
        const boundServices = executionServices(module.manifest, operation, retained.reference.plan.platformServices ?? {}, plan.identity, retained.reference.plan.services);
        if (digest(boundServices) !== digest(plan.services ?? []))
            fail('versionMismatch', '服务绑定与冻结引用不一致');
        const pin = { moduleId: plan.module, moduleVersion: plan.version, packageDigest: plan.packageDigest,
            runtime: { kind: plan.runtime.kind, version: plan.runtime.version, sha256: plan.runtime.sha256 }, operations: module.manifest.operations.map(o => o.id) };
        const boot = { correlation: { runId: plan.taskId, invocationId: randomUUID(), attemptId },
            pin, runtime: plan.runtime, packageRoot: module.root, entry: module.manifest.runtime.entry, files: module.files };
        durableWrite(path.join(directory, 'bootstrap.json'), boot);
        save();
        const onStart = (value) => { state.process = value; state.cleanupStatus = 'pending'; save(); if (cancelRequested)
            job?.terminate(); };
        const entry = path.join(frameworkRoot, plan.runtime.kind === 'node' ? 'dist/packages/supervisor/bootstrap-node.js' : 'packages/supervisor/bootstrap-python.py');
        job = startJob({ runtime: plan.runtime, args: [...(plan.runtime.kind === 'python' ? ['-I', '-S', '-B'] : []), entry, path.join(directory, 'bootstrap.json')],
            work: path.join(directory, 'work'), directory, limits: plan.limits, leaseKey: digest({ store: retained.reference.storeId, module: plan.module, packageDigest: plan.packageDigest }), onStart });
        const hasWriteService = boundServices.some(s => s.effect === 'externalWrite');
        const features = (plan.simulation || hasWriteService) ? ['artifacts/1', 'services/1', 'effects/1'] : boundServices.length ? ['artifacts/1', 'services/1'] : ['artifacts/1'];
        const session = new ProtocolSession('host', boot.correlation, pin, features);
        const invocationLifetime = new AbortController();
        void job.completion.then(() => invocationLifetime.abort(), () => invocationLifetime.abort());
        if (plan.identity)
            broker = serviceFactory.create({ correlation: boot.correlation, identity: plan.identity, services: boundServices, stateDir: path.join(plan.store, 'state'), workDir: path.join(directory, 'work'),
                invocationSignal: invocationLifetime.signal,
                ...(plan.invoiceWrite ? { invoiceWrite: { ...plan.invoiceWrite, submissionId: plan.submissionId, input: plan.input } } : {}),
                record(type, value) {
                    journal.append(type, value);
                    state.serviceRequests = journal.events.filter(e => e.type === 'service.requested').length;
                    state.serviceErrors = journal.events.filter(e => e.type === 'service.responded' && e.payload.status === 'error').length;
                } });
        coordinator = plan.simulation ? new EffectCoordinator(journal, store, plan.simulation, plan.frameworkDigest, plan.referenceDigest) : null;
        const stderrHash = createHash('sha256');
        let stderrBytes = 0;
        job.stderr.on('data', (chunk) => { stderrBytes += chunk.length; stderrHash.update(chunk); });
        channel = new NodeChannel(session, job.stdout, job.input, message => {
            if (++events > 2048) {
                stop(new FrameworkError('resourceExceeded', '协议消息总数超过预算', 'runtime'));
                return;
            }
            queue = queue.then(() => handle(message)).catch(stop);
        }, error => stop(['调用完成前连接已关闭', '调用完成前输入流已关闭'].includes(error.message)
            ? new FrameworkError('workerCrashed', '工作进程在协议终态前退出', 'runtime') : error));
        async function handle(message) {
            if (failure)
                return;
            const p = message.payload;
            if (message.type === 'hello') {
                await channel.send('ready', { features });
                await channel.send('invoke', { operation: plan.operation, input: plan.input, config: plan.config,
                    services: coordinator ? [{ serviceHandle: 'synthetic-write', interface: 'synthetic.write/v1', operation: 'write', effect: 'externalWrite' }] : broker?.grants() ?? [] });
                if (cancelRequested)
                    await channel.send('cancel', { reason: 'user requested cancellation' });
            }
            else if (message.type === 'progress') {
                state.progress = p;
                state.progressCount = state.progressCount + 1;
                save();
            }
            else if (message.type === 'artifact.propose') {
                const receipt = commitArtifact(journal, attemptId, p);
                await channel.send('artifact.committed', { requestId: p.requestId, artifact: receipt });
            }
            else if (message.type === 'service.request') {
                if (broker) {
                    try {
                        const res = await broker.invokeService({ runId: message.runId, invocationId: message.invocationId, attemptId: message.attemptId }, p.serviceHandle, p.requestId, p.input, p.effectId);
                        if (res.error) {
                            serviceFailure ??= publicError(res.error);
                            await channel.send('service.response', {
                                requestId: p.requestId,
                                status: 'error',
                                ...(res.receipt ? { receipt: res.receipt } : {}),
                                error: publicError(res.error),
                            });
                        }
                        else {
                            await channel.send('service.response', {
                                requestId: p.requestId,
                                status: 'ok',
                                output: res.output,
                                ...(res.receipt ? { receipt: res.receipt } : {}),
                            });
                        }
                    }
                    catch (error) {
                        serviceFailure ??= publicError(error);
                        await channel.send('service.response', { requestId: p.requestId, status: 'error', error: serviceFailure });
                    }
                    return;
                }
                if (!coordinator || p.serviceHandle !== 'synthetic-write' || cancelRequested)
                    fail('identityDenied', '未授予此发送权限或调用已取消', 'service');
                const receipt = await coordinator.execute(attemptId, p.effectId, p.input);
                const { effectKey: _localKey, ...wire } = receipt;
                const ok = receipt.outcome === 'accepted' && receipt.verification === 'passed';
                await channel.send('service.response', { requestId: p.requestId, status: ok ? 'ok' : 'error', receipt: wire,
                    ...(ok ? { output: { accepted: true } } : { error: { code: receipt.outcome === 'rejected' ? 'inputInvalid' : 'effectUnknown', phase: 'service', message: '合成写入未通过完整核验；保留效果事实' } }) });
            }
            else if (message.type === 'result') {
                validateOperation(module, plan.operation, 'output', p.output);
                terminal = message;
                state.candidateOutput = p.output;
            }
            else if (message.type === 'error' || message.type === 'cancelled')
                terminal = message;
            else
                fail('protocolViolation', '未授予此类服务消息', 'protocol');
        }
        const outcome = await job.completion;
        await queue;
        if (grace)
            clearTimeout(grace);
        state.processExit = outcome;
        state.cleanupStatus = outcome.exit?.cleanupStatus ?? 'unknown';
        state.stderr = { bytes: stderrBytes, sha256: stderrHash.digest('hex') };
        const reason = outcome.exit?.reason;
        if (['resourceExceeded', 'stdoutBudget', 'stderrBudget'].includes(reason ?? ''))
            failure = publicError(new FrameworkError('resourceExceeded', '调用超过资源或输出预算', 'runtime'));
        else if (reason === 'deadlineExceeded')
            failure = publicError(new FrameworkError('deadlineExceeded', '调用超过截止时间', 'runtime'));
        else if (reason === 'parallelLimit')
            failure = publicError(new FrameworkError('resourceExceeded', '模块并发额度已用完；未启动工作进程', 'runtime'));
        else if (!outcome.exit?.created)
            failure = publicError(new FrameworkError('isolationUnavailable', '无法在要求的 Job 限制下创建工作进程', 'runtime'));
        if (state.cleanupStatus !== 'verified' && state.cleanupStatus !== 'not-started')
            failure ??= publicError(new FrameworkError('isolationUnavailable', '进程清理结果未知', 'cleanup'));
        const result = terminal;
        failure ??= serviceFailure;
        if (cancelRequested && state.cleanupStatus === 'verified') {
            state.status = 'cancelled';
            failure = null;
        }
        else if (!failure && result?.type === 'error')
            failure = result.payload.error;
        else if (!failure && (!result || result.type !== 'result' || outcome.exit?.exitCode !== 0))
            failure = publicError(new FrameworkError('workerCrashed', '进程退出但未交付正常结果', 'runtime'));
        if (state.status !== 'cancelled')
            state.status = failure ? 'failed' : 'completed';
        state.executionStatus = state.status;
        if (unresolvedEffects(journal.events).length) {
            state.status = 'needsReview';
            failure = publicError(new FrameworkError('effectUnknown', '仍有未决或核验失败的写入，禁止重发', 'recovery'));
        }
        else if (state.status === 'completed' && effectReceipts(journal.events).some(e => !effectAllowsTaskOutput(e, Boolean(plan.simulation)))) {
            state.status = 'failed';
            failure = publicError(new FrameworkError('inputInvalid', '写入结果未通过成功条件，候选输出不能作为成功发布', 'service'));
        }
        if (state.status === 'completed') {
            state.output = result.payload.output;
            state.artifacts = verifyArtifacts(directory, journal.events);
        }
    }
    catch (error) {
        const cancelledBeforeStart = cancelRequested && startup.signal.aborted && error?.name === 'AbortError' && !job;
        if (!cancelledBeforeStart)
            failure ??= publicError(error);
        state.status = cancelledBeforeStart ? 'cancelled' : 'failed';
        state.executionStatus = state.status;
        job?.terminate();
        if (job) {
            const outcome = await job.completion;
            state.cleanupStatus = outcome.exit?.cleanupStatus ?? 'unknown';
        }
    }
    finally {
        if (grace)
            clearTimeout(grace);
        channel?.close();
        if (unresolvedEffects(journal.events).length)
            state.status = 'needsReview';
        state.error = failure;
        state.finishedAt = new Date().toISOString();
        try {
            if (broker)
                serviceFactory.release(broker);
            save();
            try {
                await coordinator?.retireResolved();
            }
            catch (error) {
                state.maintenance = { referenceRetirement: 'pending', error: publicError(error) };
                save();
            }
        }
        finally {
            for (const socket of sockets)
                socket.destroy();
            if (server.listening)
                await new Promise(resolve => server.close(() => resolve()));
            journal.close();
        }
    }
    return state;
}
