import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadPlan, frameworkDigest } from './tasks.js';
import { Journal, projectJournal } from '../persistence/journal.js';
import { verifyArtifacts } from '../persistence/artifacts.js';
import { EffectCoordinator, effectAllowsTaskOutput, unresolvedEffects, effectReceipts } from '../persistence/effects.js';
import { ModuleStore } from '../registry/store.js';
import { inspect } from '../registry/index.js';
import { readJson } from '../registry/files.js';
import { regularPath, atomicWrite, waitForStore } from '../registry/storage.js';
import { verifyRuntime } from '../registry/runtime.js';
import { processIdentity } from '../windows-process/index.js';
import { fail } from '../protocol/errors.js';
import { digest } from '../protocol/json.js';
import { executionServices } from '../services/contracts.js';
import { reconcileInvoiceWrite } from './invoice-recovery.js';
import { verifyTaskLocalExtension } from './local-extension-task.js';
/** Explicit local repair/reconciliation, never a worker restart or send retry. */
export async function reconcileTask(runDir) {
    const directory = regularPath(runDir), plan = loadPlan(directory);
    if (plan.frameworkDigest !== frameworkDigest())
        fail('versionMismatch', '核验需要原精确框架，不能改绑旧任务');
    const store = new ModuleStore(plan.store), retained = await waitForStore(() => store.resolveReference(plan.taskId));
    if (retained.reference.referenceDigest !== plan.referenceDigest)
        fail('versionMismatch', '任务精确引用不匹配');
    verifyRuntime(plan.runtime);
    const module = inspect(path.join(directory, 'package'));
    if (module.digest !== plan.packageDigest)
        fail('versionMismatch', '任务模块包摘要变化');
    verifyTaskLocalExtension(directory, plan, module, 'reconcile');
    if (plan.invoiceWrite) {
        const operation = module.manifest.operations.find(item => item.id === plan.operation);
        if (!operation)
            fail('versionMismatch', '原开票操作不可用。');
        const services = executionServices(module.manifest, operation, retained.reference.plan.platformServices ?? {}, plan.identity, retained.reference.plan.services);
        if (digest(services) !== digest(plan.services ?? []))
            fail('versionMismatch', '回查服务与原任务引用不一致。');
    }
    const journal = new Journal(directory, plan, true);
    try {
        const state = projectJournal(journal.events);
        if (state.status === 'running' && processIdentity(state.supervisorPid, state.supervisorTicks).state !== 'exited')
            fail('storeBusy', '监护进程仍存活或状态未知');
        const artifacts = verifyArtifacts(directory, journal.events);
        let cleanup = state.cleanupStatus ?? 'unknown';
        const exitFile = regularPath(path.join(directory, 'job-exit.json'));
        if (fs.existsSync(exitFile)) {
            const exit = readJson(exitFile), process = state.process;
            if (process && (exit.pid !== process.pid || exit.guardianPid !== process.guardianPid))
                fail('versionMismatch', '清理回执不属于原调用');
            if (exit.cleanupStatus === 'verified' && exit.activeProcesses === 0)
                cleanup = 'verified';
            else if (exit.created === false && exit.cleanupStatus === 'not-started')
                cleanup = 'not-started';
            else
                cleanup = 'unknown';
        }
        else if (fs.existsSync(path.join(directory, 'job-config.json')))
            cleanup = 'unknown';
        const confirmed = cleanup === 'verified' || cleanup === 'not-started';
        const coordinator = plan.simulation ? new EffectCoordinator(journal, store, plan.simulation, plan.frameworkDigest, plan.referenceDigest) : null;
        await coordinator?.reconcile(confirmed);
        const readRequests = confirmed ? await reconcileInvoiceWrite(plan, journal) : 0;
        const pending = unresolvedEffects(journal.events), effects = effectReceipts(journal.events);
        const previousStatus = state.status;
        if (state.status === 'prepared') {
            state.executionStatus = 'failed';
            state.status = 'failed';
        }
        if (state.status === 'running') {
            state.executionStatus = 'failed';
            state.status = 'failed';
        }
        if (pending.length || !confirmed)
            state.status = 'needsReview';
        else if (state.executionStatus === 'completed' && Object.hasOwn(state, 'candidateOutput') && effects.every(e => effectAllowsTaskOutput(e, Boolean(plan.simulation)))) {
            const readback = plan.invoiceWrite ? projectJournal(journal.events).invoiceReadback : undefined;
            state.status = 'completed';
            state.output = readback ?? state.candidateOutput;
        }
        else if (state.status === 'needsReview')
            state.status = state.cancelRequested ? 'cancelled' : 'failed';
        if (state.status === 'completed')
            state.error = null;
        state.cleanupStatus = cleanup;
        state.effects = effects;
        state.artifacts = artifacts;
        state.reconciledAt = new Date().toISOString();
        state.recovery = { attemptId: randomUUID(), mode: 'verification-only', previousStatus: previousStatus ?? null, sentRequests: 0,
            ...(plan.localExtension ? { localExtensionVerified: true } : {}),
            ...(plan.invoiceWrite ? { readRequests } : {}) };
        delete state.journal;
        journal.append('task.reconciled', state.recovery);
        journal.append('state.recorded', { state });
        await coordinator?.retireResolved(true);
        try {
            atomicWrite(path.join(directory, 'state.json'), state);
        }
        catch { }
        return projectJournal(journal.events);
    }
    finally {
        journal.close();
    }
}
