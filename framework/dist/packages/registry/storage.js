import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalJson, digest } from '../protocol/json.js';
import { fail, FrameworkError } from '../protocol/errors.js';
import { readJson, MAX_JSON_BYTES } from './files.js';
import { processIdentity } from '../windows-process/index.js';
const tokenPattern = /^[a-f0-9-]{36}$/;
class StoreLockBusy extends FrameworkError {
    constructor() { super('storeBusy', '模块仓库正在修改或保留中断锁；先查询 store status'); }
}
/** Wait only for failed lock acquisition. Never replay a callback that acquired the lock, or recover a lock here. */
export async function waitForStore(work, { signal, timeoutMs = 5000 } = {}) {
    const deadline = performance.now() + timeoutMs;
    while (true) {
        signal?.throwIfAborted();
        try {
            return work();
        }
        catch (error) {
            if (!(error instanceof StoreLockBusy))
                throw error;
            const remaining = deadline - performance.now();
            if (remaining <= 0)
                throw error;
            await delay(Math.min(50, remaining), undefined, { signal });
            if (performance.now() >= deadline)
                throw error;
        }
    }
}
/** Registry paths are host-owned; reject links at every existing ancestor before writes. */
export function regularPath(file) {
    const resolved = path.resolve(file), parsed = path.parse(resolved);
    let current = parsed.root;
    let existing = current;
    for (const segment of resolved.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
        if (/[. ]$/.test(segment))
            fail('inputInvalid', '仓库路径不能包含 Windows 别名段');
        current = path.join(current, segment);
        try {
            if (fs.lstatSync(current).isSymbolicLink())
                fail('storeCorrupt', '仓库路径不能经过链接或目录联接');
            existing = current;
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    // Windows can report a junction as an ordinary directory through lstat.
    if (process.platform === 'win32' && path.relative(existing, fs.realpathSync.native(existing)))
        fail('storeCorrupt', '仓库路径不能经过链接或目录联接');
    return resolved;
}
export function internalPath(root, relative) {
    const base = regularPath(root), result = path.resolve(base, relative), child = path.relative(base, result);
    if (!child || path.isAbsolute(child) || child === '..' || child.startsWith('..' + path.sep))
        fail('storeCorrupt', '仓库内部路径越界');
    return regularPath(result);
}
export function durableWrite(file, value) {
    const bytes = Buffer.from(canonicalJson(value) + '\n');
    if (bytes.length > MAX_JSON_BYTES)
        fail('inputInvalid', '仓库元数据超过 1 MiB 预算');
    regularPath(file);
    const fd = fs.openSync(file, 'wx');
    try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
    }
    finally {
        fs.closeSync(fd);
    }
}
/** Retry a Windows sharing violation only while the original source and destination state still hold. */
export function renameStorePath(source, destination, replace = false) {
    const deadline = performance.now() + 250;
    const pause = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
        try {
            fs.renameSync(source, destination);
            return;
        }
        catch (error) {
            const remaining = deadline - performance.now();
            if (process.platform !== 'win32' || remaining <= 0 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code ?? '') ||
                !fs.existsSync(source) || (!replace && fs.existsSync(destination)))
                throw error;
            Atomics.wait(pause, 0, 0, Math.min(25, remaining));
        }
    }
}
export function atomicWrite(file, value) {
    regularPath(file);
    const temporary = file + '.tmp-' + randomUUID();
    durableWrite(temporary, value);
    // Never unlink the old catalog as a fallback: failed replacement leaves the prior snapshot usable.
    renameStorePath(temporary, file, true);
}
export function readHeader(root) {
    try {
        const value = readJson(internalPath(root, 'store.json'));
        if (value.schemaVersion !== 1 || value.kind !== 'xhy-module-store' || !tokenPattern.test(value.storeId) || Object.keys(value).length !== 3)
            throw Error();
        return value;
    }
    catch {
        fail('storeCorrupt', '模块仓库未初始化、元数据损坏或路径不安全');
    }
}
export function initializeStore(root, ifMissing = false) {
    const resolved = regularPath(root);
    if (fs.existsSync(resolved)) {
        if (ifMissing)
            return readHeader(resolved);
        fail('inputInvalid', '初始化需要全新仓库目录');
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const stage = path.join(path.dirname(resolved), '.xhy-store-init-' + randomUUID());
    fs.mkdirSync(stage);
    const header = { schemaVersion: 1, kind: 'xhy-module-store', storeId: randomUUID() };
    for (const name of ['packages', 'references', '.staging', '.trash'])
        fs.mkdirSync(path.join(stage, name));
    durableWrite(path.join(stage, 'store.json'), header);
    const body = { schemaVersion: 1, storeId: header.storeId, revision: 0, modules: [], references: [] };
    durableWrite(path.join(stage, 'catalog.json'), { ...body, catalogDigest: digest(body) });
    // A failed initialization remains a staging directory, never a usable store.
    try {
        renameStorePath(stage, resolved);
    }
    catch (error) {
        if (!ifMissing || !fs.existsSync(resolved) || !['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code ?? ''))
            throw error;
        const published = readHeader(resolved);
        fs.rmSync(regularPath(stage), { recursive: true, force: true });
        return published;
    }
    return readHeader(resolved);
}
function readOwner(root) {
    try {
        const owner = readJson(internalPath(root, '.lock/owner.json'));
        const keys = Object.keys(owner);
        const hasTicks = owner.ticks !== undefined;
        if (owner.schemaVersion !== 1 || !tokenPattern.test(owner.token) || !tokenPattern.test(owner.storeId) ||
            !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.host !== 'string' ||
            (hasTicks && (typeof owner.ticks !== 'string' || !/^\d+$/.test(owner.ticks))) ||
            keys.length !== (hasTicks ? 6 : 5))
            throw Error();
        return owner;
    }
    catch {
        fail('storeBusy', '仓库锁缺少完整所有者记录，需人工检查；未自动清除');
    }
}
function processState(owner) {
    if (owner.host !== os.hostname())
        return 'unknown';
    if (owner.ticks) {
        const id = processIdentity(owner.pid, owner.ticks);
        if (id.state === 'alive')
            return 'alive';
        if (id.state === 'exited')
            return 'dead';
        return 'unknown';
    }
    try {
        process.kill(owner.pid, 0);
        return 'alive';
    }
    catch (error) {
        return error.code === 'ESRCH' ? 'dead' : 'unknown';
    }
}
export function lockStatus(root) {
    const header = readHeader(root), lock = internalPath(root, '.lock');
    if (!fs.existsSync(lock))
        return { locked: false };
    const owner = readOwner(root);
    if (owner.storeId !== header.storeId)
        fail('storeCorrupt', '锁不属于当前模块仓库');
    return { locked: true, ...owner, process: processState(owner) };
}
export function recoverLock(root, token) {
    const status = lockStatus(root);
    if (!status.locked || status.token !== token || status.process !== 'dead')
        fail('storeBusy', '只能凭精确 token 回收已确认退出进程的锁');
    const lock = internalPath(root, '.lock'), evidence = internalPath(root, '.abandoned-lock-' + token);
    // The fixed destination remains as evidence. Two recoverers cannot move a newer lock over it.
    if (fs.existsSync(evidence))
        fail('storeBusy', '该锁已处理或存在恢复证据，请重新读取状态');
    if (readOwner(root).token !== token)
        fail('storeBusy', '锁所有者已变化');
    try {
        fs.renameSync(lock, evidence);
    }
    catch {
        fail('storeBusy', '锁恢复竞争或文件系统拒绝；请重新读取状态');
    }
    return { status: 'recovered', token };
}
export function withStoreLock(root, work) {
    const header = readHeader(root), lock = internalPath(root, '.lock');
    const selfIdentity = processIdentity(process.pid);
    try {
        fs.mkdirSync(lock);
    }
    catch (error) {
        if (error.code === 'EEXIST')
            throw new StoreLockBusy();
        throw error;
    }
    const owner = {
        schemaVersion: 1, storeId: header.storeId, token: randomUUID(), pid: process.pid, host: os.hostname(),
        ...(selfIdentity.state === 'alive' && selfIdentity.ticks ? { ticks: selfIdentity.ticks } : {}),
    };
    // A crash before this write is intentionally fail-closed: an anonymous lock is never aged out.
    try {
        durableWrite(path.join(lock, 'owner.json'), owner);
    }
    catch (error) {
        try {
            fs.rmdirSync(lock);
        }
        catch { }
        throw error;
    }
    try {
        return work();
    }
    catch (error) {
        // Even a nested acquisition failure is no longer safe to retry after this callback has entered.
        if (error instanceof StoreLockBusy)
            throw new FrameworkError(error.code, error.message, error.phase);
        throw error;
    }
    finally {
        if (readOwner(root).token !== owner.token)
            fail('storeCorrupt', '锁所有者变化，未清除其他进程的锁');
        fs.unlinkSync(internalPath(root, '.lock/owner.json'));
        fs.rmdirSync(lock);
    }
}
export function readSealed(file) {
    const value = readJson(regularPath(file));
    if (!value || Array.isArray(value) || typeof value !== 'object')
        fail('storeCorrupt', '仓库记录结构损坏');
    return value;
}
