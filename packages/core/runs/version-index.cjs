'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {hash}=require('../values.cjs');
const {read,replace,error}=require('./storage.cjs');
const {open:openRun}=require('./capabilities.cjs');
const {acquire,defaultRoot}=require('./locks.cjs');
const release=require('../../../scripts/distribution.cjs');
const isDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function defaultIndex(){return path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'XiehuiyiAdminTools','version-references','v1');}
function inspectRun(directory){
  const run=openRun(directory),ref=read(path.join(run.dir,'distribution.ref.json'));
  if(ref.schemaVersion!==1||ref.runId!==run.plan.runId||ref.planHash!==run.plan.planHash||!isDigest(ref.contentHash))throw error('RUN_CORRUPT','原版本引用无效');
  const digests=new Set([ref.contentHash]);
  for(const r of run.state.recoveryBindings||[]){
    if(!isDigest(r.mappingHash)||!isDigest(r.fromDigest)||!isDigest(r.toDigest)||r.fromDigest!==ref.contentHash)throw error('RUN_CORRUPT','恢复引用无效');
    const m=read(path.join(run.dir,'recovery.'+r.mappingHash+'.json')),{mappingHash,mappingId,...body}=m;
    if(mappingHash!==r.mappingHash||hash(body)!==mappingHash||m.runId!==run.plan.runId||m.planHash!==run.plan.planHash||m.fromDigest!==r.fromDigest||m.toDigest!==r.toDigest)throw error('RUN_CORRUPT','恢复引用与映射不符');
    digests.add(r.toDigest);
  }
  return {schemaVersion:1,runRef:run.dir,runId:run.plan.runId,planHash:run.plan.planHash,status:run.state.status,
    unresolved:run.state.steps.some(s=>['dispatching','accepted','unknown'].includes(s.status)),digests:[...digests].sort()};
}
function record(directory,index=defaultIndex()){
  fs.mkdirSync(index,{recursive:true});if(fs.lstatSync(index).isSymbolicLink())throw error('INVALID_INPUT','索引不能是链接');
  const unlock=acquire(path.join(index,'index.lock'));
  try{
    const value=inspectRun(directory),file=path.join(index,hash(value.runRef)+'.json');
    if(fs.existsSync(file)){const old=read(file);if(old.runId!==value.runId||old.planHash!==value.planHash)throw error('RUN_CORRUPT','已登记任务被替换');}
    replace(file,value);return {status:'recorded',...value,index:path.resolve(index)};
  }finally{unlock();}
}
function plan(index,store,resourceRoot=defaultRoot()){
  // This is a retention inventory, not permission to delete. Legacy callers are not indexed.
  if(!fs.existsSync(index)||fs.lstatSync(index).isSymbolicLink())throw error('INDEX_INCOMPLETE','索引缺失或为链接，停止清理分析');
  const unlock=acquire(path.join(index,'index.lock'));
  try{
    const runs=[],blockers=[],required=new Set(),registered=new Set();
    for(const name of fs.readdirSync(index).filter(n=>n.endsWith('.json'))){
      try{
        const old=read(path.join(index,name));if(name!==hash(old.runRef)+'.json')throw Error('entry');
        const current=inspectRun(old.runRef);if(current.runId!==old.runId||current.planHash!==old.planHash)throw Error('replacement');
        runs.push({...current,indexStale:hash(old)!==hash(current)});registered.add(current.runRef);current.digests.forEach(d=>required.add(d));
      }catch(e){blockers.push({entry:name,code:e.code||'INDEX_INCOMPLETE'});}
    }
    if(!runs.length)blockers.push({code:'INDEX_EMPTY'});
    if(fs.existsSync(resourceRoot))for(const name of fs.readdirSync(resourceRoot).filter(n=>n.endsWith('.pending.json'))){
      try{const marker=read(path.join(resourceRoot,name));if(!registered.has(marker.runDir))throw Error('unregistered');const r=runs.find(v=>v.runRef===marker.runDir);if(r.runId!==marker.runId||r.planHash!==marker.planHash)throw Error('mismatch');}
      catch{blockers.push({code:'PENDING_REFERENCE_UNRESOLVED',entry:name});}
    }
    const versions=[],parent=path.join(store,'xhy-tools');
    if(!fs.existsSync(parent))blockers.push({code:'VERSION_STORE_MISSING'});
    else for(const digest of fs.readdirSync(parent).filter(isDigest)){
      try{release.resolve(digest,store);versions.push({contentHash:digest,retain:required.has(digest),reason:required.has(digest)?'task-or-recovery-reference':'unreferenced-within-managed-index'});}
      catch(e){blockers.push({contentHash:digest,code:e.code||'VERSION_UNREADABLE'});}
    }
    for(const digest of required)if(!versions.some(v=>v.contentHash===digest))blockers.push({contentHash:digest,code:'REFERENCED_VERSION_MISSING'});
    return {schemaVersion:1,status:blockers.length?'blocked':'inventoried',runs,versions,blockers,
      requiredDigests:[...required].sort(),deleteAllowed:false,
      coverage:'registered-album-runs-and-selected-resource-root',resourceRoot:path.resolve(resourceRoot),
      untrackedConsumers:['legacy-CLI','other-task-formats','other-users-or-machines'],
      note:'Completed tasks also retain both write and recovery versions. No archive or delete operation is implemented.'};
  }finally{unlock();}
}
module.exports={record,plan,inspectRun,defaultIndex};
