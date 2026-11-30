'use strict';
const {fs,path,hash,sha,error,ensure,read,select,fileHash}=require('./common.cjs');
const {openRun,replace}=require('../../core/runs/storage.cjs'),{acquire}=require('../../core/runs/locks.cjs');
const api=require('./api.cjs'),upload=require('./upload.cjs'),{mapping,assetMapping}=require('./mapping.cjs'),{rewrite,discover,esc}=require('./resources.cjs'),{verifyRecord,checkDetail}=require('./verify.cjs');
const open=dir=>openRun(dir,'article.migrate');
function status(directory){
 const run=open(directory),records=run.state.records;
 return {runDir:run.dir,runId:run.plan.runId,capabilityId:'article.migrate',status:run.state.status,publication:run.plan.input.publication,identity:run.plan.identity,records,steps:run.state.steps,error:run.state.error||null,
  counts:{total:records.length,requestAccepted:records.filter(r=>r.articleId).length,recordVerified:records.filter(r=>r.verification?.recordVerified).length,contentVerified:records.filter(r=>r.verification?.contentVerified).length,partial:records.filter(r=>r.status==='partial').length,unknown:records.filter(r=>r.status==='unknown').length,blocked:records.filter(r=>r.status==='blocked').length}};
}
function aggregate(state){
 if(state.steps.some(s=>['dispatching','unknown'].includes(s.status)))return 'unknown';
 if(state.records.some(r=>['blocked','partial'].includes(r.status)))return 'partial';
 if(state.records.every(r=>r.status==='verified'))return 'completed';return 'paused';
}
function immutable(run){
 for(const row of run.plan.records)if(row.htmlFile&&fileHash(path.join(run.dir,row.htmlFile))!==row.htmlSha256)throw error('SOURCE_CHANGED','冻结正文发生变化');
 for(const asset of Object.values(run.plan.assets))if(fileHash(path.join(run.dir,asset.file))!==asset.sha256)throw error('SOURCE_CHANGED','冻结资源发生变化');
}
function assetFor(run,id){const a=run.plan.assets[id];return {...a,file:path.join(run.dir,a.file)};}
async function operate(directory,command,deps={}){
 const release=acquire(path.join(path.resolve(directory),'article.run.lock'));
 try{
  const run=open(directory),plan=run.plan;immutable(run);
  if(plan.offline)throw error('CONTRACT_UNRESOLVED','离线计划需重新生成在线预览');
  const currentBinding=require('./plan.cjs').binding();
  if(hash(plan.binding)!==hash(currentBinding))throw error('VERSION_MISMATCH','文章计划绑定的源码或契约已改变，请使用原版本核验/续写');
  if(currentBinding.capability?.lifecycle!=='ready')throw error('CONTRACT_UNRESOLVED','文章迁移能力尚未开放');
  const superseded=new Set(currentBinding.assessments.map(a=>a.supersedes).filter(Boolean));
  if(currentBinding.assessments.some(a=>!superseded.has(a.assessmentId)&&['suspected-drift','confirmed-drift'].includes(a.state)&&Object.entries(a.scope).every(([k,v])=>String(k==='authKind'?'admin':plan.identity[k])===String(v))))throw error('CONTRACT_DRIFT','文章契约存在适用范围内的未解决漂移');
  const {session,identity}=select({target:plan.input.target,identity:plan.identity},deps);
  if(hash(identity)!==hash(plan.identity))throw error('SCOPE_MISMATCH','运行身份变化');
  let state=structuredClone(run.state),verifiedCount=0;
  const save=kind=>{
   for(const r of state.records)if(['verified','partial'].includes(r.status)&&r.verification?.recordVerified)delete r.error;
   state.error=state.records.find(r=>['unknown','blocked'].includes(r.status)&&r.error)?.error||null;
   state.status=aggregate(state);run.save(state,kind);
  };
  const step=id=>state.steps.find(s=>s.stepId===id);
  const set=(s,status,extra={})=>{Object.assign(s,{status},extra);save(s.stepId+':'+status);};
  // A confirmed permission rejection halts the identity, including later resumes.
  if(state.steps.some(s=>s.rejection?.code==='PERMISSION_DENIED'))return status(directory);
  async function objectBase(asset,prefix,typeName){
   if(asset.reuse){const receipt={...asset.reuse,reused:true,asset:{...asset,file:path.relative(run.dir,asset.file).split(path.sep).join('/')}};await upload.verify(session,receipt,asset,deps);return receipt;}
   const authStep=step(prefix+'-auth'),putStep=step(prefix+'-put');
   if(putStep.status==='verified'){if(authStep.status!=='verified')set(authStep,'verified');return putStep.receipt;}
   if(['dispatching','unknown','accepted'].includes(putStep.status)){
    if(!putStep.receipt)throw error('UPLOAD_UNKNOWN','上传key收据缺失');
    await upload.verify(session,putStep.receipt,asset,deps);set(putStep,'verified');return putStep.receipt;
   }
   if(authStep.status!=='planned'){
    if(deps.retryUploadAuthorization&&putStep.status==='planned')set(authStep,'planned',{supersededReceipt:authStep.receipt||null,explicitAuthorizationRetry:true});
    else throw error('AUTHORIZATION_UNKNOWN','上传授权已发送或凭证已离开进程；先回查，不自动申请新key');
   }
   set(authStep,'dispatching');
   const auth=await api.call(session,'authorize',{typeName,fileName:asset.name},deps);
   const receipt={...upload.authorization(auth,session),asset:{...asset,file:path.relative(run.dir,asset.file).split(path.sep).join('/')}};
   set(authStep,'accepted',{receipt});
   set(putStep,'dispatching',{receipt});
   await upload.put(session,auth,asset,deps);set(putStep,'accepted');
   await upload.verify(session,receipt,asset,deps);set(putStep,'verified');set(authStep,'verified');return receipt;
  }
  async function object(asset,prefix,typeName){
   if(typeName==='fullInput'||asset.reuse)return objectBase(asset,prefix,typeName);
   const cache=assetMapping(plan,asset,deps),unlock=cache.lock();
   try{
    const existing=cache.read();
    if(existing?.status==='verified'){
     await upload.verify(session,existing.receipt,asset,deps);
     if(step(prefix+'-put').status==='planned')for(const id of [prefix+'-auth',prefix+'-put'])set(step(id),'verified',{reused:true,receipt:existing.receipt});
     return existing.receipt;
    }
    if(existing&&existing.runDir!==run.dir)throw error('UPLOAD_UNKNOWN','另一任务有该媒体的未核验上传，请先核对原任务');
    cache.write({status:'pending',runDir:run.dir,planHash:plan.planHash});
    const receipt=await objectBase(asset,prefix,typeName);cache.write({status:'verified',runDir:run.dir,receipt});return receipt;
   }finally{unlock();}
  }
  for(const row of plan.records){
   const record=state.records[row.index];if(row.blocked)continue;
   const map=mapping(plan,row,deps),unlock=map.lock();
   try{
    const create=step('article-'+row.index);let prior=map.read();
    const rowAssets=new Set([row.cover,...row.attachments.map(a=>a.assetId),...row.refs.flatMap(r=>r.values.map(v=>v.assetId))].filter(Boolean));
    const rowSteps=new Set(plan.steps.filter(s=>s.rowIndex===row.index||rowAssets.has(s.assetId)).map(s=>s.stepId));
    if(state.steps.some(s=>s.rejection&&rowSteps.has(s.stepId)))continue;
    if(prior&&prior.fingerprint!==row.fingerprint)throw error('SOURCE_CHANGED','该来源已登记其他内容版本；第一期不自动更新或新增');
    if(prior?.runDir&&prior.runDir!==run.dir){
     if(prior.status!=='verified'||!prior.created)throw error('ARTICLE_CREATE_UNKNOWN','该来源在另一任务中有未核验写入');
     record.articleId=prior.created.articleId;record.created=prior.created;record.reused=true;
     record.verification=await verifyRecord(plan,row,prior.created,session,deps);record.status=row.issues.length?'partial':'verified';
     const assets=new Set([row.cover,...row.attachments.map(a=>a.assetId),...row.refs.flatMap(r=>r.values.map(v=>v.assetId))].filter(Boolean));
     for(const spec of plan.steps)if((spec.rowIndex===row.index||assets.has(spec.assetId))&&step(spec.stepId).status==='planned')set(step(spec.stepId),'verified',{reused:true,...(spec.kind==='create'?{articleId:prior.created.articleId,created:prior.created}:{})});
     save('reused');continue;
    }
    if(command==='verify'){
     if(!create?.articleId){record.status=record.status==='unknown'?'unknown':'blocked';record.error={code:'NOT_CREATED'};save('verify-not-created');continue;}
     record.verification=await verifyRecord(plan,row,create.created,session,deps);record.articleId=create.articleId;record.created=create.created;record.status=row.issues.length?'partial':'verified';set(create,'verified');
     map.write({status:'verified',runDir:run.dir,runId:plan.runId,planHash:plan.planHash,created:create.created});continue;
    }
    if(command==='reconcile'){
     for(const p of state.steps.filter(s=>s.receipt&&s.stepId.endsWith('-put')&&['dispatching','unknown','accepted'].includes(s.status))){const asset=p.receipt.asset;await upload.verify(session,p.receipt,{...asset,file:path.join(run.dir,asset.file)},deps);set(p,'verified');const a=step(p.stepId.replace(/-put$/,'-auth'));if(a)set(a,'verified');}
     if(create.status==='verified')continue;
     if(create.created&&create.articleId){record.verification=await verifyRecord(plan,row,create.created,session,deps);record.status=row.issues.length?'partial':'verified';set(create,'verified');map.write({status:'verified',runDir:run.dir,created:create.created});continue;}
     if(!create.payload||!['dispatching','unknown'].includes(create.status))continue;
     let candidates=[];
     if(deps.articleId&&deps.sourceKey===row.sourceKey)candidates=[await api.call(session,'detail',{id:deps.articleId},deps)];
     else if(row.article.kind==='body'){
      for(const r of await api.list(session,{keyword:row.article.title},deps))if(r.contentUrl===create.payload.contentUrl)candidates.push(await api.call(session,'detail',{id:r.id},deps));
     }
     const matches=candidates.filter(d=>{try{checkDetail(plan,row,create.payload,d);return true;}catch{return false;}});
     if(matches.length!==1){record.status='unknown';save('reconcile-unresolved');continue;}
     create.articleId=String(matches[0].id);create.created={...create.expected,articleId:create.articleId,payload:create.payload};
     record.articleId=create.articleId;record.created=create.created;record.verification=await verifyRecord(plan,row,create.created,session,deps);record.status=row.issues.length?'partial':'verified';set(create,'verified');map.write({status:'verified',runDir:run.dir,created:create.created});continue;
    }
    if(create.status==='verified'){
     record.verification=await verifyRecord(plan,row,create.created,session,deps);record.status=row.issues.length?'partial':'verified';save('resume-readback');map.write({status:'verified',runDir:run.dir,runId:plan.runId,planHash:plan.planHash,created:create.created});continue;
    }
    if(create.status!=='planned')throw error('ARTICLE_CREATE_UNKNOWN','创建曾发送，请先reconcile');
    if(prior?.status==='pending'&&prior.runDir===run.dir){
     // A complete journal at planned proves create was never dispatched. Require
     // the exact run/plan; foreign or incomplete evidence remains blocked.
     if(prior.planHash!==plan.planHash||prior.runId!==plan.runId||create.payload||create.expected||create.articleId)throw error('ARTICLE_CREATE_UNKNOWN','跨任务映射有未核验创建');
     record.pendingRecovered=true;save('pending-before-dispatch-recovered');
    }
    const receipts={},ids=[row.cover,...row.attachments.map(a=>a.assetId),...row.refs.flatMap(r=>r.values.map(v=>v.assetId))].filter(Boolean);
    for(const assetId of new Set(ids)){
     receipts[assetId]=await object(assetFor(run,assetId),'asset-'+assetId,'ueditor');
     if(deps.pauseAfterObjects&&++verifiedCount>=deps.pauseAfterObjects){state.status='paused';run.save(state,'controlled-pause');return status(directory);}
    }
    let body=null;
    if(row.article.kind==='body'){
     const html=fs.readFileSync(path.join(run.dir,row.htmlFile),'utf8');
     // Failed inline data references must use the original attribute value, not its audit hash.
     const original=discover(html,{audit:row.article.provenance?.resourceAudit,baseUrl:row.article.source.url}),refs=row.refs.map((r,i)=>({...r,values:r.values.map((v,j)=>({...v,original:original.refs[i].values[j].url}))}));
     let rendered=rewrite(html,refs,v=>v.assetId?receipts[v.assetId].url:v.original);
     const rewritten=discover(rendered,{baseUrl:row.article.source.url,attachmentUrls:refs.filter(r=>r.kind==='attachment').flatMap(r=>r.values.map(v=>v.assetId?receipts[v.assetId].url:v.original))});
     if(rewritten.text!==original.text||hash(rewritten.refs.map(r=>({kind:r.kind,attr:r.attr,count:r.values.length})))!==hash(original.refs.map(r=>({kind:r.kind,attr:r.attr,count:r.values.length}))))throw error('READBACK_MISMATCH','资源改写改变正文文字或资源次数');
     const attachments=row.attachments.filter(a=>a.assetId);
     if(attachments.length)rendered+='\n<section data-xhy-attachments="v1"><p>附件下载</p>'+attachments.map(a=>'<p><a href="'+esc(receipts[a.assetId].url)+'">'+esc(a.name)+'</a></p>').join('')+'</section>';
     const file=path.join(run.dir,'rendered',row.index+'.txt');fs.writeFileSync(file,rendered);
     const asset={file,sha256:sha(Buffer.from(rendered)),bytes:Buffer.byteLength(rendered),mime:'text/html; charset=utf-8',name:'article-'+plan.runId+'-'+row.index+'.txt'};
     body=await object(asset,'body-'+row.index,'fullInput');
    }
    const payload=api.payload(plan,row,body?.url,receipts[row.cover]?.url),expected={body,assets:Object.values(receipts)};
    map.write({status:'pending',runDir:run.dir,runId:plan.runId,planHash:plan.planHash});
    set(create,'dispatching',{payload,expected});
    const result=await api.call(session,'create',payload,deps);
    const articleId=require('./common.cjs').id(result,'返回文章ID');
    const created={...expected,articleId,payload};record.articleId=articleId;record.created=created;record.status='created';set(create,'accepted',{articleId,created});
    map.write({status:'created',runDir:run.dir,runId:plan.runId,planHash:plan.planHash,created});
    record.verification=await verifyRecord(plan,row,created,session,deps);record.status=row.issues.length?'partial':'verified';set(create,'verified');map.write({status:'verified',runDir:run.dir,runId:plan.runId,planHash:plan.planHash,created});
   }catch(e){
    for(const s of state.steps)if(s.status==='dispatching'){s.status=e.definiteRejection?'rejected':'unknown';if(e.definiteRejection)s.rejection={code:e.code,httpStatus:e.httpStatus,errno:e.errno};}
    delete record.verification;
    record.status=state.steps.some(s=>s.status==='unknown')?'unknown':'blocked';record.error={code:e.code||'INTERNAL_ERROR',...(e.httpStatus!==undefined?{httpStatus:e.httpStatus}:{}),...(e.errno!==undefined?{errno:e.errno}:{}),...(e.serverMessage?{serverMessage:e.serverMessage}: {})};state.error=record.error;save('record-error');
    if(['AUTH_EXPIRED','VERSION_REQUIRED','SCOPE_MISMATCH','PERMISSION_DENIED'].includes(e.code))break;
   }finally{unlock();}
  }
  state.status=aggregate(state);run.save(state,command+'-complete');return status(directory);
 }finally{release();}
}
module.exports={open,status,operate,immutable,aggregate};
