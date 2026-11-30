import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { digest } from '../protocol/json.js';
import { fail, publicError } from '../protocol/errors.js';
import { ModuleStore } from '../registry/store.js';
import { assertPinned, effectiveLimits, inspect, validateOperation } from '../registry/index.js';
import { assertOperationAllowed, readProfile } from '../composition/profile.js';
import { readJson } from '../registry/files.js';
import { regularPath, durableWrite, waitForStore } from '../registry/storage.js';
import { cleanEnvironment, nativeExecutable, processIdentity, secureDirectory } from '../windows-process/index.js';
import { Journal, readJournal, projectJournal } from '../persistence/journal.js';
import { acquireLease } from '../persistence/lease.js';
import { effectReceipts, unresolvedEffects, hasPendingResource } from '../persistence/effects.js';
import { verifyArtifacts } from '../persistence/artifacts.js';
import { requireSimulationDriver } from '../runtime/simulation-contract.js';
import { assertFrameworkNode, frameworkRoot, frameworkDigest } from '../runtime/framework.js';
import { checkIdentity, executionServices } from '../services/contracts.js';
import { invoiceApprovalContext, invoiceReadProvider, invoiceScope, invoiceWriteContract, isInvoiceMark } from '../services/invoice-mark.js';
import { parseWriteApprovalRef, verifyWriteApproval, writeApprovalEnv } from '../services/write-approvals.js';
import { prepareTaskLocalExtension, verifyTaskLocalExtension } from './local-extension-task.js';
export { frameworkRoot, frameworkDigest } from '../runtime/framework.js';
function storageFailureHint(directory) {
    // Diagnostic-only: bounded, private, regular file. This can classify a failure, never authorize a release or success.
    try {
        const file = regularPath(path.join(directory, 'supervisor.log')), fd = fs.openSync(file, 'r');
        try {
            const stat = fs.fstatSync(fd);
            if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096)
                return false;
            const bytes = Buffer.alloc(4097), size = fs.readSync(fd, bytes, 0, bytes.length, 0);
            if (size > 4096)
                return false;
            return bytes.subarray(0, size).toString('utf8').trim().split('\n').some(line => {
                try {
                    const value = JSON.parse(line);
                    return value.taskSupervisor === 'failed' && value.error?.code === 'storageUnavailable';
                }
                catch {
                    return false;
                }
            });
        }
        finally {
            fs.closeSync(fd);
        }
    }
    catch {
        return false;
    }
}
export function loadPlan(directory) {
    const plan = readJson(path.join(regularPath(directory), 'plan.json'));
    const { planDigest, ...body } = plan;
    if (plan.schemaVersion !== 2 || plan.kind !== 'xhy-journal-task' || digest(body) !== planDigest)
        fail('versionMismatch', '需要当前日志协议的完整计划；旧任务使用原执行器');
    return plan;
}
function submissionLocation(root, submissionId) {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(submissionId))
        fail('inputInvalid', 'submissionId 必须为 1–128 位字母、数字、点、下划线或连字符');
    const directory = regularPath(path.join(root, 'submissions')), key = digest({ submissionId });
    return { directory, key, file: regularPath(path.join(directory, key + '.json')) };
}
function observeSubmission(file, submissionId, directory, requestDigest) {
    const recorded = readJson(file);
    if (recorded.submissionId !== submissionId || recorded.runDir !== directory || (requestDigest && recorded.requestDigest !== requestDigest)) {
        fail('dependencyConflict', 'submissionId 已绑定另一计划、版本或目录');
    }
    if (!/^[a-f0-9-]{36}$/.test(recorded.taskId ?? '') || !/^[a-f0-9]{64}$/.test(recorded.requestDigest ?? ''))
        fail('versionMismatch', '提交索引损坏');
    const receipt = { taskId: recorded.taskId, submissionId, runDir: directory };
    if (!fs.existsSync(path.join(directory, 'plan.json')))
        return { ...receipt, acceptance: 'unknown', state: { status: 'acceptance-unknown' } };
    const existing = loadPlan(directory);
    if (existing.taskId !== recorded.taskId || existing.requestDigest !== recorded.requestDigest)
        fail('versionMismatch', '提交索引和任务计划不一致');
    const accepted = readJournal(directory, existing).events.some(e => e.type === 'task.accepted');
    return { ...receipt, acceptance: accepted ? 'accepted' : 'unknown', duplicate: true, state: taskStatus(directory) };
}
export function submissionStatus(store, submissionId, runDir) {
    const { file } = submissionLocation(new ModuleStore(store).root, submissionId);
    const directory = regularPath(runDir);
    if (!fs.existsSync(file))
        return { submissionId, runDir: directory, acceptance: 'unrecorded' };
    return observeSubmission(file, submissionId, directory);
}
const interruptedSubmissions = new WeakMap();
export function submissionForError(error) {
    return error instanceof Error ? interruptedSubmissions.get(error) : undefined;
}
export async function submitTask(options) {
    const wait = { signal: options.signal };
    options.signal?.throwIfAborted();
    nativeExecutable();
    assertFrameworkNode();
    const directory = regularPath(options.runDir), store = new ModuleStore(options.store);
    if (fs.existsSync(directory) && !options.submissionId)
        fail('inputInvalid', '任务必须使用新目录，或用原 submissionId 查询同一提交');
    if (!!options.profile === !!options.retained)
        fail('inputInvalid', '需要 Profile 或工作流精确引用，不能混用');
    const profile = options.profile ? readProfile(options.profile) : undefined;
    const inherited = options.retained ? await waitForStore(() => store.resolveReference(options.retained.referenceOwner), wait) : undefined;
    if (inherited && (inherited.reference.referenceDigest !== options.retained.referenceDigest || inherited.reference.ownerId !== options.retained.taskId))
        fail('versionMismatch', '工作流引用归属不符');
    const prepared = profile ? await waitForStore(() => store.prepareProfile(profile.profile, profile.bundles), wait) : undefined;
    const compiled = inherited?.reference.plan ?? prepared.plan;
    const selected = compiled.modules.find(m => m.id === options.module);
    if (!selected)
        fail('inputInvalid', 'Profile 未选择指定模块');
    const checked = prepared?.modules.get(selected.id);
    const installation = checked?.installation ?? inherited?.installations.find(m => m.id === selected.id && m.version === selected.version);
    if (!installation)
        fail('dependencyUnavailable', '模块安装记录不可用');
    const source = checked?.inspection ?? inspect(path.join(store.root, 'packages', installation.recordDigest, 'package'));
    const operation = source.manifest.operations.find(o => o.id === options.operation);
    if (!operation)
        fail('inputInvalid', '模块没有该操作');
    assertOperationAllowed(selected.operationPolicy, operation);
    const localExtension = prepareTaskLocalExtension(options.extensionReview, store.root, source, operation);
    if (localExtension && (options.identity || options.simulation || options.retained)) {
        fail('identityDenied', '受评审扩展只接受单任务提交，身份和合成服务绑定须为空。');
    }
    const resolvedLimits = effectiveLimits(source.manifest, operation);
    if (options.identity && (operation.executor ?? 'isolated').startsWith('legacy-'))
        fail('inputInvalid', operation.executor + ' 操作不接受 --identity；身份由原执行器按输入核对');
    if ((options.simulation || options.retainedSimulation) && operation.executor === 'legacy-write-isolated')
        fail('inputInvalid', 'legacy-write-isolated 不接受合成写绑定');
    if (options.retainedIdentity && !options.retained)
        fail('inputInvalid', '只有工作流子任务可以继承其冻结的合成身份');
    if (options.identity && options.retainedIdentity)
        fail('inputInvalid', '合成身份不能重复指定');
    const identity = options.identity ? checkIdentity(readJson(options.identity)) : options.retainedIdentity ? checkIdentity(options.retainedIdentity) : undefined;
    const services = executionServices(source.manifest, operation, compiled.platformServices ?? {}, identity, compiled.services);
    const framework = frameworkDigest();
    if (services.some(s => s.provider.frameworkDigest !== framework))
        fail('versionMismatch', '平台服务与框架版本不匹配');
    if (options.retainedSimulation && !options.retained)
        fail('inputInvalid', '只有工作流子任务可以继承冻结的合成写入绑定');
    if (options.simulation && options.retainedSimulation)
        fail('inputInvalid', '合成写入绑定不能重复指定');
    if ((options.simulation || options.retainedSimulation) && (identity || services.length))
        fail('inputInvalid', '合成写入演练与作用域读取服务不能混用');
    const input = readJson(options.input);
    validateOperation(source, options.operation, 'input', input);
    const simulation = options.simulation ? requireSimulationDriver('checkSimulation')(readJson(options.simulation))
        : options.retainedSimulation ? requireSimulationDriver('checkSimulation')(structuredClone(options.retainedSimulation)) : undefined;
    const taskId = randomUUID(), submissionId = options.submissionId ?? taskId;
    const requestDigest = digest({ directory, module: selected, installation: installation.recordDigest, operation: options.operation, input, framework,
        simulation: simulation ?? null, profileDigest: compiled.digest, ...(identity ? { identity, services } : {}),
        ...(localExtension ? { localExtension: localExtension.review } : {}), ...(options.retained ? { parentWorkflow: options.retained } : {}) });
    const { directory: submissions, key: submissionKey, file: submissionFile } = submissionLocation(store.root, submissionId);
    options.signal?.throwIfAborted();
    fs.mkdirSync(submissions, { recursive: true });
    const lease = acquireLease(path.join(submissions, '.lock-' + submissionKey));
    const receipt = { submissionId, taskId, runDir: directory };
    let invoiceWrite;
    let reserved = false;
    try {
        try {
            if (fs.existsSync(submissionFile))
                return observeSubmission(submissionFile, submissionId, directory, requestDigest);
            if (fs.existsSync(directory))
                fail('inputInvalid', '新提交不能覆盖已有任务目录');
            if (isInvoiceMark(selected.id, operation.id)) {
                const scope = invoiceScope(input, identity);
                const rawApproval = process.env[writeApprovalEnv];
                invoiceWrite = { contract: invoiceWriteContract };
                invoiceReadProvider(invoiceWrite, services);
                if (rawApproval !== undefined) {
                    const approval = parseWriteApprovalRef(rawApproval);
                    verifyWriteApproval(approval, invoiceApprovalContext(submissionId, scope, input));
                    invoiceWrite.approval = approval;
                }
            }
            durableWrite(submissionFile, { ...receipt, requestDigest });
            reserved = true;
        }
        finally {
            lease.release();
        }
        fs.mkdirSync(path.dirname(directory), { recursive: true });
        fs.mkdirSync(directory);
        secureDirectory(directory);
        const reference = options.retained
            ? await waitForStore(() => store.retainTask(options.retained.referenceOwner, taskId, options.retained.referenceDigest), wait)
            : await waitForStore(() => prepared.pin(taskId, 'task'), wait);
        if (reference.plan.digest !== compiled.digest)
            fail('versionMismatch', '提交期间组合配置变化，未启动 worker');
        // A private exact package copy decouples an executing attempt from later source edits/uninstall.
        const frozenPackage = { ...source, root: path.join(directory, 'package'), digest: selected.digest };
        fs.cpSync(source.root, frozenPackage.root, { recursive: true, force: false, errorOnExist: true });
        assertPinned(frozenPackage);
        if (localExtension) {
            if (localExtension.endpoints)
                durableWrite(path.join(directory, 'extra-endpoints.json'), localExtension.endpoints);
            durableWrite(path.join(directory, 'review.json'), localExtension.review);
        }
        for (const name of ['work', 'artifacts'])
            fs.mkdirSync(path.join(directory, name));
        const body = { schemaVersion: 2, kind: 'xhy-journal-task', taskId, store: store.root, referenceDigest: reference.referenceDigest,
            module: selected.id, version: selected.version, operation: options.operation, executionBoundary: operation.executor ?? 'isolated', input, config: selected.config,
            packageDigest: selected.digest, runtime: installation.runtime, limits: resolvedLimits, frameworkDigest: framework,
            submissionId, requestDigest, ...(identity ? { identity, services } : {}), ...(simulation ? { simulation } : {}),
            ...(invoiceWrite ? { invoiceWrite } : {}), ...(localExtension ? { localExtension: localExtension.review } : {}),
            ...(options.retained ? { parentWorkflow: options.retained } : {}) };
        const plan = { ...body, planDigest: digest(body) };
        if (localExtension)
            verifyTaskLocalExtension(directory, plan, frozenPackage, 'start');
        durableWrite(path.join(directory, 'plan.json'), plan);
        const control = { taskId, pipe: '\\\\.\\pipe\\xhy-task-' + randomUUID(), token: randomUUID() + randomUUID() };
        durableWrite(path.join(directory, 'control.json'), control);
        const journal = new Journal(directory, plan);
        try {
            journal.append('task.accepted', { submissionId, requestDigest });
        }
        finally {
            journal.close();
        }
        const output = fs.openSync(path.join(directory, 'supervisor.log'), 'wx');
        let child;
        try {
            const env = cleanEnvironment(path.join(directory, 'work'));
            child = spawn(process.execPath, [path.join(frameworkRoot, 'dist/apps/supervisor/main.js'), directory], {
                cwd: directory, detached: true, windowsHide: true, stdio: ['ignore', output, output], env,
            });
        }
        finally {
            fs.closeSync(output);
        }
        let startupError = false;
        child.on('error', () => { startupError = true; });
        child.unref();
        const end = Date.now() + 10_000;
        while (Date.now() < end) {
            if (readJournal(directory, plan).events.some(e => e.type === 'state.recorded'))
                return { ...receipt, acceptance: 'accepted', state: taskStatus(directory) };
            if (startupError)
                break;
            await new Promise(resolve => setTimeout(resolve, 30));
        }
        // Acceptance is already durable; startup uncertainty must not undo it or cause resubmission.
        return { ...receipt, acceptance: 'accepted', startup: 'unknown', state: taskStatus(directory) };
    }
    catch (error) {
        if (reserved && error instanceof Error)
            interruptedSubmissions.set(error, receipt);
        throw error;
    }
}
export function taskStatus(runDir) {
    const directory = regularPath(runDir), plan = loadPlan(directory);
    const extension = plan.localExtension ? { localExtension: plan.localExtension } : {};
    let journal = readJournal(directory, plan), state = projectJournal(journal.events);
    if (!journal.events.length)
        return { taskId: plan.taskId, status: 'acceptance-unknown', cleanupStatus: 'unknown', executionBoundary: plan.executionBoundary ?? 'isolated',
            ...extension,
            ...(plan.executionBoundary === 'legacy-write-isolated' ? { writeTracking: 'legacy-executor' } : {}) };
    if (state.status === 'running') {
        const owner = processIdentity(state.supervisorPid, state.supervisorTicks);
        if (owner.state === 'exited') {
            // The supervisor may have committed its terminal snapshot during the process identity probe.
            journal = readJournal(directory, plan);
            state = projectJournal(journal.events);
            if (state.status === 'running') {
                let cleanup = fs.existsSync(path.join(directory, 'job-config.json')) ? 'unknown' : 'not-started';
                if (fs.existsSync(path.join(directory, 'job-exit.json'))) {
                    const exit = readJson(path.join(directory, 'job-exit.json')), started = state.process;
                    if (started && (exit.pid !== started.pid || exit.guardianPid !== started.guardianPid))
                        fail('versionMismatch', '清理回执绑定不一致');
                    if (exit.cleanupStatus === 'verified' && exit.activeProcesses === 0)
                        cleanup = 'verified';
                    else if (exit.created === false && exit.cleanupStatus === 'not-started')
                        cleanup = 'not-started';
                }
                state = { ...state, status: 'failed', error: { code: 'workerCrashed', phase: 'runtime', message: '任务监护进程已退出；未自动重跑' }, cleanupStatus: cleanup };
                if (storageFailureHint(directory)) {
                    state.storageStatus = 'unavailable';
                    state.error = { code: 'storageUnavailable', phase: 'runtime', message: '监护进程报告存储读写失败；恢复后检查原任务，未自动重跑。' };
                }
            }
        }
        if (owner.state === 'unknown')
            state.observation = 'supervisor-unknown';
    }
    state.effects = effectReceipts(journal.events);
    const orphan = plan.simulation && hasPendingResource(plan.store, plan.simulation, plan);
    state.unresolvedEffects = Math.max(unresolvedEffects(journal.events).length, orphan ? 1 : 0);
    if (journal.tail.length)
        state.unconfirmedTailBytes = journal.tail.length;
    if (state.status !== 'running') {
        if (state.unresolvedEffects || journal.tail.length) {
            state.status = 'needsReview';
            state.output = null;
        }
        try {
            state.artifacts = verifyArtifacts(directory, journal.events);
        }
        catch (error) {
            state.status = 'needsReview';
            state.error = publicError(error);
            state.output = null;
        }
    }
    return { ...state, ...extension, executionBoundary: plan.executionBoundary ?? 'isolated',
        ...(plan.executionBoundary === 'legacy-write-isolated' ? { writeTracking: 'legacy-executor' } : {}) };
}
export async function cancelTask(runDir) {
    const directory = regularPath(runDir), state = taskStatus(directory);
    if (state.status !== 'running')
        return state;
    const control = readJson(path.join(directory, 'control.json'));
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(control.pipe);
        let text = '', settled = false;
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('取消确认未知；请查询原任务')); }, 5000);
        socket.on('connect', () => socket.write(JSON.stringify({ token: control.token, action: 'cancel' }) + '\n'));
        socket.on('data', chunk => {
            text += chunk.toString('utf8');
            if (text.length > 4096) {
                socket.destroy();
                return;
            }
            if (text.includes('\n')) {
                settled = true;
                try {
                    resolve(JSON.parse(text));
                }
                catch (error) {
                    reject(error);
                }
                socket.end();
            }
        });
        socket.on('error', reject);
        socket.on('close', () => { clearTimeout(timer); if (!settled)
            reject(new Error('取消连接关闭，确认未知；请查询原任务')); });
    });
}
