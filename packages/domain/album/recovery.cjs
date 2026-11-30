'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hash,id}=require('../../core/values.cjs');
const {loadRegistry}=require('../../core/registry.cjs');
const {openRun,read,writeNew,error}=require('../../core/runs/storage.cjs');
const {acquire,resource}=require('../../core/runs/locks.cjs');
const {diagnostic}=require('../../core/diagnostics.cjs');
const impact=require('../../../scripts/analyze-impact.cjs');
const release=require('../../../scripts/distribution.cjs');
const runner=require('./run.cjs'),transport=require('./transport.cjs');
const ROOT=path.resolve(__dirname,'../../..');
const protocols=require('./recovery-protocol.cjs');
const READS=['admin.album.list.v1','admin.album.detail.v1'];
const EXECUTOR=['packages/domain/album/recovery-protocol.cjs','packages/domain/album/recovery.cjs','packages/domain/album/run.cjs','packages/domain/album/api.cjs',
  'packages/domain/album/transport.cjs','packages/core/registry.cjs','packages/core/values.cjs','packages/core/diagnostics.cjs',
  'packages/core/runs/storage.cjs','packages/core/runs/locks.cjs','packages/core/transport/admin-request.cjs',
  'packages/core/transport/read.cjs','packages/core/runs/version-index.cjs','scripts/recovery.cjs',
  'scripts/analyze-impact.cjs','scripts/dependency-registry.cjs','scripts/distribution.cjs','scripts/retained-runtime.cjs','sign.cjs','package-lock.json'];
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function fail(message){throw error('RECOVERY_MAPPING_INVALID',message);}
function outside(file,directories){
  const absolute=path.join(fs.realpathSync(path.dirname(path.resolve(file))),path.basename(file));
  for(const directory of directories){const rel=path.relative(fs.realpathSync(directory),absolute);if(!rel||!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel))fail('映射输出必须位于分发和任务目录外');}
  return absolute;
}
function snapshots(from,fromDigest,to,toDigest){
  const before=impact.inspect(from,fromDigest),after=impact.inspect(to,toDigest);
  if(!after.files['tests/recovery.test.cjs'])fail('目标包缺少恢复映射测试来源');
  if(before.contentHash===after.contentHash)fail('跨版本映射需要不同版本');
  for(const file of EXECUTOR){
    if(after.files[file]!==sha(fs.readFileSync(path.join(ROOT,file))))fail('执行器与目标分发不符');
  }
  return {before,after};
}
function assertOriginal(run,before){
  const reference=read(path.join(run.dir,'distribution.ref.json'));
  if(reference.schemaVersion!==1||reference.contentHash!==before.contentHash||reference.runId!==run.plan.runId||reference.planHash!==run.plan.planHash)fail('原版本引用与任务不符');
  if(impact.bindingDifferences(run.plan.binding,before).length)fail('原版与原任务实现绑定不符');
  const required=before.capabilities['album.create']?.contractIds;
  if(!required||required.some(c=>!run.plan.binding.contractHashes[c]||!run.plan.binding.adapters[c]))fail('原任务契约绑定不完整');
}
function specification(run,before,after,prefix,adapterId){
  const profile=protocols.select(before,after,adapterId);
  return {schemaVersion:1,adapterId:profile.adapterId,mode:'read',
    fromDigest:before.contentHash,toDigest:after.contentHash,runId:run.plan.runId,planHash:run.plan.planHash,
    scope:{authKind:'admin',...run.plan.identity},identityMapping:'preserve-all-ids-and-target',
    writeBindingHash:hash(run.plan.binding),
    readMappings:READS.map((contractId,i)=>({fromContractId:contractId,toContractId:profile.targets[i],
      contractHash:before.contractHashes[contractId],...(profile.environment==='synthetic'?{targetContractHash:after.contractHashes[profile.targets[i]],environment:profile.environment}:{}),fromAdapter:before.catalog.bindings[contractId],toAdapter:after.catalog.bindings[profile.targets[i]]})),
    executorHashes:Object.fromEntries(EXECUTOR.map(f=>[f,after.files[f]])),
    semantics:'same-exact-draft-album-photo-ids-order-url-cover-count-and-scope',
    review:{kind:'fixed-adapter-static-review',testSource:'tests/recovery.test.cjs',testSourceHash:after.files['tests/recovery.test.cjs']||null,
      note:'Test source reference; not a claim of online evidence or automatic write authorization'},
    originalJournal:prefix};
}
function prepare({from,fromDigest,to,toDigest,runDir,out,adapterId}){
  const {before,after}=snapshots(from,fromDigest,to,toDigest),run=openRun(runDir);
  assertOriginal(run,before);
  const bytes=fs.readFileSync(path.join(run.dir,'events.jsonl'));
  const body=specification(run,before,after,{bytes:bytes.length,sha256:sha(bytes)},adapterId),mappingHash=hash(body);
  writeNew(outside(out,[from,to,run.dir]),{...body,mappingId:'album-readback-'+mappingHash.slice(0,16),mappingHash});
  return {status:'prepared',mappingHash,runId:run.plan.runId,fromDigest,toDigest,mode:'read',out:path.resolve(out)};
}
function validate(mapping,run,before,after){
  assertOriginal(run,before);
  const {mappingHash,mappingId,...body}=mapping;
  if(mappingHash!==hash(body)||mappingId!=='album-readback-'+mappingHash.slice(0,16))fail('映射摘要不符');
  const prefix=body.originalJournal,bytes=fs.readFileSync(path.join(run.dir,'events.jsonl'));
  if(!prefix||!Number.isSafeInteger(prefix.bytes)||prefix.bytes<1||prefix.bytes>bytes.length||
    bytes[prefix.bytes-1]!==10||sha(bytes.subarray(0,prefix.bytes))!==prefix.sha256)fail('原写入事件前缀变化');
  if(hash(body)!==hash(specification(run,before,after,prefix,body.adapterId)))fail('映射范围、实现或验收含义不符');
}
function bind({from,fromDigest,to,toDigest,runDir,mappingFile}){
  const {before,after}=snapshots(from,fromDigest,to,toDigest),initial=openRun(runDir),unlock=acquire(path.join(initial.dir,'run.lock'));
  try{
    const run=openRun(initial.dir),mapping=read(mappingFile);validate(mapping,run,before,after);
    const existing=run.state.recoveryBindings||[];
    if(existing.some(r=>r.mappingHash===mapping.mappingHash))return {status:'already-bound',mappingHash:mapping.mappingHash};
    // Preparing a mapping does not authorize intervening changes to the task.
    if(fs.statSync(path.join(run.dir,'events.jsonl')).size!==mapping.originalJournal.bytes)fail('准备后任务已有新事件；重新准备映射');
    const file=path.join(run.dir,'recovery.'+mapping.mappingHash+'.json');
    if(fs.existsSync(file)){if(hash(read(file))!==hash(mapping))fail('同名映射内容不符');}else writeNew(file,mapping);
    const reference={mappingId:mapping.mappingId,mappingHash:mapping.mappingHash,fromDigest,toDigest,mode:'read'};
    run.save({...run.state,recoveryBindings:[...existing,reference],activeRecovery:mapping.mappingHash},'recovery-binding-added');
    return {status:'bound',...reference,runId:run.plan.runId};
  }finally{unlock();}
}
function activeMapping(run){
  const key=run.state.activeRecovery;
  if(!/^[a-f0-9]{64}$/.test(key||'')||!run.state.recoveryBindings?.some(r=>r.mappingHash===key))fail('没有已绑定恢复映射');
  return read(path.join(run.dir,'recovery.'+key+'.json'));
}
function assess(registry,identity,targets=READS){
  const retired=new Set(registry.catalog.assessments.map(a=>a.supersedes).filter(Boolean));
  for(const a of registry.catalog.assessments)if(!retired.has(a.assessmentId)&&targets.includes(a.contractId)&&
    ['suspected-drift','confirmed-drift'].includes(a.state)&&Object.entries(a.scope).every(([k,v])=>String(k==='authKind'?'admin':identity[k])===String(v)))throw error('CONTRACT_DRIFT','映射目标只读契约存在未解决评估');
}
async function verify({from,fromDigest,to,toDigest,runDir},deps){
  const {before,after}=snapshots(from,fromDigest,to,toDigest),initial=openRun(runDir),unlock=acquire(path.join(initial.dir,'run.lock'));
  let unlockResource;
  try{
    const run=openRun(initial.dir),mapping=activeMapping(run);validate(mapping,run,before,after);
    const gate=resource(run.plan.identity.shId,deps.resourceRoot);unlockResource=gate.acquire();runner.pendingOwner(run,gate.pending());
    const session=deps.load(run.plan.identity);
    if(!session)throw error('CREDENTIAL_UNREADABLE','没有匹配身份');
    for(const [key,value]of Object.entries(run.plan.identity))if(id(session[key]??(key==='branchId'?'0':undefined))!==id(value))throw error('SCOPE_MISMATCH','恢复身份与原任务不符');
    const profile=protocols.select(before,after,mapping.adapterId);
    const registry=loadRegistry(path.join(after.directory,'contracts'));assess(registry,run.plan.identity,profile.targets);
    const readonly=protocols.reader(registry,session,deps,profile);
    let state=structuredClone(run.state),requests=0;
    const request=(s,method,url,params)=>{if(method!=='get')fail('恢复只允许读取');requests++;return readonly(s,method,url,params);};
    for(const step of state.steps)if(step.status==='dispatching')step.status='unknown';
    try{
      for(let rowIndex=0;rowIndex<run.plan.records.length;rowIndex++){
        if(state.steps.some(s=>s.stepId.startsWith(`photo-${rowIndex}-`)&&s.status==='unknown'))continue;
        await runner.reconcileStep(run.plan,state,rowIndex,session,request);
      }
      state.status=runner.completed(run.plan,state)?'completed':state.steps.some(s=>s.status==='unknown')?'unknown':run.state.status==='cancelled'?'cancelled':'paused';
      delete state.error;
      state.lastRecovery={mappingHash:mapping.mappingHash,status:state.status==='completed'?'verified':state.status,requests,time:new Date().toISOString(),writeRequests:0};
      run.save(state,'mapped-readback');runner.clearKnown(run,gate);
      return {...runner.summarize(run),recovery:state.lastRecovery};
    }catch(e){
      // Preserve accepted/unknown sending facts even when readback fails.
      state=structuredClone(run.state);state.lastRecovery={mappingHash:mapping.mappingHash,status:'failed',requests,writeRequests:0,time:new Date().toISOString(),diagnostic:diagnostic(e)};
      run.save(state,'mapped-readback-failed');throw e;
    }
  }finally{if(unlockResource)unlockResource();unlock();}
}
module.exports={prepare,bind,verify,snapshots,validate,specification,activeMapping,EXECUTOR};
