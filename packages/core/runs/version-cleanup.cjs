'use strict';
// Cleanup is scoped to an explicitly initialized managed store. Ordinary stores are never adopted implicitly.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {hash}=require('../values.cjs');
const {read,writeNew,replace,error}=require('./storage.cjs');
const {acquire}=require('./locks.cjs');
const references=require('./version-index.cjs');
const release=require('../../../scripts/distribution.cjs');
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function fail(message){throw error('CLEANUP_BLOCKED',message);}
function safe(file){
  const absolute=path.resolve(file);let cursor=absolute;
  while(true){if(fs.existsSync(cursor)&&fs.lstatSync(cursor).isSymbolicLink())fail('路径含链接');const parent=path.dirname(cursor);if(parent===cursor)break;cursor=parent;}
  return absolute;
}
function inside(parent,child){const rel=path.relative(safe(parent),safe(child));return !!rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);}
function location(store){const root=safe(store);return {root,meta:path.join(root,'.managed'),versions:path.join(root,'xhy-tools')};}
function init(store,config){
  const {root,meta}=location(store);
  if(fs.existsSync(root)&&fs.readdirSync(root).length)fail('托管仓库必须为空；旧仓库继续保留');
  if(!Array.isArray(config.runRoots)||!config.runRoots.length||!Array.isArray(config.resourceRoots))fail('必须显式登记任务和资源锁根目录');
  const roots=config.runRoots.map(r=>fs.realpathSync(safe(r))),resources=config.resourceRoots.map(r=>fs.realpathSync(safe(r)));
  for(const r of [...roots,...resources])if(r===root||inside(r,root)||inside(root,r))fail('仓库不能与任务/资源目录重叠');
  const keepLatest=config.keepLatest??2,minAgeHours=config.minAgeHours??168;
  if(!Number.isInteger(keepLatest)||keepLatest<1||!Number.isFinite(minAgeHours)||minAgeHours<0)fail('保留策略无效');
  fs.mkdirSync(meta,{recursive:true});fs.mkdirSync(path.join(root,'xhy-tools'));
  const policy={schemaVersion:1,store:fs.realpathSync(root),storeId:crypto.randomUUID(),runRoots:roots,resourceRoots:resources,keepLatest,minAgeHours,usage:'managed-launcher-only'};
  writeNew(path.join(meta,'policy.json'),policy);writeNew(path.join(meta,'installs.json'),{});writeNew(path.join(meta,'pins.json'),{});
  return {status:'initialized',...policy};
}
function context(store){
  const p=location(store);safe(p.meta);safe(p.versions);const policy=read(path.join(p.meta,'policy.json'));
  if(policy.schemaVersion!==1||policy.store!==fs.realpathSync(p.root)||policy.usage!=='managed-launcher-only')fail('托管仓库归属不符');
  return {...p,policy};
}
function guarded(store,fn){const p=context(store),unlock=acquire(path.join(p.meta,'store.lock'));try{return fn(p);}finally{unlock();}}
function install(directory,expected,store){return guarded(store,p=>{
  const result=release.install(directory,expected,store),installs=read(path.join(p.meta,'installs.json'));
  if(!installs[expected]){installs[expected]={installedAt:new Date().toISOString()};replace(path.join(p.meta,'installs.json'),installs);}
  return result;
});}
function pin(store,key,expected,remove=false){return guarded(store,p=>{
  if(!/^[a-zA-Z0-9._-]{1,100}$/.test(key))fail('引用名无效');
  const pins=read(path.join(p.meta,'pins.json'));
  if(remove)delete pins[key];else{release.resolve(expected,store);pins[key]={contentHash:expected};}
  replace(path.join(p.meta,'pins.json'),pins);return {status:remove?'unpinned':'pinned',key};
});}
function scan(p){
  const refs=[],blockers=[],pending=[],required=new Set(),seen=new Set();
  for(const [key,v]of Object.entries(read(path.join(p.meta,'pins.json')))){if(!digest(v.contentHash))fail('固定引用损坏');required.add(v.contentHash);refs.push({kind:'pin',key,contentHash:v.contentHash,...(v.runRef?{runRef:v.runRef}:{})});}
  function walk(dir){
    safe(dir);const real=fs.realpathSync(dir);if(seen.has(real))return;seen.add(real);
    const entries=fs.readdirSync(real,{withFileTypes:true});
    if(entries.some(e=>e.name==='plan.json')){
      if(!fs.existsSync(path.join(real,'distribution.ref.json'))){
        // Opaque legacy journals are protected by a persistent launcher pin; they are never declared completed.
        if(!refs.some(r=>r.kind==='pin'&&r.runRef===real))blockers.push({code:'UNBOUND_TASK',runRef:real});
      }else{
        try{const value=references.inspectRun(real);value.digests.forEach(d=>required.add(d));refs.push({kind:'run',...value});}catch(e){blockers.push({code:e.code||'RUN_UNREADABLE',runRef:real});}
      }
      // A task directory may contain other tasks with independent version references.
    }else if(entries.some(e=>e.name==='distribution.ref.json')){
      blockers.push({code:'ORPHAN_VERSION_REFERENCE',runRef:real});
    }
    for(const e of entries){if(e.isSymbolicLink())fail('任务范围存在链接');if(e.isDirectory())walk(path.join(real,e.name));}
  }
  for(const root of p.policy.runRoots)try{walk(root);}catch(e){blockers.push({code:e.code||'ROOT_UNREADABLE',root});}
  for(const root of p.policy.resourceRoots)try{
    safe(root);for(const name of fs.readdirSync(root).filter(n=>n.endsWith('.pending.json'))){const marker=read(path.join(root,name));pending.push({file:path.join(root,name),hash:hash(marker)});
      if(!refs.some(r=>r.kind==='run'&&r.runRef===marker.runDir&&r.runId===marker.runId&&r.planHash===marker.planHash))blockers.push({code:'PENDING_REFERENCE_UNRESOLVED',file:path.join(root,name)});
    }
  }catch(e){blockers.push({code:e.code||'RESOURCE_ROOT_UNREADABLE',root});}
  return {refs:refs.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),blockers,pending,required};
}
function snapshot(p,now=Date.now()){
  const inventory=scan(p),installs=read(path.join(p.meta,'installs.json')),versions=[];
  for(const name of fs.readdirSync(p.versions)){
    if(!digest(name)){inventory.blockers.push({code:'UNMANAGED_STORE_ENTRY',entry:name});continue;}
    try{
      const metadata=installs[name];if(!metadata||!Number.isFinite(Date.parse(metadata.installedAt)))fail('安装记录缺失');
      release.resolve(name,p.root);versions.push({contentHash:name,installedAt:metadata.installedAt});
    }catch(e){inventory.blockers.push({code:e.code||'VERSION_UNREADABLE',contentHash:name});}
  }
  for(const d of Object.keys(installs))if(!versions.some(v=>v.contentHash===d))inventory.blockers.push({code:'INSTALL_RECORD_UNRESOLVED',contentHash:d});
  for(const d of inventory.required)if(!versions.some(v=>v.contentHash===d))inventory.blockers.push({code:'REFERENCED_VERSION_MISSING',contentHash:d});
  versions.sort((a,b)=>b.installedAt.localeCompare(a.installedAt)||a.contentHash.localeCompare(b.contentHash));
  versions.forEach((v,i)=>{v.reason=inventory.required.has(v.contentHash)?'referenced':i<p.policy.keepLatest?'keep-latest':now-Date.parse(v.installedAt)<p.policy.minAgeHours*3600000?'grace-period':'unreferenced';v.retain=v.reason!=='unreferenced';});
  const body={schemaVersion:1,store:p.root,storeId:p.policy.storeId,policyHash:hash(p.policy),references:inventory.refs,pending:inventory.pending,versions,blockers:inventory.blockers};
  return {...body,snapshotHash:hash(body),status:body.blockers.length?'blocked':'planned',deleteAllowed:body.blockers.length===0,candidates:versions.filter(v=>!v.retain).map(v=>v.contentHash)};
}
function plan(store){return guarded(store,p=>snapshot(p));}
function cleanup(store,expected,{submit=false}={}){return guarded(store,p=>{
  const current=snapshot(p);if(current.status==='blocked')return current;
  if(expected&&(expected.snapshotHash!==current.snapshotHash||expected.store!==p.root||expected.storeId!==p.policy.storeId))fail('计划已过期；重新预览');
  if(!submit)return {...current,status:'preview'};
  const audit=path.join(p.meta,'cleanup-'+crypto.randomUUID()+'.json'),report={...current,status:'cleaning',deleted:[]};writeNew(audit,report);
  // Lock spans reference recheck, each inventory verification, and all filesystem changes.
  for(const d of current.candidates){
    const target=safe(path.join(p.versions,d));if(!inside(p.versions,target)||path.basename(target)!==d||!digest(d))fail('删除目标越界');
    release.verify(target,d);
    const quarantine=safe(path.join(p.meta,'quarantine-'+d));if(!inside(p.meta,quarantine)||fs.existsSync(quarantine))fail('隔离目标冲突');
    fs.renameSync(target,quarantine);
    report.quarantined=d;replace(audit,report);
    // The resolved deletion path is checked immediately before recursive removal.
    if(!inside(p.meta,fs.realpathSync(quarantine))||fs.lstatSync(quarantine).isSymbolicLink())fail('隔离路径无效');
    fs.rmSync(quarantine,{recursive:true});
    const installs=read(path.join(p.meta,'installs.json'));delete installs[d];replace(path.join(p.meta,'installs.json'),installs);
    report.deleted.push(d);delete report.quarantined;replace(audit,report);
  }
  report.status='cleaned';replace(audit,report);return {...report,audit};
});}
function execute(store,expected,entry,args){return guarded(store,p=>{
  const bundle=release.resolve(expected,p.root),script=safe(path.join(bundle.directory,entry));
  if(!inside(bundle.directory,script)||!entry.endsWith('.cjs')||!fs.statSync(script).isFile())fail('执行入口无效');
  // All legacy/task formats receive a persistent consumer pin before execution, including failure and unknown outcomes.
  const argIndex=args.indexOf('--run-dir'),runRef=argIndex>=0&&args[argIndex+1]?safe(args[argIndex+1]):null;
  if(runRef&&!p.policy.runRoots.some(r=>inside(r,runRef)))fail('托管任务必须位于登记根目录内');
  const pins=read(path.join(p.meta,'pins.json')),key='exec-'+hash({expected,entry,args});pins[key]={contentHash:expected,entry,...(runRef?{runRef}:{})};replace(path.join(p.meta,'pins.json'),pins);
  const result=spawnSync(process.execPath,[script,...args],{stdio:'inherit',windowsHide:true,env:{...process.env,NODE_OPTIONS:'',NODE_PATH:''}});
  if(result.error)throw result.error;return {status:result.status===0?'completed':'needs-attention',exitCode:result.status??1,pin:key,contentHash:expected};
});}
module.exports={init,install,pin,plan,cleanup,execute,inside,safe};
