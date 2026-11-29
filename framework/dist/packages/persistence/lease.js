import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { durableWrite, regularPath } from '../registry/storage.js';
import { readJson } from '../registry/files.js';
import { processIdentity } from '../windows-process/index.js';
import { fail } from '../protocol/errors.js';
export function leaseStatus(directory) {
    const lock = regularPath(directory);
    if (!fs.existsSync(lock))
        return { state: 'unlocked' };
    let owner;
    try {
        owner = readJson(regularPath(path.join(lock, 'owner.json')));
        if (!/^[a-f0-9-]{36}$/.test(owner.token) || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || !/^\d+$/.test(owner.ticks) || !owner.host)
            throw Error();
    }
    catch {
        fail('storeBusy', '写入锁缺少完整所有者，保留锁等待检查');
    }
    const state = owner.host === os.hostname() ? processIdentity(owner.pid, owner.ticks).state : 'unknown';
    return { state, owner };
}
/** A held directory lease is never stolen from a live/unknown process, or reclaimed by age. */
export function acquireLease(directory, recoverDead = false) {
    const lock = regularPath(directory);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    if (fs.existsSync(lock)) {
        const old = leaseStatus(lock);
        if (!recoverDead || old.state !== 'exited' || !('owner' in old))
            fail('storeBusy', '另一个写入者存活、状态未知或需要显式恢复');
        const evidence = lock + '.abandoned-' + old.owner.token;
        if (fs.existsSync(evidence))
            fail('storeBusy', '已有该写入锁的恢复证据');
        const current = leaseStatus(lock);
        if (!current.owner || current.owner.token !== old.owner.token)
            fail('storeBusy', '锁所有者已变化');
        try {
            fs.renameSync(lock, evidence);
        }
        catch {
            fail('storeBusy', '锁恢复竞争；未覆盖其他所有者');
        }
    }
    const identity = processIdentity(process.pid);
    if (identity.state !== 'alive' || !identity.ticks)
        fail('isolationUnavailable', '无法固定写入进程实例');
    try {
        fs.mkdirSync(lock);
    }
    catch {
        fail('storeBusy', '写入者竞争，未获得锁');
    }
    const owner = { token: randomUUID(), pid: process.pid, ticks: identity.ticks, host: os.hostname() };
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
    let released = false;
    return {
        owner,
        assert() {
            if (released)
                fail('storeBusy', '写入租约已释放');
            const current = readJson(regularPath(path.join(lock, 'owner.json')));
            if (current.token !== owner.token || current.ticks !== owner.ticks || current.pid !== owner.pid)
                fail('storeBusy', '写入进程实例已失去租约');
        },
        release() {
            this.assert();
            fs.unlinkSync(path.join(lock, 'owner.json'));
            fs.rmdirSync(lock);
            released = true;
        },
    };
}
