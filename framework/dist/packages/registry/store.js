import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import semver from 'semver';
import { diagnostic, fail } from '../protocol/errors.js';
import { digest, freezeJson, canonicalJson } from '../protocol/json.js';
import { contract, validate } from '../protocol/schema.js';
import { compileProfile } from '../composition/profile.js';
import { assertPinned, inspect, HOST_API } from './index.js';
import { packagePath } from './files.js';
import { pinRuntime, verifyRuntime } from './runtime.js';
import { atomicWrite, durableWrite, initializeStore, internalPath, lockStatus, readHeader, readSealed, recoverLock, regularPath, renameStorePath, waitForStore, withStoreLock } from './storage.js';
import { readJournal, projectJournal } from '../persistence/journal.js';
import { leaseStatus } from '../persistence/lease.js';
const stateValidator = contract('registry-state'), installationValidator = contract('installation'), referenceValidator = contract('registry-reference');
const hashPattern = /^[a-f0-9]{64}$/;
const key = (value) => value.id + '@' + value.version;
const validId = (id) => /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(id) && id.length <= 100;
function selector(value) {
    if (!validId(value.id) || semver.valid(value.version) !== value.version || !hashPattern.test(value.recordDigest)) {
        fail('inputInvalid', '需要精确模块 ID、版本和安装记录摘要');
    }
}
function ownerId(value) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value))
        fail('inputInvalid', '引用 owner 只接受 1–128 位字母、数字、点、下划线和连字符');
}
function contains(parent, child) {
    const relative = path.relative(parent, child);
    return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
/** Trusted local registry; no business imports, no lifecycle scripts, no implicit task execution. */
export class ModuleStore {
    root;
    constructor(root) {
        if (!root || typeof root !== 'string')
            fail('inputInvalid', '需要显式模块仓库目录');
        this.root = regularPath(root);
    }
    initialize(ifMissing = false) {
        const header = initializeStore(this.root, ifMissing);
        if (ifMissing)
            this.#catalog();
        return header;
    }
    status() {
        const catalog = this.#catalog();
        return { storeId: catalog.storeId, revision: catalog.revision, installed: catalog.modules.filter(m => m.state === 'installed').length,
            activeReferences: catalog.references.filter(r => r.active).length, lock: lockStatus(this.root) };
    }
    recoverLock(token) { return recoverLock(this.root, token); }
    #catalog() {
        const header = readHeader(this.root);
        try {
            const value = readSealed(internalPath(this.root, 'catalog.json'));
            validate(stateValidator, value, '仓库目录');
            const { catalogDigest, ...body } = value;
            if (value.storeId !== header.storeId || catalogDigest !== digest(body))
                throw Error();
            if (new Set(value.modules.map(key)).size !== value.modules.length || new Set(value.references.map(r => r.ownerId)).size !== value.references.length)
                throw Error();
            for (const module of value.modules)
                selector(module);
            return value;
        }
        catch {
            fail('storeCorrupt', '仓库目录损坏、摘要失配或存在重复版本；未自动重建');
        }
    }
    #commit(catalog) {
        catalog.revision++;
        const { catalogDigest: _previous, ...body } = catalog;
        catalog.catalogDigest = digest(body);
        validate(stateValidator, catalog, '仓库目录');
        atomicWrite(internalPath(this.root, 'catalog.json'), catalog);
    }
    #entry(catalog, pin, existing = true) {
        selector(pin);
        const entry = catalog.modules.find(m => key(m) === key(pin));
        if (!entry || entry.recordDigest !== pin.recordDigest)
            fail('versionMismatch', '模块版本或安装记录摘要不匹配');
        if (existing && entry.state !== 'installed')
            fail('dependencyUnavailable', '所需模块已卸载，未选择其他版本');
        return entry;
    }
    #readInstallation(pin) {
        selector(pin);
        const folder = 'packages/' + pin.recordDigest;
        let record;
        try {
            record = readSealed(internalPath(this.root, folder + '/installation.json'));
            validate(installationValidator, record, '安装记录');
            const { recordDigest, ...body } = record;
            if (digest(body) !== recordDigest || recordDigest !== pin.recordDigest || key(record) !== key(pin) || digest(record.files) !== record.packageDigest)
                throw Error();
        }
        catch {
            fail('versionMismatch', '固定安装记录缺失或损坏');
        }
        return freezeJson(record);
    }
    #load(pin) {
        const record = this.#readInstallation(pin);
        const inspection = inspect(internalPath(this.root, 'packages/' + pin.recordDigest + '/package'));
        if (inspection.digest !== record.packageDigest || key(inspection.manifest) !== key(record) || inspection.manifest.runtime.kind !== record.runtime.kind)
            fail('versionMismatch', '安装包与固定记录不一致');
        verifyRuntime(record.runtime);
        return { installation: record, inspection };
    }
    list(filter = {}) {
        if ((filter.id !== undefined && !validId(filter.id)) ||
            (filter.version !== undefined && (!filter.id || semver.valid(filter.version) !== filter.version)))
            fail('inputInvalid', '需要规范的模块 ID 和精确版本');
        return this.#catalog().modules.filter(entry => (!filter.id || entry.id === filter.id) && (!filter.version || entry.version === filter.version)).map(entry => {
            if (entry.state === 'removed')
                return { ...entry, status: 'removed' };
            try {
                const { installation } = this.#load(entry);
                return { ...entry, status: entry.enabled ? 'available' : 'disabled', packageDigest: installation.packageDigest, runtime: installation.runtime };
            }
            catch (error) {
                return { ...entry, status: 'unavailable', error: diagnostic(error) };
            }
        });
    }
    #prepareInstall(source, options) {
        const origin = regularPath(source);
        if (contains(origin, this.root) || contains(this.root, origin))
            fail('inputInvalid', '安装来源与仓库目录不能重叠');
        const catalog = this.#catalog(), checked = inspect(origin);
        if (semver.valid(checked.manifest.version) !== checked.manifest.version)
            fail('manifestInvalid', '模块必须声明规范的精确版本');
        if (options.packageDigest && options.packageDigest !== checked.digest)
            fail('versionMismatch', '安装来源不符合指定的包摘要');
        const runtime = pinRuntime(checked.manifest.runtime, options.executable);
        const body = { schemaVersion: 1, id: checked.manifest.id, version: checked.manifest.version, packageDigest: checked.digest,
            hostApi: HOST_API, dependencyMode: 'prepacked', files: checked.files, runtime };
        const record = { ...body, recordDigest: digest(body) };
        validate(installationValidator, record, '安装记录');
        const previous = catalog.modules.find(m => key(m) === key(record));
        if (previous && previous.recordDigest !== record.recordDigest)
            fail('dependencyConflict', '同一模块版本已经绑定其他内容或解释器；请发布新版本');
        if (previous?.state === 'installed')
            return { record, storeId: catalog.storeId };
        const stage = internalPath(this.root, '.staging/' + randomUUID());
        fs.mkdirSync(stage);
        try {
            const packageRoot = path.join(stage, 'package');
            fs.mkdirSync(packageRoot);
            for (const [relative, expected] of Object.entries(record.files)) {
                const bytes = fs.readFileSync(packagePath(origin, relative));
                if (createHash('sha256').update(bytes).digest('hex') !== expected)
                    fail('versionMismatch', '复制期间安装来源发生变化');
                const file = path.join(packageRoot, relative);
                fs.mkdirSync(path.dirname(file), { recursive: true });
                const fd = fs.openSync(file, 'wx');
                try {
                    fs.writeFileSync(fd, bytes);
                    fs.fsyncSync(fd);
                }
                finally {
                    fs.closeSync(fd);
                }
            }
            assertPinned(checked);
            assertPinned({ ...checked, root: packageRoot });
            verifyRuntime(runtime);
            durableWrite(path.join(stage, 'installation.json'), record);
            return { record, storeId: catalog.storeId, stage };
        }
        catch (error) {
            this.#discardStage(stage);
            throw error;
        }
    }
    #discardStage(stage) {
        if (stage) {
            try {
                fs.rmSync(regularPath(stage), { recursive: true, force: true });
            }
            catch { /* A leftover stage never publishes an installation. */ }
        }
    }
    #publishInstall({ record, storeId, stage }) {
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog();
            if (catalog.storeId !== storeId)
                fail('versionMismatch', '安装准备期间模块仓库发生变化');
            const previous = catalog.modules.find(m => key(m) === key(record));
            if (previous && previous.recordDigest !== record.recordDigest)
                fail('dependencyConflict', '同一模块版本已经绑定其他内容或解释器；请发布新版本');
            if (previous?.state === 'installed') {
                return { status: 'already-installed', enabled: previous.enabled, ...record };
            }
            const target = internalPath(this.root, 'packages/' + record.recordDigest);
            if (fs.existsSync(target))
                this.#load(record); // Matching orphan from a prior interrupted catalog commit.
            else {
                if (!stage)
                    fail('versionMismatch', '安装准备期间模块已卸载，请重新检查后安装');
                renameStorePath(regularPath(stage), regularPath(target));
            }
            if (previous) {
                previous.enabled = true;
                previous.state = 'installed';
            }
            else
                catalog.modules.push({ id: record.id, version: record.version, recordDigest: record.recordDigest, enabled: true, state: 'installed' });
            this.#commit(catalog);
            return { status: 'installed', enabled: true, ...freezeJson(record) };
        });
    }
    install(source, options = {}) {
        const prepared = this.#prepareInstall(source, options);
        try {
            const result = this.#publishInstall(prepared);
            if (result.status === 'already-installed')
                this.#load(result);
            return result;
        }
        finally {
            this.#discardStage(prepared.stage);
        }
    }
    async installWhenAvailable(source, options = {}) {
        const prepared = this.#prepareInstall(source, options);
        try {
            const result = await waitForStore(() => this.#publishInstall(prepared));
            if (result.status === 'already-installed')
                this.#load(result);
            return result;
        }
        finally {
            this.#discardStage(prepared.stage);
        }
    }
    #setEnabled(pin, enabled) {
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog(), entry = this.#entry(catalog, pin);
            if (enabled)
                this.#readInstallation(entry);
            if (entry.enabled !== enabled) {
                entry.enabled = enabled;
                this.#commit(catalog);
            }
            return { ...entry, status: enabled ? 'enabled' : 'disabled' };
        });
    }
    setEnabled(pin, enabled) {
        this.#entry(this.#catalog(), pin);
        if (enabled)
            this.#load(pin);
        return this.#setEnabled(pin, enabled);
    }
    async setEnabledWhenAvailable(pin, enabled) {
        this.#entry(this.#catalog(), pin);
        if (enabled)
            this.#load(pin);
        return waitForStore(() => this.#setEnabled(pin, enabled));
    }
    resolve(pin) {
        return withStoreLock(this.root, () => {
            const entry = this.#entry(this.#catalog(), pin);
            if (!entry.enabled)
                fail('dependencyUnavailable', '模块已停用，只能通过原引用解析');
            return this.#load(entry).installation;
        });
    }
    explain(profile, bundles = [], override) {
        return this.prepareProfile(profile, bundles, override).plan;
    }
    pinProfile(profile, owner, kind, bundles = [], override) {
        return this.prepareProfile(profile, bundles, override).pin(owner, kind);
    }
    prepareProfile(profile, bundles = [], override) {
        const snapshot = withStoreLock(this.root, () => this.#catalog());
        const candidates = new Map(snapshot.modules.filter(m => m.state === 'installed' && m.enabled).map(m => [key(m), m]));
        const modules = new Map();
        const plan = compileProfile(profile, (id, version) => {
            const entry = candidates.get(key({ id, version }));
            if (!entry)
                return undefined;
            let loaded;
            try {
                loaded = this.#load(entry);
            }
            catch {
                return undefined;
            } // An enabled but broken package is unavailable to composition.
            modules.set(id, loaded);
            return loaded.inspection;
        }, bundles, override);
        const pins = plan.modules.map(({ id, version }) => ({ id, version, recordDigest: modules.get(id).installation.recordDigest }));
        return {
            plan,
            modules: modules,
            pin: (owner, kind) => this.#pinPreparedProfile(snapshot.storeId, plan, pins, owner, kind),
        };
    }
    #pinPreparedProfile(storeId, plan, pins, owner, kind) {
        ownerId(owner);
        if (!['task', 'pending'].includes(kind))
            fail('inputInvalid', '引用类型必须为 task 或 pending');
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog();
            if (catalog.storeId !== storeId)
                fail('versionMismatch', '组合准备期间模块仓库发生变化');
            for (const [index, pin] of pins.entries()) {
                const entry = this.#entry(catalog, pin);
                if (!entry.enabled)
                    fail('dependencyUnavailable', '组合准备期间模块已停用：' + pin.id);
                if (this.#readInstallation(entry).packageDigest !== plan.modules[index].digest)
                    fail('versionMismatch', '组合准备期间安装包摘要变化：' + pin.id);
            }
            const body = { schemaVersion: 1, storeId: catalog.storeId, ownerId: owner, kind, plan, pins };
            const reference = { ...body, referenceDigest: digest(body) };
            const previous = catalog.references.find(r => r.ownerId === owner);
            if (previous) {
                if (previous.referenceDigest !== reference.referenceDigest)
                    fail('dependencyConflict', '同一 owner 已绑定其他计划，不能改绑旧任务');
                if (!previous.active)
                    fail('referenceReleased', '引用已释放，请为新任务使用新 owner');
                return this.#readReference(catalog, previous);
            }
            const file = internalPath(this.root, 'references/' + reference.referenceDigest + '.json');
            validate(referenceValidator, reference, '版本引用');
            if (fs.existsSync(file)) {
                if (canonicalJson(readSealed(file)) !== canonicalJson(reference))
                    fail('storeCorrupt', '中断引用文件与当前计划不一致');
            }
            else
                durableWrite(file, reference);
            catalog.references.push({ ownerId: owner, kind, referenceDigest: reference.referenceDigest, active: true });
            this.#commit(catalog);
            return freezeJson(reference);
        });
    }
    #readReference(catalog, entry, installed = true) {
        try {
            const reference = readSealed(internalPath(this.root, 'references/' + entry.referenceDigest + '.json'));
            validate(referenceValidator, reference, '版本引用');
            const { referenceDigest, ...body } = reference;
            if (referenceDigest !== entry.referenceDigest || digest(body) !== referenceDigest || reference.storeId !== catalog.storeId || reference.ownerId !== entry.ownerId || reference.kind !== entry.kind)
                throw Error();
            const { digest: planDigest, ...planBody } = reference.plan;
            if (digest(planBody) !== planDigest || new Set(reference.pins.map(key)).size !== reference.pins.length ||
                canonicalJson(reference.pins.map(key).sort()) !== canonicalJson(reference.plan.modules.map(key).sort()))
                throw Error();
            for (const pin of reference.pins)
                this.#entry(catalog, pin, installed);
            return freezeJson(reference);
        }
        catch {
            fail('storeCorrupt', '版本引用缺失、损坏或与仓库不一致；保留卸载保护');
        }
    }
    resolveReference(owner) {
        ownerId(owner);
        const reference = withStoreLock(this.root, () => {
            const catalog = this.#catalog(), entry = catalog.references.find(r => r.ownerId === owner);
            if (!entry)
                fail('dependencyUnavailable', '所需版本引用不存在');
            if (!entry.active)
                fail('referenceReleased', '版本引用已释放');
            return this.#readReference(catalog, entry);
        });
        const installations = reference.pins.map(pin => this.#load(pin).installation);
        for (const installation of installations) {
            const module = reference.plan.modules.find(m => key(m) === key(installation));
            if (module?.digest !== installation.packageDigest)
                fail('storeCorrupt', '引用计划与安装包摘要不一致');
        }
        const catalog = this.#catalog();
        if (catalog.storeId !== reference.storeId)
            fail('versionMismatch', '核验期间模块仓库发生变化');
        const current = catalog.references.find(r => r.ownerId === owner);
        if (!current?.active || current.referenceDigest !== reference.referenceDigest)
            fail('referenceReleased', '核验期间版本引用已释放');
        return { reference, installations };
    }
    releaseReference(owner, expected) {
        ownerId(owner);
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog(), entry = catalog.references.find(r => r.ownerId === owner);
            if (!entry || entry.referenceDigest !== expected)
                fail('versionMismatch', '引用 owner 或摘要不一致');
            if (entry.kind === 'pending')
                fail('effectUnknown', 'pending 引用不能手工释放；需后续效果核验协议解决');
            if (!entry.active)
                return { status: 'already-released', ownerId: owner };
            this.#readReference(catalog, entry);
            entry.active = false;
            this.#commit(catalog);
            return { status: 'released', ownerId: owner };
        });
    }
    /** Platform-only retention: derive exact pins from an existing task, including disabled versions. */
    retainPending(taskOwner, pendingOwner) {
        return this.#retainDerived(taskOwner, pendingOwner, 'pending');
    }
    /** Workflow nodes inherit the frozen composition, never resolve the current enabled versions again. */
    retainTask(taskOwner, childOwner, expectedReference) {
        if (!hashPattern.test(expectedReference))
            fail('inputInvalid', '派生任务需要原精确引用摘要');
        return this.#retainDerived(taskOwner, childOwner, 'task', expectedReference);
    }
    #retainDerived(taskOwner, pendingOwner, kind, expectedReference) {
        ownerId(taskOwner);
        ownerId(pendingOwner);
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog(), source = catalog.references.find(r => r.ownerId === taskOwner && r.active);
            if (!source || source.kind !== 'task')
                fail('dependencyUnavailable', 'pending 需要原任务的有效精确引用');
            const original = this.#readReference(catalog, source);
            if (expectedReference && original.referenceDigest !== expectedReference)
                fail('versionMismatch', '派生任务的来源引用已变化');
            const { referenceDigest: _old, ...data } = original;
            const body = { ...data, kind, ownerId: pendingOwner };
            const reference = { ...body, referenceDigest: digest(body) };
            const existing = catalog.references.find(r => r.ownerId === pendingOwner);
            if (existing) {
                if (existing.referenceDigest !== reference.referenceDigest || !existing.active)
                    fail('dependencyConflict', 'pending 引用不能改绑');
                return this.#readReference(catalog, existing);
            }
            const file = internalPath(this.root, 'references/' + reference.referenceDigest + '.json');
            if (fs.existsSync(file)) {
                if (canonicalJson(readSealed(file)) !== canonicalJson(reference))
                    fail('storeCorrupt', 'pending 引用中断文件不匹配');
            }
            else
                durableWrite(file, reference);
            catalog.references.push({ ownerId: pendingOwner, kind, referenceDigest: reference.referenceDigest, active: true });
            this.#commit(catalog);
            return freezeJson(reference);
        });
    }
    /** Read-only lifecycle status; inactive pins still have immutable reference metadata and a retirement proof. */
    pendingReferenceStatus(owner) {
        ownerId(owner);
        const catalog = this.#catalog(), entry = catalog.references.find(r => r.ownerId === owner);
        if (!entry || entry.kind !== 'pending')
            fail('dependencyUnavailable', '所需 pending 版本引用不存在');
        const reference = this.#readReference(catalog, entry, false);
        const file = internalPath(this.root, 'reference-retirements/' + entry.referenceDigest + '.json');
        let retirement = null;
        if (fs.existsSync(file)) {
            retirement = readSealed(file);
            const { recordDigest, ...body } = retirement;
            if (digest(body) !== recordDigest || retirement.ownerId !== owner || retirement.referenceDigest !== reference.referenceDigest || retirement.storeId !== catalog.storeId)
                fail('storeCorrupt', '版本引用退役证据损坏');
        }
        if (!entry.active && !retirement)
            fail('storeCorrupt', 'pending 已释放但缺少退役证据');
        return { ownerId: owner, active: entry.active, referenceDigest: reference.referenceDigest, retirement };
    }
    /** Platform-only transition. Re-read the live journal and scope evidence; caller strings alone never authorize release. */
    retirePending(request) {
        const directory = regularPath(request.runDir);
        for (const value of [request.planDigest, request.effectKey, request.referenceDigest, request.preparedHash])
            if (!hashPattern.test(value))
                fail('inputInvalid', '退役需要精确摘要');
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog(), owner = 'effect-' + request.effectKey, entry = catalog.references.find(r => r.ownerId === owner);
            if (!entry || entry.kind !== 'pending' || entry.referenceDigest !== request.referenceDigest)
                fail('versionMismatch', '退役版本引用绑定不匹配');
            const plan = readSealed(path.join(directory, 'plan.json')), { planDigest, ...body } = plan;
            if (plan.schemaVersion !== 2 || plan.kind !== 'xhy-journal-task' || digest(body) !== planDigest || planDigest !== request.planDigest ||
                plan.taskId !== request.taskId || plan.store !== this.root)
                fail('versionMismatch', '退役任务计划不匹配');
            const writer = leaseStatus(path.join(directory, 'journal/.writer'));
            if (writer.state !== 'alive' || writer.owner?.pid !== process.pid)
                fail('storeBusy', '退役必须由持有原任务日志写锁的当前进程执行');
            const read = readJournal(directory, request), state = projectJournal(read.events);
            if (read.tail.length || !['completed', 'failed', 'cancelled'].includes(state.status) || !['verified', 'not-started'].includes(state.cleanupStatus))
                fail('effectUnknown', '任务未结束、清理未知或日志有残片；保留版本引用');
            const preparation = read.events.find(e => e.eventHash === request.preparedHash && e.type === 'reference.release.prepared');
            const closed = read.events.find(e => e.type === 'effect.closed' && e.payload.effectKey === request.effectKey);
            const intent = read.events.find(e => e.type === 'effect.prepared' && e.payload.intent?.effectKey === request.effectKey)?.payload.intent;
            const verified = read.events.filter(e => e.type === 'effect.verified' && e.payload.receipt?.effectKey === request.effectKey).at(-1)?.payload.receipt;
            if (!preparation || !closed || !intent || !verified || preparation.payload.referenceDigest !== request.referenceDigest || preparation.payload.ownerId !== owner ||
                preparation.payload.effectKey !== request.effectKey || preparation.payload.closedEventHash !== closed.eventHash || closed.payload.receiptDigest !== verified.receiptDigest ||
                !((['accepted', 'rejected'].includes(verified.outcome) && verified.verification === 'passed') || (verified.outcome === 'not_sent' && verified.verification === 'not_run')))
                fail('effectUnknown', '缺少精确结清/核验/退役准备证据');
            const simulation = plan.simulation;
            const scopeKey = digest({ namespace: 'synthetic.write/v1', serviceId: simulation.serviceId, directory: simulation.directory.toLowerCase(), scope: simulation.scope });
            if (intent.taskId !== request.taskId || intent.planDigest !== request.planDigest || intent.scopeKey !== scopeKey || intent.frameworkDigest !== plan.frameworkDigest || intent.referenceDigest !== plan.referenceDigest)
                fail('versionMismatch', '退役意图或版本归属不符');
            const scope = internalPath(this.root, 'effect-resources/' + scopeKey), resourceWriter = leaseStatus(path.join(scope, '.writer'));
            if (resourceWriter.state !== 'alive' || resourceWriter.owner?.pid !== process.pid)
                fail('storeBusy', '退役需要资源写锁');
            const resolved = readSealed(path.join(scope, request.effectKey + '-resolved.json')), { recordDigest: resolvedHash, ...resolvedBody } = resolved;
            if (digest(resolvedBody) !== resolvedHash || digest(resolvedBody) !== digest(intent))
                fail('effectUnknown', '资源结清证据不匹配');
            if (fs.existsSync(path.join(scope, 'pending.json'))) {
                const pending = readSealed(path.join(scope, 'pending.json')), { recordDigest: pendingHash, ...pendingBody } = pending;
                if (digest(pendingBody) !== pendingHash || pending.effectKey === request.effectKey)
                    fail('effectUnknown', '原资源仍有未决占用或证据损坏');
            }
            const originalEntry = catalog.references.find(r => r.ownerId === request.taskId && r.active && r.kind === 'task');
            if (!originalEntry || originalEntry.referenceDigest !== plan.referenceDigest)
                fail('referenceReleased', '原任务精确版本引用必须仍保留');
            const original = this.#readReference(catalog, originalEntry), pendingReference = this.#readReference(catalog, entry);
            if (digest(original.pins) !== digest(pendingReference.pins) || original.plan.digest !== pendingReference.plan.digest)
                fail('versionMismatch', 'pending 与原任务版本不一致');
            const proof = { schemaVersion: 1, storeId: catalog.storeId, ownerId: owner, referenceDigest: entry.referenceDigest, taskId: request.taskId,
                planDigest: request.planDigest, effectKey: request.effectKey, scopeKey, preparedHash: preparation.eventHash, closedEventHash: closed.eventHash, receiptDigest: verified.receiptDigest };
            const sealed = { ...proof, recordDigest: digest(proof) }, folder = internalPath(this.root, 'reference-retirements');
            fs.mkdirSync(folder, { recursive: true });
            const file = path.join(folder, entry.referenceDigest + '.json');
            if (fs.existsSync(file)) {
                if (digest(readSealed(file)) !== digest(sealed))
                    fail('storeCorrupt', '既有退役证据冲突');
            }
            else {
                if (!entry.active)
                    fail('storeCorrupt', '已释放引用缺少退役证据');
                durableWrite(file, sealed);
            }
            const previous = entry.active;
            if (previous) {
                entry.active = false;
                this.#commit(catalog);
            }
            return { ownerId: owner, referenceDigest: entry.referenceDigest, status: previous ? 'released' : 'already-released', proofDigest: sealed.recordDigest };
        });
    }
    remove(pin) {
        return withStoreLock(this.root, () => {
            const catalog = this.#catalog(), entry = this.#entry(catalog, pin, false);
            if (entry.state === 'removed')
                return { ...pin, status: 'already-removed' };
            for (const ref of catalog.references.filter(r => r.active)) {
                if (this.#readReference(catalog, ref).pins.some(p => p.recordDigest === pin.recordDigest))
                    fail('moduleInUse', '模块仍被版本引用保留：' + ref.ownerId);
            }
            const source = internalPath(this.root, 'packages/' + pin.recordDigest);
            entry.state = 'removed';
            entry.enabled = false;
            this.#commit(catalog); // No new resolver can select the version after this atomic commit.
            let quarantine = null;
            if (fs.existsSync(source)) {
                const relative = '.trash/' + pin.recordDigest + '-' + randomUUID();
                try {
                    fs.renameSync(regularPath(source), internalPath(this.root, relative));
                    quarantine = relative;
                }
                catch {
                    return { ...pin, status: 'removed', cleanup: 'package-retained-after-move-failure' };
                }
            }
            // Tombstones keep id/version immutable; quarantine bytes are retained for explicit later GC.
            return { ...pin, status: 'removed', quarantine, cleanup: 'retained-in-quarantine' };
        });
    }
}
