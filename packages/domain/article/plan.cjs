'use strict';
const {fs,path,hash,sha,id,ensure,error,select}=require('./common.cjs');
const {normalize,sourceKey}=require('./input.cjs'),api=require('./api.cjs'),{discover}=require('./resources.cjs'),{download}=require('./download.cjs');
const {createRun}=require('../../core/runs/storage.cjs');
const ROOT=path.resolve(__dirname,'../../..');
function binding(){
 const registry=require('../../core/registry.cjs').loadRegistry();
 const files=['article-cli.cjs','package-lock.json','contracts/protocols/cos-object.v1.json','contracts/schemas/article-migrate.input.json','packages/core/registry.cjs','packages/core/transport/service-request.cjs','packages/core/transport/admin-request.cjs','packages/core/runs/storage.cjs','packages/core/runs/locks.cjs','packages/core/values.cjs','sign.cjs',...fs.readdirSync(__dirname).filter(n=>n.endsWith('.cjs')).map(n=>'packages/domain/article/'+n)];
 return {nodeMajor:process.versions.node.split('.')[0],capability:registry.capabilities['article.migrate'],assessments:registry.catalog.assessments.filter(a=>Object.values(api.SPECS).some(s=>s[0]===a.contractId)),contracts:Object.fromEntries(Object.values(api.SPECS).map(s=>[s[0],registry.contractHashes[s[0]]])),implementation:Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(path.join(ROOT,f)))]))};
}
async function inspect(input,deps={}){const normalized=normalize(input),{session,identity}=select(normalized,deps);const categories=await api.categories(session,deps);return {status:'completed',identity,categories,publication:normalized.publication,articles:normalized.articles.length};}
async function preview(input,directory,deps={}){
 const normalized=normalize(input);if(fs.existsSync(directory))throw error('INVALID_INPUT','run-dir必须是新目录');
 const offline=!!deps.offline,{session,identity}=offline?{session:null,identity:{shId:normalized.target.shId,branchId:normalized.identity.branchId||'0',adminId:normalized.identity.adminId||'0'}}:select(normalized,deps);
 const categories=offline?[]:await api.categories(session,deps),assets={},records=[],steps=[];
 const parent=path.dirname(path.resolve(directory));if(!fs.existsSync(parent))throw error('INVALID_INPUT','任务父目录不存在');
 const staging=fs.mkdtempSync(path.join(parent,'.article-preview-'));ensure(path.join(staging,'assets'));ensure(path.join(staging,'input'));
 try{
  for(let index=0;index<normalized.articles.length;index++){
   const article=normalized.articles[index],row={index,article,sourceKey:sourceKey(article),issues:[],refs:[],attachments:[],cover:null};
   if(!offline)for(const cat of article.categoryIds)if(!categories.some(v=>v.id===cat))throw error('SCOPE_MISMATCH','栏目ID不在目标协会/分会中：'+cat);
   let html='',analysis={refs:[],text:'',unsupported:[]};
   if(article.kind==='body'){html=fs.readFileSync(path.resolve(deps.baseDir||'.',article.htmlFile),'utf8');analysis=discover(html,{audit:article.provenance?.resourceAudit,baseUrl:article.source.url});fs.writeFileSync(path.join(staging,'input',index+'.html'),html);row.htmlFile='input/'+index+'.html';row.htmlSha256=sha(Buffer.from(html));}
   row.textHash=hash(analysis.text);row.summary=article.summary??analysis.text.slice(0,50);
   for(const kind of analysis.unsupported)row.issues.push({code:'UNSUPPORTED_RESOURCE',resource:kind});
   row.issues.push(...(analysis.issues||[]));
   async function prepare(spec){
    try{
     if(offline&&spec.url&&!spec.url.startsWith('data:'))throw error('OFFLINE_RESOURCE','离线未下载资源');
     const a=await download(spec,{directory:path.join(staging,'assets'),baseUrl:article.source.url,baseDir:spec.file?deps.baseDir||'.':article.htmlFile?path.dirname(path.resolve(deps.baseDir||'.',article.htmlFile)):deps.baseDir,...deps.downloadOptions,fetcher:deps.sourceFetcher||deps.fetcher});
     let reuse=null;
     if(spec.url&&/^https:\/\//.test(spec.url)){
      const u=new URL(spec.url,article.source.url);if(['console.shanghuiyidisk.com','pcweb.shanghuiyidisk.com','cdn.xiehuiyi.com'].includes(u.hostname)&&u.pathname.startsWith('/shy/'+identity.shId+'/'))reuse={url:u.toString(),key:decodeURIComponent(u.pathname.slice(1)),configVersion:1};
     }
     assets[a.assetId]={...assets[a.assetId],...a,file:'assets/'+a.assetId,...(reuse?{reuse}:{})};return a.assetId;
    }catch(e){row.issues.push({code:e.code||'RESOURCE_MISSING',kind:spec.kind,reference:spec.url?.startsWith('data:')?'inline-data':spec.file||spec.url||'',message:e.code||'资源不可读取'});return null;}
   }
   for(const ref of analysis.refs){const next={...ref,values:[]};for(const value of ref.values){
    const assetId=await prepare({url:value.url,kind:ref.kind});
    next.values.push({url:value.url.startsWith('data:')?'inline:'+sha(Buffer.from(value.url)):value.url,descriptor:value.descriptor,assetId});
   }row.refs.push(next);}
   if(article.cover)row.cover=await prepare({...article.cover,kind:'image'});
   for(const attachment of article.attachments)row.attachments.push({name:attachment.name,assetId:await prepare({...attachment,kind:'attachment'})});
   row.fingerprint=hash({publication:normalized.publication,resourcePolicy:normalized.resourcePolicy,article:{...article,htmlFile:row.htmlSha256||null},resourceHashes:row.refs.flatMap(r=>r.values.map(v=>v.assetId)),cover:row.cover,attachments:row.attachments});
   row.blocked=row.issues.length>0&&normalized.resourcePolicy.onMissing==='block';
   if(article.provenance?.partial)row.issues.push({code:'UPSTREAM_PARTIAL',message:'已显式接受上游partial清单'});records.push(row);
  }
  const used=new Set(records.filter(r=>!r.blocked).flatMap(r=>[r.cover,...r.attachments.map(a=>a.assetId),...r.refs.flatMap(x=>x.values.map(v=>v.assetId))]).filter(Boolean));
  for(const assetId of used)if(!assets[assetId].reuse)steps.push({stepId:'asset-'+assetId+'-auth',kind:'authorize',assetId,contractId:'resource.cos.authorize.v1'},{stepId:'asset-'+assetId+'-put',kind:'put',assetId,contractId:'protocol.cos.object.v1'});
  for(const row of records.filter(r=>!r.blocked)){
   if(row.article.kind==='body')steps.push({stepId:'body-'+row.index+'-auth',kind:'authorize',rowIndex:row.index,contractId:'resource.cos.authorize.v1'},{stepId:'body-'+row.index+'-put',kind:'put',rowIndex:row.index,contractId:'protocol.cos.object.v1'});
   steps.push({stepId:'article-'+row.index,kind:'create',rowIndex:row.index,contractId:'admin.article.create.v1'});
  }
  // A blocked task still needs a journal but contains no runnable remote side effect.
  if(!steps.length)steps.push({stepId:'blocked',kind:'blocked',contractId:'admin.article.create.v1'});
  const body={schemaVersion:1,runId:require('node:crypto').randomUUID(),capabilityId:'article.migrate',createdAt:new Date().toISOString(),timezone:'Asia/Shanghai',input:normalized,identity,categories,offline,binding:binding(),assets,records,steps};
  const run=createRun(directory,body,{status:'preview',steps:steps.map(s=>({stepId:s.stepId,status:'planned'})),records:records.map(r=>({index:r.index,status:r.blocked?'blocked':'prepared',issues:r.issues})),error:null});
  for(const name of ['input','assets'])fs.renameSync(path.join(staging,name),path.join(run.dir,name));
  ensure(path.join(run.dir,'rendered'));return require('./run.cjs').status(run.dir);
 }catch(e){throw e;}finally{fs.rmSync(staging,{recursive:true,force:true});}
}
module.exports={preview,inspect,binding};
