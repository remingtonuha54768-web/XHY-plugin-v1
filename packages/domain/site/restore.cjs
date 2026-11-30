'use strict';
const fs=require('node:fs'),path=require('node:path');
const storage=require('./run-storage.cjs'),runner=require('./run.cjs');
const {validate}=require('./snapshot.cjs'),{equal,diff,restoreFields}=require('./changes.cjs');
const {hash,error}=require('./common.cjs'),{sha256}=require('./files.cjs');
const navigation=require('./navigation.cjs');
const {writeNew}=require('../../core/runs/storage.cjs');

// The v2 journal is read as evidence, never resumed using this version's writer.
function sourceEvidence(directory){
  const run=storage.openRun(directory),state=run.state,plan=run.plan;
  const consistency=require('./consistency.cjs'),scope=plan.compiled.consistency;
  validate(plan.snapshot,plan.target,plan.identity,consistency.needs(scope));
  if(state.status!=='completed'||state.steps.some(s=>s.status!=='verified'))throw error('RESTORE_SOURCE_UNRESOLVED','先使用原运行版本核验源任务，不能恢复未完成或unknown任务');
  let previous=runner.world(plan.snapshot);
  const intents=state.steps.filter(s=>s.intent);
  for(let i=0;i<intents.length;i++){
    const row=intents[i],spec=plan.steps.find(s=>s.stepId===row.stepId),intent=row.intent;
    if(!spec||!consistency.matches(intent.before,previous,scope)||!['create','update','ensure-status','delete','public-patch','navigation-save','asset-upload'].includes(intent.operation)||
      (spec.operation!==intent.operation&&!(spec.operation==='finalize-create'&&intent.operation==='update')))throw error('RUN_CORRUPT','源日志意图链不一致');
    const after=plan.evidenceVersion===2?row.observedAfter:intents[i+1]?.intent.before||state.expectedWorld;
    if(!after)throw error('RUN_CORRUPT','源日志缺少已核验结果');
    if(intent.operation==='asset-upload'){
      if(!row.receipt||!consistency.matches(after,previous,scope))throw error('RUN_CORRUPT','上传收据或配置核验不完整');
    }else{
      const outcome=runner.reconcileIntent(intent,after,scope);
      if(outcome.status!=='verified'||(outcome.resultId&&outcome.resultId!==row.resultId))throw error('RUN_CORRUPT','源日志已核验声明无法复现');
    }
    previous=after;
  }
  if(!consistency.matches(previous,state.expectedWorld||runner.world(plan.snapshot),scope))throw error('RUN_CORRUPT','源最终结果不一致');
  return {run,before:runner.world(plan.snapshot),written:previous,provenance:{runId:plan.runId,planHash:plan.planHash,journalSha256:sha256(fs.readFileSync(path.join(run.dir,'events.jsonl'))),runtimeFormat:plan.runtimeFormat,binding:plan.binding}};
}

function preview(directory,snapshot){
  const source=sourceEvidence(directory),{run,before,written}=source;
  validate(snapshot,run.plan.target,run.plan.identity,require('./consistency.cjs').needs(run.plan.compiled.consistency));
  const current=runner.world(snapshot),decisions=[],blockers=[],retained=[];
  const block=(code,object,detail)=>blockers.push({code,object,...(detail?{detail}:{})});
  const restorePlan={schemaVersion:'site-plan/v1',target:run.plan.target,identity:{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId},baseSnapshotDigest:snapshot.snapshotDigest,modules:[],publicSettings:{},design:{restoration:{...source.provenance,sourceSnapshotDigest:run.plan.snapshot.snapshotDigest,currentSnapshotDigest:snapshot.snapshotDigest,scope:'existing objects and known fields only; no object recreation or resource deletion'}}};
  const merge=(object,b,w,c)=>{
    const fields=diff(b,w).map(d=>d.field),rows=restoreFields(b,w,c,fields),patch={};
    for(const row of rows){decisions.push({object,...row});if(row.decision==='conflict')block('RESTORE_FIELD_CONFLICT',object,row.field);
      else if(row.decision==='restore'){if(!row.before.present)block('RESTORE_FIELD_REMOVAL_UNSUPPORTED',object,row.field);else patch[row.field]=row.before.value;}}
    return patch;
  };
  const old=new Map(before.modules.map(m=>[m.id,m])),sent=new Map(written.modules.map(m=>[m.id,m])),live=new Map(current.modules.map(m=>[m.id,m]));
  for(const [id,m] of sent)if(!old.has(id)&&run.plan.compiled.consistency?.mode!=='scoped')block('RESTORE_CREATED_OBJECT_UNSUPPORTED','module:'+id,'首批不自动删除源任务新建对象');
  for(const [id,b] of old){
    if(run.plan.compiled.consistency?.mode==='scoped'&&!run.plan.compiled.consistency.writeModules.includes(id))continue;
    const w=sent.get(id),c=live.get(id),object='module:'+id;
    if(!w){block('RESTORE_DELETED_OBJECT_UNSUPPORTED',object,'删除后同ID无法恢复；本轮不重建');continue;}
    if(equal(b.settings,w.settings)&&b.online===w.online)continue;
    if(!c){block('RESTORE_OBJECT_MISSING',object);continue;}
    if(c.parentId!==w.parentId||c.showType!==w.showType||b.parentId!==w.parentId||b.showType!==w.showType){block('RESTORE_OBJECT_STRUCTURE_CHANGED',object);continue;}
    const settings=merge(object+'.settings',b.settings,w.settings,c.settings),status=merge(object,{online:b.online},{online:w.online},{online:c.online});
    if(Object.keys(settings).length||Object.keys(status).length)restorePlan.modules.push({key:'restore-'+id,id,operation:Object.keys(settings).length?'update':'status',...(Object.keys(settings).length?{settings}:{}),...status});
  }
  for(const section of ['global','head','foot']){
    const b=before.publicSettings[section],w=written.publicSettings[section],c=current.publicSettings[section];
    if(equal(b,w))continue;
    if(!b||!w||!c){block('RESTORE_PUBLIC_STRUCTURE_UNSUPPORTED',section);continue;}
    const strip=value=>{const out={...value};if(section==='head')delete out.navBars;return out;};
    const patch=merge('public:'+section,strip(b),strip(w),strip(c));if(Object.keys(patch).length)restorePlan.publicSettings[section]=patch;
  }
  const nb=navigation.tree(before.publicSettings.navigation),nw=navigation.tree(written.publicSettings.navigation),nc=navigation.tree(current.publicSettings.navigation);
  if(!equal(nb,nw)){
    const patch=merge('public:navigation',{tree:nb},{tree:nw},{tree:nc});if(patch.tree)restorePlan.publicSettings.navigation=patch.tree;
  }
  for(const step of run.state.steps)if(step.receipt&&(step.intent?.operation==='asset-upload'||step.reused))retained.push({stepId:step.stepId,receipt:step.receipt,action:'retain-resource; restore never deletes uploaded or shared assets'});
  let compiled=null;
  if(!blockers.length){try{compiled=require('./plan.cjs').compilePlan(restorePlan,snapshot);blockers.push(...compiled.blockers);}catch(e){block('RESTORE_CONTRACT_UNSUPPORTED','plan',e.code||'PLAN_FAILED');}}
  const body={schemaVersion:'site-restore-preview/v1',checkedAt:new Date().toISOString(),target:run.plan.target,identity:restorePlan.identity,source:source.provenance,snapshotDigest:snapshot.snapshotDigest,status:blockers.length?'blocked':'planned',ready:!blockers.length,executionAvailable:false,decisions,blockers,retainedResources:retained,restorePlan,compiled,coverage:{existingModules:true,publicKnownFields:true,navigation:true,createdObjectDeletion:false,deletedObjectRecreation:false,resourceDeletion:false,sharedSlides:false,businessArticles:false},externalChanges:'unmanaged current fields are preserved; later drift blocks execution'};
  return {...body,reportHash:hash(body)};
}
function prepare(directory,snapshot,newDirectory){
  const report=preview(directory,snapshot);
  if(!report.ready)throw error('RESTORE_BLOCKED','恢复差异仍有冲突或未支持项，请先查看restore-plan报告');
  const result=runner.preview(report.restorePlan,snapshot,newDirectory);
  writeNew(path.join(result.runDir,'restore-preview.json'),report);
  return {...result,sourceRunId:report.source.runId,restore:true,restoredFieldsPlanned:report.decisions.filter(d=>d.decision==='restore').length};
}
module.exports={sourceEvidence,preview,prepare};
