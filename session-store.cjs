'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {protectionBatch}=require('./credential-protect.cjs');

const LOCK_SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) { Atomics.wait(LOCK_SLEEP_BUF, 0, 0, ms); }
function isDeadLockOwner(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    if (!raw) return null;
    const owner = JSON.parse(raw);
    if (!owner || owner.host !== os.hostname() || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || !owner.token) return null;
    try { process.kill(owner.pid, 0); return null; }
    catch (e) { return e.code === 'ESRCH' ? owner : null; }
  } catch { return null; }
}

function normalizeSelector(selector = {}) {
  const result = {};
  for (const k of ['shId', 'adminId', 'branchId']) {
    if (selector[k] === undefined) continue;
    if(typeof selector[k]==='number'&&!Number.isSafeInteger(selector[k]))throw Error(`${k} 长ID必须使用字符串。`);
    const v = String(selector[k]);
    if (!/^\d+$/.test(v)) throw Error(`${k} 必须为数字ID。`);
    result[k] = v;
  }
  return result;
}
function sessionKey(s) {
  const ids = normalizeSelector({shId:s.shId, adminId:s.adminId, branchId:s.branchId ?? '0'});
  if (!ids.shId || !ids.adminId) throw Error('会话缺少协会或管理员ID。');
  return `${ids.shId}_${ids.branchId}_${ids.adminId}`;
}
function validateSession(s) {
  if (!s || s.schema !== 1 || !s.token || !s.zToken || !s.version) throw Error('本地会话不完整，请重新登录。');
  sessionKey(s);
  if(s.currentIdentity?.branchId != null && String(s.currentIdentity.branchId)!==String(s.branchId ?? '0')) throw Error('会话分会身份不一致。');
  return s;
}

function createSessionStore({directory, protect, filesystem = fs, flat = false}) {
  const io = filesystem;
  function accessError(error) {
    const code = /^[A-Z0-9_]+$/.test(error?.code || '') ? error.code : 'UNKNOWN';
    return new Error(`无法访问本地会话存储（${code}）；请检查目录权限及受限运行环境，不能据此判断未登录。`);
  }
  function exists(file) {
    try { io.statSync(file); return true; }
    catch (error) {
      if (error.code === 'ENOENT') return false;
      throw accessError(error);
    }
  }
  const records = flat ? directory : path.join(directory, 'sessions');
  const nestedRecords = flat ? path.join(directory,'sessions') : null;
  const activeFile = path.join(directory, 'active-session.dpapi');
  const legacyFile = path.join(directory, 'session.dpapi');
  const importFile = path.join(directory, 'imported-identities.dpapi');
  let mutationDepth=0;
  let aclPrepared=false;
  function mutate(action) {
    if(mutationDepth)return action();
    prepare();
    return locked('store',()=>{
      const run=()=>{mutationDepth++;try{return action();}finally{mutationDepth--;}};
      // xhy-autoLogin uses sessions/ below the same shared root.
      return nestedRecords&&exists(nestedRecords)?locked('store',run,nestedRecords):run();
    });
  }
  function prepare() {
    fs.mkdirSync(directory, {recursive:true});
    fs.mkdirSync(records, {recursive:true});
    if(!aclPrepared){
      protectionBatch(protect,[{action:'acl',directory},{action:'acl',directory:records}]);
      aclPrepared=true;
    }
  }
  function read(file) {
    let cipher, plain;
    try { cipher = io.readFileSync(file,'utf8'); }
    catch (error) { throw accessError(error); }
    try { plain = protect('unprotect',cipher); }
    catch { throw new Error('Windows DPAPI 会话解密失败；请检查当前 Windows 用户和运行环境，不代表没有登录缓存。'); }
    try { return JSON.parse(Buffer.from(plain,'base64').toString('utf8')); }
    catch { throw new Error('本地会话内容无效；请检查缓存完整性。'); }
  }
  function readMany(files) {
    const values=[];
    for(let start=0;start<files.length;start+=32) {
      let ciphers;
      try {ciphers=files.slice(start,start+32).map(file=>io.readFileSync(file,'utf8'));}
      catch(error){throw accessError(error);}
      let plain;
      try {plain=protectionBatch(protect,ciphers.map(input=>({action:'unprotect',input})));}
      catch {throw new Error('Windows DPAPI 会话解密失败；请检查当前 Windows 用户和运行环境，不代表没有登录缓存。');}
      try {values.push(...plain.map(value=>JSON.parse(Buffer.from(value,'base64').toString('utf8'))));}
      catch {throw new Error('本地会话内容无效；请检查缓存完整性。');}
    }
    return values;
  }
  function writeCipher(file, cipher) {
    const temp = file + '.' + randomUUID() + '.tmp';
    try {fs.writeFileSync(temp,cipher,{mode:0o600,flag:'wx'});fs.renameSync(temp,file);}
    finally {if(fs.existsSync(temp))fs.unlinkSync(temp);}
  }
  function write(file,value) {writeCipher(file,protect('protect',Buffer.from(JSON.stringify(value)).toString('base64')));}
  const fileFor = key => {
    const primary=path.join(records,key+'.dpapi'),nested=nestedRecords&&path.join(nestedRecords,key+'.dpapi');
    if(nested&&exists(nested)){
      if(exists(primary))throw Error('共享目录存在同身份的两份会话，请核对并显式处理，不能自动选择。');
      return nested;
    }
    return primary;
  };
  function locked(key, action, lockDirectory=records) {
    const lock=path.join(lockDirectory,key+'.lock');
    const owner={pid:process.pid,host:os.hostname(),token:randomUUID(),createdAt:new Date().toISOString()};
    let fd;
    for(let attempt=0;attempt<4;attempt++){
      try {fd=fs.openSync(lock,'wx',0o600);break;}
      catch(error){
        if(error.code!=='EEXIST'&&error.code!=='EPERM')throw accessError(error);
        if(error.code==='EEXIST'){
          const dead=isDeadLockOwner(lock);
          if(dead){
            try{
              const again=isDeadLockOwner(lock);
              if(again&&again.token===dead.token)fs.unlinkSync(lock);
              continue;
            }catch{}
          }
        }
        if(attempt<3){sleepSync(20*(attempt+1));continue;}
        if(error.code==='EEXIST')throw Error('本地会话正在更新，请稍后重试。');
        throw accessError(error);
      }
    }
    try{fs.writeFileSync(fd,JSON.stringify(owner));return action();}
    finally{try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}}
  }
  function activeKey() {
    if(!exists(activeFile))return null;
    const a=read(activeFile);
    if(a.schema!==1 || !/^\d+_\d+_\d+$/.test(a.key))throw Error('当前会话指针无效，请使用 use 重新选择。');
    return a.key;
  }
  function migrate() {
    if(!exists(legacyFile))return;
    return mutate(()=>{
    if(!exists(legacyFile))return;
    const s=validateSession(read(legacyFile)),key=sessionKey(s);
    prepare();
    // 已迁移或存在更新的同身份会话时，不用旧缓存覆盖它。
    if(!exists(fileFor(key)))write(fileFor(key),s);
    if(!exists(activeFile))write(activeFile,{schema:1,key});
    // 仅在加密写入成功后移除旧缓存，避免 forget 后被再次迁移。
    fs.unlinkSync(legacyFile);
    });
  }
  function importFrom(sourceDirectory) {
    if(path.resolve(sourceDirectory).toLowerCase()===path.resolve(directory).toLowerCase())throw Error('不能从共享会话目录自身导入。');
    // Read and validate the entire source without migrating, deleting or rewriting it.
    const source=createSessionStore({directory:sourceDirectory,protect,filesystem:io});
    const sessions=source.list({readOnly:true}).map(row=>row.session);
    if(!sessions.length)return {imported:0,skipped:0};
    const sourceActive=path.join(sourceDirectory,'active-session.dpapi');
    let selected=null;
    if(exists(sourceActive)) {
      const value=read(sourceActive);
      if(value.schema!==1||!/^\d+_\d+_\d+$/.test(value.key))throw Error('旧目录的当前会话指针无效。');
      selected=value.key;
    } else if(sessions.length===1)selected=sessionKey(sessions[0]);
    return mutate(()=>{
      const seen=importedKeys();let imported=0,skipped=0;
      for(const s of sessions) {
        const key=sessionKey(s);
        if(seen.has(key)){skipped++;continue;}
        if(!exists(fileFor(key))){write(fileFor(key),s);imported++;}else skipped++;
        seen.add(key);
      }
      // Remember identities globally: retained backups must not resurrect a forgotten session.
      write(importFile,{schema:1,keys:[...seen]});
      if(!exists(activeFile)&&selected&&exists(fileFor(selected)))write(activeFile,{schema:1,key:selected});
      return {imported,skipped};
    });
  }
  function importedKeys() {
    const ledger=exists(importFile)?read(importFile):{schema:1,keys:[]};
    if(ledger.schema!==1||!Array.isArray(ledger.keys)||ledger.keys.some(key=>typeof key!=='string'||!/^\d+_\d+_\d+$/.test(key)))throw Error('会话导入记录无效，已停止操作。');
    return new Set(ledger.keys);
  }
  function entries({readOnly=false}={}) {
    if(!readOnly)migrate();
    const files=[];
    for(const folder of [records,...(nestedRecords?[nestedRecords]:[])]){
      try{files.push(...io.readdirSync(folder).filter(f=>/^\d+_\d+_\d+\.dpapi$/.test(f)).sort().map(f=>path.join(folder,f)));}
      catch(error){if(error.code!=='ENOENT')throw accessError(error);}
    }
    const seen=new Set();
    const values=readMany(files).map((value,index)=>{
      const f=path.basename(files[index]),s=validateSession(value);
      if(f!==sessionKey(s)+'.dpapi')throw Error('会话文件与身份不一致。');
      if(seen.has(sessionKey(s)))throw Error('共享目录存在同身份的两份会话，请核对并显式处理，不能自动选择。');
      seen.add(sessionKey(s));
      return s;
    });
    if(readOnly&&exists(legacyFile)){
      const legacy=validateSession(read(legacyFile));
      if(!values.some(s=>sessionKey(s)===sessionKey(legacy)))values.push(legacy);
    }
    return values;
  }
  function load(selector={}) {
    const query=normalizeSelector(selector),all=entries();
    if(Object.keys(query).length){
      const matches=all.filter(s=>Object.entries(query).every(([k,v])=>String(s[k] ?? (k==='branchId'?'0':''))===v));
      if(matches.length>1)throw Error('匹配多个管理身份，请同时指定 --sh-id、--branch-id 和 --admin-id。');
      return matches[0] || null;
    }
    const key=activeKey();
    return all.find(s=>sessionKey(s)===key)||null;
  }
  function save(s,{activate=true,successfulUse=false}={}) {
    validateSession(s);migrate();
    const key=sessionKey(s);
    const previous=exists(fileFor(key))?validateSession(read(fileFor(key))):null;
    // Merge inside the store-wide lock; renewed credentials must keep the latest usage.
    if(successfulUse) {
      if(!Number.isFinite(Date.parse(s.savedAt)))throw Error('成功登录时间无效。');
      const count=Number.isSafeInteger(previous?.usageCount)&&previous.usageCount>=0?previous.usageCount:0;
      s={...s,usageCount:Math.min(Number.MAX_SAFE_INTEGER,count+1),lastUsedAt:s.savedAt};
    } else if(previous && (previous.usageCount!==undefined || previous.lastUsedAt!==undefined)) {
      s={...s,usageCount:previous.usageCount,lastUsedAt:previous.lastUsedAt};
    }
    fs.mkdirSync(directory,{recursive:true});fs.mkdirSync(records,{recursive:true});
    const operations=aclPrepared?[]:[{action:'acl',directory},{action:'acl',directory:records}];
    const protectOffset=operations.length;
    operations.push({action:'protect',input:Buffer.from(JSON.stringify(s)).toString('base64')});
    if(activate)operations.push({action:'protect',input:Buffer.from(JSON.stringify({schema:1,key})).toString('base64')});
    const encrypted=protectionBatch(protect,operations);
    aclPrepared=true;
    // Complete both permission checks and encryption before writing either file.
    locked(key,()=>{
      writeCipher(fileFor(key),encrypted[protectOffset]);
      if(activate)writeCipher(activeFile,encrypted[protectOffset+1]);
    });
    return s;
  }
  function use(selector) {
    if(!Object.keys(normalizeSelector(selector)).length)throw Error('use 需要 --sh-id，多个身份时补充 --branch-id 和 --admin-id。');
    const s=load(selector);
    if(!s)throw Error('未找到指定会话，请先登录该协会。');
    prepare();write(activeFile,{schema:1,key:sessionKey(s)});return s;
  }
  function forget(selector={}) {
    const s=load(selector);if(!s)return false;
    const key=sessionKey(s),active=activeKey();
    locked(key,()=>{
      const seen=importedKeys();seen.add(key);write(importFile,{schema:1,keys:[...seen]});
      if(active===key)fs.unlinkSync(activeFile);
      fs.unlinkSync(fileFor(key));
    });return true;
  }
  function updateMatching(s, changes) {
    migrate();const key=sessionKey(s),file=fileFor(key);
    if(!exists(file))return false;
    return locked(key,()=>{
      if(!exists(file))return false;
      const current=validateSession(read(file));
      // An old validation must neither overwrite a renewed login nor resurrect deletion.
      if(current.token!==s.token||current.zToken!==s.zToken)return false;
      write(file,{...current,...changes});return true;
    });
  }
  function expire(s) {const changed=updateMatching(s,{expired:true,lastCheckedAt:new Date().toISOString(),lastCheckStatus:'expired'});s.expired=true;return changed;}
  function markVerified(s, time=new Date().toISOString()) {
    if(!Number.isFinite(Date.parse(time)))throw Error('会话验证时间无效。');
    return updateMatching(s,{expired:false,lastVerifiedAt:time,lastCheckedAt:time,lastCheckStatus:'valid'});
  }
  function markChecked(s, status, time=new Date().toISOString()) {
    if(!['valid','unavailable','version-required'].includes(status))throw Error('会话校验状态无效。');
    if(!Number.isFinite(Date.parse(time)))throw Error('会话校验时间无效。');
    const changes={lastCheckedAt:time,lastCheckStatus:status};
    if(status==='valid'){changes.expired=false;changes.lastVerifiedAt=time;}
    return updateMatching(s,changes);
  }
  function count() {
    return entries({readOnly:true}).length;
  }
  return {load,save:(...args)=>mutate(()=>save(...args)),use:(...args)=>mutate(()=>use(...args)),
    forget:(...args)=>mutate(()=>forget(...args)),expire:(...args)=>mutate(()=>expire(...args)),
    markVerified:(...args)=>mutate(()=>markVerified(...args)),
    markChecked:(...args)=>mutate(()=>markChecked(...args)),importFrom,count,list:(options={})=>{
    const all=entries(options),active=options.readOnly?null:activeKey();
    return all.map(s=>({session:s,active:sessionKey(s)===active}));
  }};
}
module.exports={createSessionStore,sessionKey,normalizeSelector};
