'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), {spawnSync} = require('node:child_process');
const {read, writeNew, error} = require('./storage.cjs');
const {hash, id} = require('../values.cjs');
const JOB_HOST_EXE = path.resolve(__dirname, '../../../framework/dist/native/xhy-job-host.exe');
let cachedSelfTicks;
function probeProcessIdentity(pid, ticks) {
  if (process.platform !== 'win32' || !fs.existsSync(JOB_HOST_EXE)) return null;
  if (!ticks && pid === process.pid && cachedSelfTicks !== undefined) return cachedSelfTicks ? {state: 'alive', ticks: cachedSelfTicks} : null;
  const r = spawnSync(JOB_HOST_EXE, ['identity', String(pid), ...(ticks ? [String(ticks)] : [])], {windowsHide: true, timeout: 5000, encoding: 'utf8'});
  if (r.error || r.status !== 0) return null;
  try {
    const parsed = JSON.parse(r.stdout);
    if (!ticks && pid === process.pid) cachedSelfTicks = parsed?.state === 'alive' && parsed.ticks ? String(parsed.ticks) : '';
    return parsed;
  } catch { return null; }
}
function dead(owner) {
  if (owner.hostname !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || !owner.token) return false;
  if (typeof owner.ticks === 'string' && /^\d+$/.test(owner.ticks)) {
    const identity = probeProcessIdentity(owner.pid, owner.ticks);
    if (identity) return identity.state === 'exited';
  }
  try { process.kill(owner.pid, 0); return false; }
  catch (e) { return e.code === 'ESRCH'; } // Reused/live PID, access denial and uncertainty remain locked.
}
function acquire(file) {
  const selfIdentity = probeProcessIdentity(process.pid);
  const owner = {hostname: os.hostname(), pid: process.pid, ...(selfIdentity?.ticks ? {ticks: selfIdentity.ticks} : {}), token: crypto.randomUUID(), createdAt: new Date().toISOString()};
  function take() { writeNew(file, owner); }
  try { take(); }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const reclaim = file + '.reclaim';
    try { writeNew(reclaim, owner); }
    catch {
      try {
        const stale = read(reclaim);
        if (!dead(stale)) throw error('RUN_LOCKED', '锁正在使用或恢复中');
        if (read(reclaim).token !== stale.token) throw error('RUN_LOCKED', '锁正在使用或恢复中');
        fs.unlinkSync(reclaim);
        writeNew(reclaim, owner);
      } catch { throw error('RUN_LOCKED', '锁正在使用或恢复中'); }
    }
    try {
      const saved = read(file);
      if (!dead(saved)) throw error('RUN_LOCKED', '持有进程活跃或不能确认结束');
      if (read(file).token !== saved.token) throw error('RUN_LOCKED', '锁持有者发生变化');
      fs.unlinkSync(file);
      take();
    } finally { if (read(reclaim).token === owner.token) fs.unlinkSync(reclaim); }
  }
  return () => { if (read(file).token !== owner.token) throw error('RUN_LOCKED', '不能释放其他执行者的锁'); fs.unlinkSync(file); };
}
function defaultRoot() {
  return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'XiehuiyiAdminTools', 'resource-locks', 'v1');
}
function resource(shId, root = defaultRoot(), domain = 'album-collection', siteId) {
  if (!['album-collection', 'member-fields', 'site-collection','site-assets'].includes(domain)||siteId!==undefined&&domain!=='site-collection') throw error('INVALID_INPUT', '未知资源命名空间');
  fs.mkdirSync(root, {recursive: true});
  root = fs.realpathSync(root);
  const key = hash({environment: 'https://www.shanghuiyi.com/admin', domain, shId: id(shId),...(siteId===undefined?{}:{siteId:id(siteId)})});
  const lock = path.join(root, key + '.lock'), pending = path.join(root, key + '.pending.json');
  return {
    acquire: () => acquire(lock),
    pending: () => fs.existsSync(pending) ? read(pending) : null,
    mark(value) { writeNew(pending, value); },
    clear(value) {
      if (fs.existsSync(pending)) {
        if (hash(read(pending)) !== hash(value)) throw error('RESOURCE_UNRESOLVED', '待核验记录已变化');
        fs.unlinkSync(pending);
      }
    }
  };
}
module.exports = {acquire, resource, defaultRoot};
