'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hash,id,error,select}=require('./common.cjs');
const {equal}=require('./changes.cjs');
const {compilePlan}=require('./plan.cjs');
const {sha256,readBoundFile}=require('./files.cjs');
const storage=require('./run-storage.cjs');
const {acquire,resource}=require('../../core/runs/locks.cjs');
const writer=require('./write.cjs');
const publicConfig=require('./public.cjs');
const navigation=require('./navigation.cjs');
const upload=require('./upload.cjs');
const consistency=require('./consistency.cjs');
const UPDATE_TYPES=new Set(require('../../../contracts/protocols/site-module-save.v1.json').supportedShowTypes);
const CREATE_TYPES=new Set(require('../../../contracts/protocols/site-module-create.v1.json').supportedShowTypes);
const ROOT=path.resolve(__dirname,'../../..');
function binding(){
  const files=[...fs.readdirSync(__dirname).filter(f=>['run.cjs','run-storage.cjs','plan.cjs','consistency.cjs','write.cjs','adapter.cjs','inspect.cjs','snapshot.cjs','common.cjs','files.cjs','changes.cjs','public.cjs','navigation.cjs','upload.cjs','assets.cjs'].includes(f)).map(f=>'packages/domain/site/'+f),
    'packages/core/runs/storage.cjs','packages/core/runs/locks.cjs','packages/core/runs/capabilities.cjs',
    'packages/core/values.cjs','packages/core/transport/admin-request.cjs','packages/core/transport/service-request.cjs','shy-api.cjs','sign.cjs','package-lock.json',
    'packages/domain/article/api.cjs','packages/domain/article/common.cjs','packages/domain/article/upload.cjs',
    'contracts/endpoints/resource.cos.authorize.v1.json','contracts/schemas/article-authorize.input.json','contracts/protocols/cos-object.v1.json',
    'contracts/schemas/site-plan.input.json','contracts/schemas/site-snapshot.input.json','packages/core/registry.cjs','contracts/catalog.json',
    'contracts/protocols/site-module-save.v1.json','contracts/protocols/site-module-create.v1.json',
    ...['sites','modules','create','update','status','delete','public-global','public-head','public-foot','navigation-save'].flatMap(n=>['contracts/endpoints/admin.site.'+n+'.v1.json','contracts/schemas/site-'+n+'.request.json']),
    ...['global','head','foot'].flatMap(n=>['contracts/endpoints/admin.site.public-'+n+'.v2.json','contracts/schemas/site-public-'+n+'.v2.request.json'])];
  return {nodeMajor:process.versions.node.split('.')[0],files:Object.fromEntries(files.sort().map(f=>[f,sha256(fs.readFileSync(path.join(ROOT,f)))]))};
}
function bool(v){if(v===true||v===1)return true;if(v===false||v===0)return false;throw error('CONTRACT_DRIFT','未知模块状态');}
function moduleView(row){return {id:id(row.id),parentId:id(row.parentId),showType:row.showType,settings:row.settings,online:bool(row.online),sortOrder:row.sortOrder??null};}
function world(snapshot){const head=publicConfig.view(snapshot.publicSettings.head);if(head&&Object.hasOwn(head,'navBars'))head.navBars=navigation.headValue(head.navBars);return {target:snapshot.target,site:snapshot.site,publicSettings:{...snapshot.publicSettings,global:publicConfig.view(snapshot.publicSettings.global),head,foot:publicConfig.view(snapshot.publicSettings.foot)},
  modules:snapshot.modules.map(moduleView).sort((a,b)=>a.id.localeCompare(b.id)),categories:snapshot.categories,slides:snapshot.slides};}
function summarize(run){return {runDir:run.dir,runId:run.plan.runId,capabilityId:'site.build',status:run.state.status,
  error:run.state.error||null,steps:run.state.steps.map(s=>({stepId:s.stepId,status:s.status,resultId:s.resultId||null})),
  requests:run.state.steps.filter(s=>s.intent).length,
  uploadRequests:run.state.steps.reduce((n,s)=>n+(s.uploadRequests||0),0),
  snapshot:run.state.observation||null,
  assets:run.state.steps.filter(s=>s.intent?.operation==='asset-upload'||s.reused).map(s=>({stepId:s.stepId,status:s.status,phase:s.phase||null,receipt:s.receipt||null,reused:!!s.reused}))};}
function runnable(compiled){
  if(!compiled.ready)throw error('PLAN_BLOCKED','方案仍有未解决契约');
  for(const s of compiled.steps)if(!['asset-upload','asset-reuse','create','finalize-create','update','ensure-status','delete','public-patch','navigation-save'].includes(s.operation)||(s.operation==='create'&&!CREATE_TYPES.has(s.request.params.showType))||(s.operation==='update'&&!UPDATE_TYPES.has(s.request.params.showType))||
    (s.operation==='public-patch'&&(!['global','head','foot'].includes(s.section)||!s.request)))throw error('CONTRACT_UNRESOLVED','该步骤尚无可执行适配器');
}
function preview(input,snapshot,directory,{baseDir=process.cwd()}={}){
  const compiled=compilePlan(input,snapshot,{baseDir});runnable(compiled);
  const loaded=new Map();for(const f of compiled.files)loaded.set(f.path,readBoundFile(baseDir,f).buffer);
  const run=storage.createRun(directory,{schemaVersion:2,evidenceVersion:2,runtimeFormat:'site-run/v2',capabilityId:'site.build',runId:crypto.randomUUID(),createdAt:new Date().toISOString(),
    target:compiled.target,identity:{shId:compiled.target.shId,...compiled.identity},binding:binding(),compiled,snapshot,
    steps:compiled.steps.map(s=>({...s,stepId:s.key}))});
  const sources=path.join(run.dir,'sources');fs.mkdirSync(sources);
  for(const [name,bytes]of loaded){const file=path.join(sources,name);fs.mkdirSync(path.dirname(file),{recursive:true});const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
  return summarize(run);
}
function checkBound(run){
  if(!equal(binding(),run.plan.binding))throw error('VERSION_MISMATCH','运行实现版本变化，须使用原版本；不自动续写');
  const c=compilePlan(run.plan.compiled.sourcePlan,run.plan.snapshot,{baseDir:path.join(run.dir,'sources')});
  if(!equal(c,run.plan.compiled)||!equal(run.plan.steps,c.steps.map(s=>({...s,stepId:s.key}))))throw error('RUN_CORRUPT','计划无法由冻结输入复现');runnable(c);
  const registry=require('../../core/registry.cjs').loadRegistry(),cap=registry.capabilities['site.build'];
  if(cap?.lifecycle!=='ready'||cap.implementationId!=='site-build-v2')throw error('CONTRACT_UNRESOLVED','官网能力未开放');
  const superseded=new Set(registry.catalog.assessments.map(a=>a.supersedes).filter(Boolean));
  for(const a of registry.catalog.assessments)if(!superseded.has(a.assessmentId)&&cap.contractIds.includes(a.contractId)&&
    Object.entries(a.scope).every(([k,v])=>String(k==='authKind'?'admin':run.plan.identity[k])===String(v))&&
    ['suspected-drift','confirmed-drift'].includes(a.state))throw error('CONTRACT_DRIFT','官网契约存在未解决漂移评估');
}
function pendingOwner(run,marker){if(marker&&(marker.runDir!==run.dir||marker.runId!==run.plan.runId||marker.planHash!==run.plan.planHash))throw error('RESOURCE_UNRESOLVED','该协会有其他官网任务待核验，不能用新run-dir绕过');}
function clearKnown(run,gate){
  const p=gate.pending();pendingOwner(run,p);if(!p)return;
  const step=run.state.steps.find(s=>s.stepId===p.stepId);if(!step)throw error('RUN_CORRUPT','pending引用未知步骤');
  if(['planned','verified','rejected'].includes(step.status))gate.clear(p);
}
function resolveRef(value,state){
  if(typeof value==='string')return id(value);
  const s=state.steps.find(s=>s.stepId==='module:'+value.moduleKey);
  if(s?.status!=='verified'||!s.resultId)throw error('DEPENDENCY_MISSING','父级或模块ID尚未确认');return s.resultId;
}
function intentFor(run,spec,state,current){
  const target=run.plan.target;
  if(spec.operation==='asset-upload')return {operation:'asset-upload',before:current,file:spec.file,asset:spec.asset};
  spec=upload.resolve(spec,state);
  if(spec.operation==='navigation-save')return {operation:'navigation-save',before:current,params:spec.request.params,tree:spec.tree,expectations:spec.expectations};
  if(spec.operation==='public-patch')return {operation:'public-patch',section:spec.section,initialize:spec.initialize===true,before:current,params:structuredClone(spec.request.params),patch:spec.patch};
  if(spec.operation==='create'){
    const marker='xhy-site:'+run.plan.runId+':'+spec.stepId;
    const settings=structuredClone(spec.request.params.settings),showType=spec.request.params.showType;
    if(showType===19)settings.customerContent+='\n<!--'+marker+'-->';
    else settings.title+=' ['+marker+']';
    return {operation:'create',before:current,marker,params:{...target,parentId:resolveRef(spec.request.params.parentId,state),showType,settings}};
  }
  if(spec.operation==='finalize-create'){
    const objectId=resolveRef(spec.target,state),row=current.modules.find(m=>m.id===objectId),created=state.steps.find(s=>s.stepId==='module:'+spec.moduleKey)?.intent;
    if(!row||!created||row.showType!==spec.showType||row.parentId!==created.params.parentId||row.settings.title!==created.params.settings.title)throw error('PRECONDITION_CHANGED','新增对象标题、类型或父级已变化，不能清除标记');
    return {operation:'update',before:current,params:{...target,id:objectId,parentId:row.parentId,showType:row.showType,settings:{...structuredClone(row.settings),title:spec.desiredTitle}}};
  }
  const objectId=['delete','update'].includes(spec.operation)?id(spec.request.params.id):resolveRef(spec.conditionalRequest.params.id,state);
  const row=current.modules.find(m=>m.id===objectId);if(!row)throw error('PRECONDITION_CHANGED','目标模块已不存在');
  if(spec.operation==='update'){
    if(row.showType!==spec.request.params.showType||!UPDATE_TYPES.has(row.showType)||row.parentId!==spec.request.params.parentId)throw error('PRECONDITION_CHANGED','更新目标类型或父级不符');
    return {operation:'update',before:current,params:{...target,id:objectId,parentId:row.parentId,showType:row.showType,settings:structuredClone(spec.request.params.settings)}};
  }
  if(spec.operation==='delete'&&current.modules.some(m=>m.parentId===objectId))throw error('PRECONDITION_CHANGED','容器仍有子项');
  return {operation:spec.operation,before:current,params:{...target,id:objectId},...(spec.operation==='ensure-status'?{desiredOnline:spec.desiredOnline}:{})};
}
function reconcileIntent(intent,current,scope){
  if(scope?.mode==='scoped'){intent={...intent,before:consistency.project(intent.before,scope)};current=consistency.project(current,scope);}
  const expected=structuredClone(intent.before),params=intent.params;
  if(intent.operation==='navigation-save'){
    if(equal(intent.before,current))return {status:'unknown',error:'RESULT_UNCONFIRMED'};
    if(!navigation.verify(current.publicSettings.navigation,intent.tree,intent.expectations))return {status:'conflict',error:'NAVIGATION_READBACK_MISMATCH'};
    expected.publicSettings.navigation=current.publicSettings.navigation;
    expected.publicSettings.head.navBars=JSON.stringify(intent.tree);
    return equal(expected,current)?{status:'verified'}:{status:'conflict',error:'NAVIGATION_HEAD_OR_OTHER_CHANGED'};
  }
  if(intent.operation==='public-patch'){
    expected.publicSettings[intent.section]=publicConfig.expected(intent.section,expected.publicSettings[intent.section],intent.patch);
    if(intent.initialize){
      const row=current.publicSettings[intent.section];
      if(row===null)return {status:'unknown',error:'RESULT_UNCONFIRMED'};
      if(intent.before.publicSettings[intent.section]!==null||!row||typeof row!=='object')return {status:'conflict',error:'PUBLIC_INITIALIZATION_CHANGED'};
      try{if(id(row.shId)!==id(intent.params.shId)||id(row.siteId)!==id(intent.params.siteId))throw Error();id(row.id);}catch{return {status:'conflict',error:'PUBLIC_INITIALIZATION_SCOPE'};}
      if(row.webType!==0||typeof row.createTime!=='string'||!row.createTime)return {status:'conflict',error:'PUBLIC_INITIALIZATION_METADATA'};
      for(const key of ['id','shId','siteId','webType','createTime'])expected.publicSettings[intent.section][key]=row[key];
    }
    if(equal(expected,current))return {status:'verified'};
    return equal(intent.before,current)?{status:'unknown',error:'RESULT_UNCONFIRMED'}:{status:'conflict',error:'PUBLIC_FIELDS_CHANGED'};
  }
  if(intent.operation==='create'){
    const oldIds=new Set(expected.modules.map(m=>m.id));
    const candidates=current.modules.filter(m=>!oldIds.has(m.id)&&(params.showType===19?typeof m.settings.customerContent==='string'&&m.settings.customerContent.includes('<!--'+intent.marker+'-->'):m.settings.title===params.settings.title));
    if(candidates.length!==1)return {status:'unknown',error:candidates.length?'AMBIGUOUS_CREATE':'CREATE_NOT_IDENTIFIED'};
    const found=candidates[0];
    if(found.parentId!==params.parentId||found.showType!==params.showType||!Object.entries(params.settings).every(([k,v])=>Object.hasOwn(found.settings,k)&&equal(found.settings[k],v)))return {status:'conflict',error:'READBACK_MISMATCH'};
    expected.modules.push(found);expected.modules.sort((a,b)=>a.id.localeCompare(b.id));
    return equal(expected,current)?{status:'verified',resultId:found.id}:{status:'conflict',error:'NON_TARGET_CHANGED'};
  }
  const index=expected.modules.findIndex(m=>m.id===params.id);if(index<0)throw error('RUN_CORRUPT','意图缺少旧模块');
  if(intent.operation==='delete')expected.modules.splice(index,1);
  else if(intent.operation==='update')expected.modules[index].settings=params.settings;
  else expected.modules[index].online=intent.desiredOnline;
  if(equal(expected,current))return {status:'verified',resultId:params.id};
  // Observed root deletion compacts contiguous one-based ranks. Never ignore arbitrary sorting edits.
  if(intent.operation==='delete'){
    const deleted=intent.before.modules[index],siblings=intent.before.modules.filter(m=>m.parentId==='0').sort((a,b)=>a.sortOrder-b.sortOrder);
    if(deleted.parentId==='0'&&siblings.every((m,i)=>Number.isSafeInteger(m.sortOrder)&&m.sortOrder===i+1)){
      const changes=[];
      for(const m of expected.modules)if(m.parentId==='0'&&m.sortOrder>deleted.sortOrder){changes.push({id:m.id,before:m.sortOrder,after:m.sortOrder-1});m.sortOrder--;}
      if(changes.length&&equal(expected,current))return {status:'verified',resultId:params.id,normalization:{kind:'root-delete-contiguous-rank-compaction',changes}};
    }
  }
  return equal(intent.before,current)?{status:'unknown',error:'RESULT_UNCONFIRMED'}:{status:'conflict',error:'NON_TARGET_CHANGED'};
}
async function operate(directory,mode,deps={}){
  if(!['apply','resume','reconcile','verify'].includes(mode))throw error('INVALID_INPUT','未知官网运行操作');
  const initial=storage.openRun(directory),unlock=acquire(path.join(initial.dir,'run.lock'));let release;
  try{
    const run=storage.openRun(initial.dir);checkBound(run);
    const legacy=resource(run.plan.target.shId,deps.resourceRoot,'site-collection'),legacyRelease=legacy.acquire();
    try{pendingOwner(run,legacy.pending());}finally{legacyRelease();}
    const gates=[];const releases=[];
    try{
      if(run.plan.steps.some(s=>s.operation==='asset-upload'))gates.push(resource(run.plan.target.shId,deps.resourceRoot,'site-assets'));
      gates.push(resource(run.plan.target.shId,deps.resourceRoot,'site-collection',run.plan.target.siteId));
      for(const g of gates){releases.push(g.acquire());pendingOwner(run,g.pending());clearKnown(run,g);}
    }catch(e){for(const r of releases.reverse())r();throw e;}
    release=()=>{for(const r of releases.reverse())r();};
    const gate={pending:()=>gates.map(g=>g.pending()).find(Boolean)||null,mark:p=>{for(const g of gates)g.mark(p);},clear:p=>{for(const g of gates)if(g.pending())g.clear(p);}};
    const scope=run.plan.compiled.consistency,matches=(a,b)=>consistency.matches(a,b,scope);
    const state=run.state;
    if(['rejected','conflict'].includes(state.status))return summarize(run);
    const input={target:run.plan.target,identity:{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId},...(scope?.mode==='scoped'?{options:{includeCategories:scope.categories.length>0,includeSlides:false}}:{})};
    const {session}=select(input,deps);
    const observe=async()=>{
      const s=await(deps.inspect||require('./inspect.cjs').inspect)(input,{...deps,load:()=>session});
      require('./snapshot.cjs').validate(s,input.target,input.identity,consistency.needs(scope));
      const bytes=Buffer.from(JSON.stringify(s,null,2)),name='snapshot-'+sha256(bytes)+'.json',file=path.join(run.dir,name);
      if(!fs.existsSync(file))require('../../core/runs/storage.cjs').writeNew(file,s);
      state.observation={path:file,sha256:sha256(fs.readFileSync(file)),snapshotDigest:s.snapshotDigest,checkedAt:s.checkedAt};
      return world(s);
    };
    let current;
    const assetFor=intent=>{
      const file=readBoundFile(path.join(run.dir,'sources'),intent.file);
      return {...intent.asset,bytes:file.bytes,sha256:file.sha256,file:path.join(run.dir,'sources',file.path)};
    };
    const reconcileUpload=async(row,current)=>{
      if(!row.receipt)return {status:'unknown',error:'UPLOAD_RECEIPT_MISSING'};
      try{await upload.verify(session,row.receipt,assetFor(row.intent),deps);}
      catch(e){return {status:['READBACK_MISMATCH','RUN_CORRUPT'].includes(e.code)?'conflict':'unknown',error:e.code||'UPLOAD_UNKNOWN'};}
      return matches(row.intent.before,current)?{status:'verified'}:{status:'conflict',error:'NON_TARGET_CHANGED'};
    };
    try{
      current=await observe();
      // Previously verified objects can be changed externally; check again before dependent writes.
      for(const row of state.steps.filter(s=>s.status==='verified'&&s.intent?.operation==='asset-upload'))await upload.verify(session,row.receipt,assetFor(row.intent),deps);
      // Reuse is a read-only prerequisite, including default apply/verify. Never mark a write pending.
      for(const spec of run.plan.steps.filter(s=>s.operation==='asset-reuse')){
        const row=state.steps.find(s=>s.stepId===spec.stepId);
        await upload.verify(session,spec.receipt,assetFor(spec),deps);
        if(row.status==='planned'){
          Object.assign(row,{status:'verified',reused:true,receipt:spec.receipt,phase:'reused-readback',verifiedAt:new Date().toISOString()});
          run.save(state,'asset-reused');
        }
      }
      for(const row of state.steps){
        if(!['dispatching','accepted','unknown'].includes(row.status))continue;
        if(!row.intent)throw error('RUN_CORRUPT','待核验步骤没有发送意图');
        const outcome=row.intent.operation==='asset-upload'?await reconcileUpload(row,current):reconcileIntent(row.intent,current,scope);Object.assign(row,outcome);
        if(outcome.status==='verified'&&run.plan.evidenceVersion===2)row.observedAfter=current;
        if(outcome.status==='verified'){state.expectedWorld=current;row.verifiedAt=new Date().toISOString();}
        state.status=outcome.status==='verified'?'paused':outcome.status;state.error=outcome.error||null;
        run.save(state,'reconcile');clearKnown(run,gate);
        if(outcome.status!=='verified')return summarize(run);
      }
      const expected=state.expectedWorld||world(run.plan.snapshot);
      if(!matches(expected,current))throw error('PRECONDITION_CHANGED','受管配置或真实依赖已变化；停止覆盖');
      if(state.steps.every(s=>s.status==='verified')){state.status='completed';state.error=null;run.save(state,'verified');return summarize(run);}
      if(['verify','reconcile'].includes(mode)){state.status='paused';run.save(state,'read-only');return summarize(run);}
      for(const spec of run.plan.steps){
        const row=state.steps.find(s=>s.stepId===spec.stepId);if(row.status!=='planned')continue;
        if(spec.dependsOn.some(key=>state.steps.find(s=>s.stepId===key)?.status!=='verified'))throw error('DEPENDENCY_MISSING','依赖尚未核验');
        current=await observe();if(!matches(state.expectedWorld||world(run.plan.snapshot),current))throw error('PRECONDITION_CHANGED','写前受管配置或真实依赖变化；停止覆盖');
        const intent=intentFor(run,spec,state,current);
        if(spec.operation==='ensure-status'&&current.modules.find(m=>m.id===intent.params.id).online===intent.desiredOnline){row.status='verified';row.resultId=intent.params.id;state.expectedWorld=current;run.save(state,'status-already-matches');continue;}
        const isUpload=spec.operation==='asset-upload';
        const asset=isUpload?assetFor(intent):null;
        const req=isUpload?null:writer.prepare(session,spec.operation==='public-patch'?'public-'+spec.section:intent.operation,intent.params);
        if(gate.pending())throw error('RESOURCE_UNRESOLVED','仍有待核验请求');
        gate.mark({runDir:run.dir,runId:run.plan.runId,planHash:run.plan.planHash,stepId:row.stepId});
        await deps.afterPending?.();
        row.intent=intent;row.status='dispatching';state.status='running';run.save(state,'dispatching');
        try{
          await deps.beforeSend?.();
          if(isUpload){
            row.phase='authorizing';row.uploadRequests=1;run.save(state,'upload-authorizing');
            const auth=await upload.authorize(session,asset,deps);
            row.receipt=upload.receipt(auth,session,asset);row.phase='authorized';run.save(state,'upload-authorized');
            await deps.afterUploadAuthorization?.();
            row.phase='put-dispatching';row.uploadRequests=2;run.save(state,'upload-put-dispatching');
            await upload.put(session,auth,asset,deps);
            row.phase='put-returned';
          }else row.receipt=await(deps.send||writer.send)(req,session,deps);
          await deps.afterResponse?.();
          row.status='accepted';run.save(state,'accepted');
        }catch(e){
          row.status=e.definitiveRejection?'rejected':'unknown';state.status=row.status;state.error=e.code||'WRITE_UNKNOWN';run.save(state,'send-stopped');clearKnown(run,gate);return summarize(run);
        }
        current=await observe();const outcome=isUpload?await reconcileUpload(row,current):reconcileIntent(intent,current,scope);Object.assign(row,outcome);
        if(outcome.status==='verified'&&run.plan.evidenceVersion===2)row.observedAfter=current;
        state.status=outcome.status==='verified'?'paused':outcome.status;state.error=outcome.error||null;
        if(outcome.status==='verified'){state.expectedWorld=current;row.verifiedAt=new Date().toISOString();}
        run.save(state,'readback');clearKnown(run,gate);if(outcome.status!=='verified')return summarize(run);
        await deps.afterStep?.(spec);
      }
      state.status='completed';state.error=null;run.save(state,'completed');return summarize(run);
    }catch(e){
      const durable=run.state;durable.error=e.code||'EXECUTION_STOPPED';
      const unresolved=durable.steps.some(s=>['dispatching','accepted','unknown'].includes(s.status));
      durable.status=unresolved?'unknown':e.code==='PRECONDITION_CHANGED'?'conflict':'paused';run.save(durable,'stopped');throw e;
    }
  }finally{if(release)release();unlock();}
}
function status(directory){return summarize(storage.openRun(directory));}
module.exports={preview,operate,status,binding,world,reconcileIntent,checkBound};
