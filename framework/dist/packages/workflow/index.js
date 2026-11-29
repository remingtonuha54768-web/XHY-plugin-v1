import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { digest } from '../protocol/json.js';
import { fail, publicError, FrameworkError } from '../protocol/errors.js';
import { compileSchema, validate } from '../protocol/schema.js';
import { ModuleStore } from '../registry/store.js';
import { readJson } from '../registry/files.js';
import { durableWrite, regularPath, atomicWrite, waitForStore } from '../registry/storage.js';
import { readProfile } from '../composition/profile.js';
import { Journal, readJournal } from '../persistence/journal.js';
import { acquireLease } from '../persistence/lease.js';
import { cleanEnvironment, processIdentity, secureDirectory } from '../windows-process/index.js';
import { assertFrameworkNode, frameworkDigest, frameworkRoot } from '../runtime/framework.js';
import { submitTask, taskStatus, cancelTask, loadPlan as loadTaskPlan } from '../supervisor/tasks.js';
import { reconcileTask } from '../supervisor/reconcile.js';
import { compileWorkflow, bindSimulations, bounded, mapValues, nodeTargets } from './definition.js';
import { selectionRecord, readSelection } from './selection.js';
import { checkIdentity } from '../services/contracts.js';
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const asJson = (value) => value;
const nodeDirectory = (directory, nodeId) => path.join(directory, 'nodes', 'n-' + nodeId);
const inputFile = (directory, nodeId) => path.join(directory, 'inputs', 'n-' + nodeId + '.json');
const expectedParent = (directory, plan, node) => ({ directory, taskId: plan.taskId, planDigest: plan.planDigest,
    nodeId: node.id, referenceOwner: plan.taskId, referenceDigest: plan.referenceDigest });
function header(events) {
    const saved = events.filter(e => e.type === 'state.recorded').at(-1)?.payload.state;
    const attempt = events.filter(e => e.type === 'attempt.started').at(-1)?.payload;
    return { ...(saved ?? { status: 'prepared', output: null, cleanupStatus: 'not-started' }), ...(attempt ?? {}) };
}
export function readWorkflow(runDir) {
    const directory = regularPath(runDir), plan = readJson(path.join(directory, 'workflow-plan.json'));
    const { planDigest, ...body } = plan;
    if (plan.schemaVersion !== 3 || plan.kind !== 'xhy-local-workflow' || digest(body) !== planDigest)
        fail('versionMismatch', '需要当前绑定结构的完整工作流计划；旧任务使用原执行器');
    return { directory, plan };
}
function reference(plan) {
    const value = readJson(regularPath(path.join(plan.store, 'references', plan.referenceDigest + '.json')));
    const { referenceDigest, ...body } = value;
    if (digest(body) !== referenceDigest || referenceDigest !== plan.referenceDigest || value.ownerId !== plan.taskId || value.kind !== 'task')
        fail('versionMismatch', '工作流精确引用证据不匹配');
    return value;
}
async function validatePlanForExecution(plan) {
    assertFrameworkNode();
    if (frameworkDigest() !== plan.frameworkDigest)
        fail('versionMismatch', '工作流必须使用原精确框架');
    const retained = await waitForStore(() => new ModuleStore(plan.store).resolveReference(plan.taskId));
    if (retained.reference.referenceDigest !== plan.referenceDigest)
        fail('versionMismatch', '工作流版本引用已变化');
    for (const node of plan.nodes.flatMap(nodeTargets)) {
        const install = retained.installations.find(p => p.id === node.module && p.recordDigest === node.recordDigest);
        if (!install || install.packageDigest !== node.packageDigest || digest(install.runtime) !== digest(node.runtime))
            fail('versionMismatch', '工作流节点的安装绑定已变化');
    }
}
export async function prepareWorkflow(options) {
    assertFrameworkNode();
    const directory = regularPath(options.runDir), store = new ModuleStore(options.store);
    if (fs.existsSync(directory))
        fail('inputInvalid', '工作流准备需要全新目录');
    const profile = readProfile(options.profile), definition = readJson(options.workflow), input = readJson(options.input);
    const identity = options.identity ? checkIdentity(readJson(options.identity)) : undefined;
    const compiled = await waitForStore(() => compileWorkflow(store, profile, definition, input, identity)), taskId = randomUUID();
    if (options.simulation)
        bindSimulations(compiled.nodes, readJson(options.simulation));
    if (identity && !compiled.nodes.flatMap(nodeTargets).some(n => n.identity))
        fail('inputInvalid', '此工作流没有需要合成身份的节点');
    if (compiled.nodes.flatMap(nodeTargets).some(n => n.services?.some(s => s.provider.frameworkDigest !== frameworkDigest())))
        fail('versionMismatch', '服务提供者与框架版本不匹配');
    const pinned = await waitForStore(() => store.pinProfile(profile.profile, taskId, 'task', profile.bundles));
    if (pinned.plan.digest !== compiled.composition.digest)
        fail('versionMismatch', '工作流准备期间组合变化');
    const body = { schemaVersion: 3, kind: 'xhy-local-workflow', taskId, store: store.root, referenceDigest: pinned.referenceDigest,
        frameworkDigest: frameworkDigest(), definition, input, nodes: compiled.nodes, order: compiled.order };
    const plan = { ...body, planDigest: digest(body) };
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.mkdirSync(directory);
    secureDirectory(directory);
    for (const name of ['nodes', 'inputs', 'launches'])
        fs.mkdirSync(path.join(directory, name));
    durableWrite(path.join(directory, 'workflow-plan.json'), plan);
    const journal = new Journal(directory, plan);
    try {
        journal.append('workflow.accepted', { referenceDigest: plan.referenceDigest, definitionId: definition.id });
    }
    finally {
        journal.close();
    }
    return { taskId, directory, status: 'prepared', planDigest: plan.planDigest, referenceDigest: pinned.referenceDigest, nodes: plan.nodes.length, maxParallel: definition.maxParallel };
}
function cancellation(directory, plan) {
    const file = regularPath(path.join(directory, 'cancel-request.json'));
    if (!fs.existsSync(file))
        return false;
    const value = readJson(file), { requestDigest, ...body } = value;
    if (digest(body) !== requestDigest || value.taskId !== plan.taskId || value.planDigest !== plan.planDigest || value.action !== 'cancel')
        fail('versionMismatch', '取消请求不属于原工作流');
    return true;
}
function preparedNode(events, nodeId) { return events.find(e => e.type === 'node.prepared' && e.payload.nodeId === nodeId); }
function readNode(directory, plan, node, events) {
    const base = { id: node.id, needs: node.needs, mode: node.mode, module: null, operation: null,
        ...(node.extension ? { extension: node.extension.name } : {}) };
    try {
        const selection = readSelection(node, events), target = selection.target;
        if (target) {
            base.module = target.module;
            base.operation = target.operation;
        }
        if (selection.record)
            base.selection = selection.record;
        const prepared = preparedNode(events, node.id), accepted = events.find(e => e.type === 'node.accepted' && e.payload.nodeId === node.id);
        const observed = events.filter(e => e.type === 'node.observed' && e.payload.nodeId === node.id).at(-1)?.payload.state;
        if (selection.record?.error) {
            if (prepared || accepted || fs.existsSync(nodeDirectory(directory, node.id)))
                fail('versionMismatch', '选择失败的扩展出现派发证据');
            return { ...base, status: 'failed', cleanupStatus: 'not-started', output: null, error: selection.record.error, reason: 'extension-selection-failed' };
        }
        if (accepted?.payload.acceptance === 'not-submitted')
            return { ...base, status: accepted.payload.status, cleanupStatus: 'not-started', reason: 'workflow-stopped-before-submission' };
        if (!prepared) {
            if (fs.existsSync(nodeDirectory(directory, node.id)))
                return { ...base, status: 'needsReview', cleanupStatus: 'unknown', error: { code: 'versionMismatch', phase: 'recovery', message: '节点目录存在但缺少派发意图' } };
            return { ...base, status: observed?.status === 'blocked' || observed?.status === 'cancelled' ? observed.status : 'queued', cleanupStatus: 'not-started', ...(observed?.reason ? { reason: observed.reason } : {}) };
        }
        if (!target)
            fail('versionMismatch', '扩展缺少持久选择记录，不能认领已准备任务');
        const originalInput = readJson(inputFile(directory, node.id));
        if (digest(originalInput) !== prepared.payload.inputDigest)
            fail('versionMismatch', '节点已冻结输入被修改');
        const childDir = nodeDirectory(directory, node.id);
        if (!fs.existsSync(path.join(childDir, 'plan.json')))
            return { ...base, status: accepted || fs.existsSync(childDir) ? 'needsReview' : 'dispatching', cleanupStatus: accepted || fs.existsSync(childDir) ? 'unknown' : 'not-started' };
        const child = loadTaskPlan(childDir), { referenceDigest: _old, ...refBody } = reference(plan);
        const expectedReference = digest({ ...refBody, kind: 'task', ownerId: child.taskId });
        if (digest(child.parentWorkflow) !== digest(expectedParent(directory, plan, node)) || child.referenceDigest !== expectedReference ||
            child.frameworkDigest !== plan.frameworkDigest || child.store !== plan.store || child.module !== target.module || child.version !== target.version ||
            child.operation !== target.operation || child.packageDigest !== target.packageDigest || digest(child.runtime) !== digest(target.runtime) ||
            digest(child.config) !== digest(target.config) || digest(child.limits) !== digest(target.limits) || digest(child.input) !== prepared.payload.inputDigest ||
            digest(child.simulation ?? null) !== digest(node.simulation ?? null) ||
            digest(child.identity ?? null) !== digest(target.identity ?? null) || digest(child.services ?? []) !== digest(target.services ?? []) ||
            child.submissionId !== prepared.payload.submissionId || (accepted?.payload.taskId && accepted.payload.taskId !== child.taskId))
            fail('versionMismatch', '节点任务不属于原工作流意图或精确版本');
        const childState = taskStatus(childDir), raw = childState.status;
        const startupUnknown = raw === 'prepared' || raw === 'acceptance-unknown';
        const status = raw === 'running' ? 'running' : startupUnknown || childState.cleanupStatus === 'unknown' ? 'needsReview' : raw;
        const output = status === 'completed' ? bounded(childState.output) : null;
        if (status === 'completed')
            validate(compileSchema(node.outputSchema), output, '节点提交结果');
        return { ...base, status, taskId: child.taskId, cleanupStatus: startupUnknown ? 'unknown' : childState.cleanupStatus ?? 'unknown', output,
            ...(startupUnknown ? { observation: 'startup-unknown' } : {}),
            outputDigest: output === null ? null : digest(output), progress: childState.progress ?? null, artifacts: childState.artifacts ?? [],
            effects: childState.effects ?? [], unresolvedEffects: childState.unresolvedEffects ?? 0,
            journal: childState.journal ?? null, error: childState.error ?? null };
    }
    catch (error) {
        return { ...base, status: 'needsReview', cleanupStatus: 'unknown', output: null, error: asJson(publicError(error)) };
    }
}
function observedNodes(directory, plan, events) {
    const nodes = plan.nodes.map(n => readNode(directory, plan, n, events));
    for (const node of plan.nodes.filter(n => n.extension)) {
        const current = nodes.find(n => n.id === node.id), record = current.selection;
        if (!record || node.needs.some(id => nodes.find(n => n.id === id)?.status !== 'completed'))
            continue;
        try {
            const properties = mapValues(node.extension.properties, plan.input, id => nodes.find(n => n.id === id).output);
            if (digest(properties) !== record.propertiesDigest)
                fail('versionMismatch', '扩展选择属性与已验证上游不符');
        }
        catch (error) {
            Object.assign(current, { status: 'needsReview', output: null, error: asJson(publicError(error)) });
        }
    }
    return nodes;
}
function authoritativeResult(plan, nodes) {
    const required = nodes.filter(n => n.mode !== 'observe');
    if (required.some(n => n.status === 'needsReview'))
        return { status: 'needsReview', output: null };
    if (required.some(n => ['failed', 'blocked', 'cancelled'].includes(n.status)))
        return { status: 'failed', output: null };
    if (required.some(n => n.status !== 'completed'))
        return { status: 'pending', output: null };
    const output = mapValues(plan.definition.outputs, plan.input, id => nodes.find(n => n.id === id).output);
    validate(compileSchema(plan.definition.outputSchema), output, '工作流输出');
    return { status: 'completed', output, outputDigest: digest(output) };
}
function readState(directory, plan, events, tailBytes = 0) {
    const state = header(events), nodes = observedNodes(directory, plan, events);
    const cancelRequested = cancellation(directory, plan) || events.some(e => e.type === 'workflow.cancel.requested');
    let status = state.status;
    if (status === 'running') {
        const owner = processIdentity(state.supervisorPid, state.supervisorTicks);
        if (owner.state === 'exited')
            status = 'interrupted';
        else if (owner.state === 'unknown')
            state.observation = 'supervisor-unknown';
    }
    if (status === 'completed' && nodes.some(n => n.mode === 'observe' ? !['completed', 'failed', 'blocked', 'cancelled'].includes(n.status) || !['verified', 'not-started'].includes(n.cleanupStatus) : n.status !== 'completed'))
        status = 'needsReview';
    if (tailBytes)
        status = 'needsReview';
    let output = null, result;
    try {
        result = authoritativeResult(plan, nodes);
    }
    catch (error) {
        result = { status: 'needsReview', output: null, error: asJson(publicError(error)) };
        status = 'needsReview';
    }
    if (status === 'completed') {
        try {
            if (result.status !== 'completed')
                fail('versionMismatch', '权威结果尚未完成');
            output = result.output;
            if (state.outputDigest !== digest(output))
                fail('versionMismatch', '工作流输出摘要不匹配');
        }
        catch (error) {
            status = 'needsReview';
            state.error = asJson(publicError(error));
            output = null;
        }
    }
    return { ...state, taskId: plan.taskId, planDigest: plan.planDigest, status, output, result, nodes, cancelRequested,
        observationErrors: nodes.filter(n => n.mode === 'observe' && ['failed', 'blocked', 'cancelled', 'needsReview'].includes(n.status)).map(n => ({ id: n.id, status: n.status, error: n.error ?? null, reason: n.reason ?? null })),
        activeNodes: nodes.filter(n => n.status === 'running').length, needsReviewNodes: nodes.filter(n => n.status === 'needsReview').length,
        ...(tailBytes ? { unconfirmedTailBytes: tailBytes } : {}), journal: { sequence: events.at(-1)?.sequence ?? 0, hash: events.at(-1)?.eventHash ?? null } };
}
export function workflowStatus(runDir) {
    const { directory, plan } = readWorkflow(runDir), journal = readJournal(directory, plan);
    if (!journal.events.some(e => e.type === 'workflow.accepted'))
        return { taskId: plan.taskId, status: 'acceptance-unknown' };
    const state = readState(directory, plan, journal.events, journal.tail.length);
    if (state.status !== 'interrupted')
        return state;
    // The controller can commit its terminal record between reading the journal and probing its exit.
    const latest = readJournal(directory, plan);
    if (latest.events.at(-1)?.eventHash === journal.events.at(-1)?.eventHash && latest.tail.equals(journal.tail))
        return state;
    return readState(directory, plan, latest.events, latest.tail.length);
}
export function cancelWorkflow(runDir) {
    const { directory, plan } = readWorkflow(runDir), state = workflowStatus(directory);
    if (['completed', 'failed', 'cancelled'].includes(state.status))
        return state;
    const body = { taskId: plan.taskId, planDigest: plan.planDigest, action: 'cancel' }, file = path.join(directory, 'cancel-request.json');
    if (!fs.existsSync(file)) {
        try {
            durableWrite(file, { ...body, requestDigest: digest(body) });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
    }
    cancellation(directory, plan);
    return { taskId: plan.taskId, cancellation: 'requested', resumeRequired: state.status === 'interrupted' || state.status === 'prepared' };
}
export async function launchWorkflow(runDir, mode) {
    const { directory, plan } = readWorkflow(runDir);
    await validatePlanForExecution(plan);
    const launchLease = acquireLease(path.join(directory, '.launcher'), true);
    try {
        const current = workflowStatus(directory);
        if (current.status === 'completed' || current.status === 'cancelled' || current.status === 'failed')
            return current;
        const journal = new Journal(directory, plan, mode === 'resume');
        let launchId;
        try {
            if (!journal.events.some(e => e.type === 'workflow.accepted'))
                fail('effectUnknown', '工作流尚无持久接受记录，未启动');
            const old = header(journal.events);
            if (old.supervisorPid && processIdentity(old.supervisorPid, old.supervisorTicks).state !== 'exited')
                fail('storeBusy', '原工作流监护进程存活或状态未知');
            if (mode === 'start' && journal.events.some(e => e.type === 'workflow.launch.requested'))
                fail('inputInvalid', '已有启动意图；请检查原工作流后显式 resume');
            launchId = randomUUID();
            journal.append('workflow.launch.requested', { launchId, mode });
        }
        finally {
            journal.close();
        }
        const log = fs.openSync(path.join(directory, 'launches', launchId + '.log'), 'wx');
        let child;
        try {
            child = spawn(process.execPath, [path.join(frameworkRoot, 'dist/apps/workflow/main.js'), directory, launchId], {
                cwd: directory, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: cleanEnvironment(directory),
            });
        }
        finally {
            fs.closeSync(log);
        }
        let spawnFailed = false;
        child.once('error', () => { spawnFailed = true; });
        child.unref();
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !spawnFailed) {
            const state = workflowStatus(directory);
            if (state.launchId === launchId)
                return { taskId: plan.taskId, launchId, acceptance: 'accepted', state };
            await delay(40);
        }
        return { taskId: plan.taskId, launchId, acceptance: 'accepted', startup: 'unknown', state: workflowStatus(directory) };
    }
    finally {
        launchLease.release();
    }
}
function compactNode(node) {
    const result = { id: node.id, mode: node.mode, status: node.status, cleanupStatus: node.cleanupStatus ?? 'unknown' };
    for (const key of ['taskId', 'outputDigest', 'error', 'reason', 'effects', 'unresolvedEffects'])
        if (node[key] !== undefined)
            result[key] = node[key];
    return result;
}
/** Durable scheduler: each node uses the existing task launcher/Job/journal; accepted nodes are only observed, never rerun. */
export async function runWorkflow(runDir, launchId) {
    const { directory, plan } = readWorkflow(runDir);
    await validatePlanForExecution(plan);
    const journal = new Journal(directory, plan, true);
    let state = {};
    try {
        const requested = journal.events.filter(e => e.type === 'workflow.launch.requested').at(-1);
        if (!journal.events.some(e => e.type === 'workflow.accepted') || !requested || requested.payload.launchId !== launchId || journal.events.some(e => e.type === 'attempt.started' && e.payload.launchId === launchId))
            fail('storeBusy', '工作流启动代次已失效、未接受或已执行');
        const identity = processIdentity(process.pid);
        if (identity.state !== 'alive' || !identity.ticks)
            fail('isolationUnavailable', '无法固定工作流监护进程实例');
        const prior = header(journal.events);
        if (prior.supervisorPid && processIdentity(prior.supervisorPid, prior.supervisorTicks).state !== 'exited')
            fail('storeBusy', '原工作流监护实例未确认退出');
        state = { taskId: plan.taskId, status: 'running', launchId, supervisorPid: process.pid, supervisorTicks: identity.ticks,
            output: null, cleanupStatus: 'pending', failurePolicy: plan.definition.failurePolicy, maxParallel: plan.definition.maxParallel };
        journal.append('attempt.started', { launchId, supervisorPid: process.pid, supervisorTicks: identity.ticks, mode: requested.payload.mode });
        const save = () => { journal.append('state.recorded', { state: structuredClone(state) }); try {
            atomicWrite(path.join(directory, 'workflow-state.json'), state);
        }
        catch { } };
        const observe = (nodes) => {
            for (const node of nodes) {
                const last = journal.events.filter(e => e.type === 'node.observed' && e.payload.nodeId === node.id).at(-1)?.payload.state;
                const brief = compactNode(node);
                if (digest(last ?? null) !== digest(brief))
                    journal.append('node.observed', { nodeId: node.id, state: brief });
            }
        };
        save();
        // Only explicit resume performs read-only repair of original child evidence. Never restart a child worker.
        if (requested.payload.mode === 'resume')
            for (const node of plan.nodes) {
                const observed = readNode(directory, plan, node, journal.events);
                if (!observed.taskId || observed.status === 'running' || observed.status === 'completed' || observed.observation === 'startup-unknown')
                    continue;
                try {
                    await reconcileTask(nodeDirectory(directory, node.id));
                }
                catch { /* Keep conservative child status for independent branch scheduling. */ }
            }
        if (requested.payload.mode === 'resume')
            for (const node of plan.nodes) {
                if (preparedNode(journal.events, node.id))
                    continue;
                const observed = readNode(directory, plan, node, journal.events);
                if (observed.status === 'blocked')
                    journal.append('node.observed', { nodeId: node.id, state: { status: 'queued', cleanupStatus: 'not-started' } });
            }
        const cancelSent = new Set(), attempted = new Set();
        while (true) {
            journal.lease.assert();
            let nodes = observedNodes(directory, plan, journal.events);
            for (const node of nodes)
                if (node.taskId && !journal.events.some(e => e.type === 'node.accepted' && e.payload.nodeId === node.id)) {
                    journal.append('node.accepted', { nodeId: node.id, taskId: node.taskId, acceptance: 'adopted' });
                }
            observe(nodes); // Commit verified predecessor completion before a dependent selection or dispatch.
            const cancelled = cancellation(directory, plan) || journal.events.some(e => e.type === 'workflow.cancel.requested');
            if (cancelled && !journal.events.some(e => e.type === 'workflow.cancel.requested'))
                journal.append('workflow.cancel.requested', { launchId });
            const failed = nodes.some(n => n.mode !== 'observe' && ['failed', 'cancelled', 'blocked', 'needsReview'].includes(n.status));
            const stopNew = cancelled || (failed && plan.definition.failurePolicy === 'failFast');
            for (const node of nodes)
                if (node.status === 'running' && stopNew && !cancelSent.has(node.id)) {
                    cancelSent.add(node.id);
                    try {
                        await cancelTask(nodeDirectory(directory, node.id));
                    }
                    catch (error) {
                        state.cancellationError = asJson(publicError(error));
                    }
                }
            // Unknown cleanup/startup reserves capacity: a late child may still be alive.
            const uncertain = nodes.filter(n => n.status === 'needsReview' && n.cleanupStatus === 'unknown').length;
            let active = nodes.filter(n => n.status === 'running').length + uncertain, dispatched = false;
            for (const id of plan.order) {
                const node = plan.nodes.find(n => n.id === id), current = nodes.find(n => n.id === id);
                if (!['queued', 'dispatching'].includes(current.status))
                    continue;
                const parents = node.needs.map(parent => nodes.find(n => n.id === parent));
                const unavailable = parents.some(p => ['failed', 'cancelled', 'blocked', 'needsReview'].includes(p.status));
                const capacityUnknown = uncertain >= plan.definition.maxParallel;
                if (stopNew || unavailable || capacityUnknown) {
                    // A persisted dispatch intent may already have been accepted: inspect/adopt before marking it blocked.
                    if (current.status === 'dispatching') {
                        const index = regularPath(path.join(plan.store, 'submissions', digest({ submissionId: 'wf-' + plan.taskId + '.' + node.id }) + '.json'));
                        if (fs.existsSync(index)) {
                            journal.append('node.accepted', { nodeId: id, taskId: readJson(index).taskId, acceptance: 'unknown' });
                            continue;
                        }
                    }
                    journal.append('node.observed', { nodeId: id, state: { status: cancelled ? 'cancelled' : 'blocked', cleanupStatus: 'not-started', reason: cancelled ? 'workflow-cancelled' : stopNew ? 'fail-fast' : unavailable ? 'upstream-unavailable' : 'capacity-unknown' } });
                    // Prepared but proven unsubmitted nodes also need a durable terminal record.
                    if (current.status === 'dispatching')
                        journal.append('node.accepted', { nodeId: id, taskId: '', acceptance: 'not-submitted', status: cancelled ? 'cancelled' : 'blocked' });
                    continue;
                }
                if (active >= plan.definition.maxParallel || parents.some(p => p.status !== 'completed') || attempted.has(id))
                    continue;
                if (node.extension) {
                    const properties = mapValues(node.extension.properties, plan.input, parent => nodes.find(n => n.id === parent).output);
                    const existing = readSelection(node, journal.events).record;
                    if (!existing)
                        journal.append('extension.resolved', selectionRecord(node, properties));
                    else if (existing.propertiesDigest !== digest(properties))
                        fail('versionMismatch', '恢复后的扩展选择属性已变化');
                }
                const target = readSelection(node, journal.events).target;
                if (!target) {
                    dispatched = true;
                    break;
                } // Selection failure is terminal for this node; re-evaluate failure policy.
                let prepared = preparedNode(journal.events, id);
                const value = mapValues(node.inputs, plan.input, parent => nodes.find(n => n.id === parent).output);
                validate(compileSchema(node.inputSchema), value, '节点输入');
                if (prepared && prepared.payload.inputDigest !== digest(value))
                    fail('versionMismatch', '恢复后的节点输入与派发意图不同');
                if (!prepared) {
                    const file = inputFile(directory, id);
                    if (fs.existsSync(file)) {
                        if (digest(readJson(file)) !== digest(value))
                            fail('versionMismatch', '孤立节点输入与计划不符');
                    }
                    else
                        durableWrite(file, value);
                    prepared = journal.append('node.prepared', { nodeId: id, inputDigest: digest(value), submissionId: 'wf-' + plan.taskId + '.' + id });
                }
                attempted.add(id);
                try {
                    const accepted = await submitTask({ store: plan.store, module: target.module, operation: target.operation, input: inputFile(directory, id),
                        runDir: nodeDirectory(directory, id), submissionId: prepared.payload.submissionId, retained: expectedParent(directory, plan, node),
                        retainedIdentity: target.identity, retainedSimulation: node.simulation });
                    if (!journal.events.some(e => e.type === 'node.accepted' && e.payload.nodeId === id))
                        journal.append('node.accepted', { nodeId: id, taskId: accepted.taskId, acceptance: accepted.acceptance });
                }
                catch (error) {
                    journal.append('node.accepted', { nodeId: id, taskId: '', acceptance: 'unknown', error: asJson(publicError(error)) });
                }
                active++;
                dispatched = true;
                break; // Observe completion/failure before any further admission, including failFast.
            }
            nodes = observedNodes(directory, plan, journal.events);
            observe(nodes);
            if (nodes.some(n => n.status === 'running') || dispatched) {
                await delay(100);
                continue;
            }
            if (nodes.some(n => ['queued', 'dispatching'].includes(n.status))) {
                // Re-evaluate newly blocked dependencies without inventing an input or successful empty result.
                if (nodes.some(n => n.status === 'dispatching' && attempted.has(n.id))) {
                    state.status = 'needsReview';
                    break;
                }
                continue;
            }
            state.nodes = nodes.map(compactNode);
            state.cancelRequested = cancelled;
            state.cleanupStatus = nodes.every(n => ['verified', 'not-started'].includes(n.cleanupStatus)) ? 'verified' : 'unknown';
            state.status = nodes.some(n => n.status === 'needsReview') || state.cleanupStatus === 'unknown' ? 'needsReview' : cancelled ? 'cancelled' : nodes.filter(n => n.mode !== 'observe').every(n => n.status === 'completed') ? 'completed' : 'failed';
            if (state.status === 'completed') {
                const output = mapValues(plan.definition.outputs, plan.input, id => nodes.find(n => n.id === id).output);
                validate(compileSchema(plan.definition.outputSchema), output, '工作流输出');
                state.output = output;
                state.outputDigest = digest(output);
            }
            break;
        }
        state.finishedAt = new Date().toISOString();
        save();
        return workflowStatus(directory);
    }
    catch (error) {
        if (state.launchId) {
            state.status = 'needsReview';
            state.output = null;
            state.cleanupStatus = 'unknown';
            state.error = asJson(publicError(error));
            journal.append('state.recorded', { state });
        }
        throw error;
    }
    finally {
        journal.close();
    }
}
