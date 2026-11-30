'use strict';
const {parseJson,id,error}=require('./common.cjs');
const {buildServiceRequest}=require('../../core/transport/service-request.cjs');
const SPECS={categories:['admin.article.categories.v1','admin','get','/infoApp/category/categoryList'],list:['admin.article.list.v1','admin','json','/infoApp/article/list'],detail:['admin.article.detail.v1','admin','get','/infoApp/article/{id}/detail'],create:['admin.article.create.v1','admin','json','/infoApp/article/add'],authorize:['resource.cos.authorize.v1','resource','form','/cos/authV2']};
async function call(session,action,params,deps={}){
 if(deps.call)return deps.call(session,action,params);
 const spec=SPECS[action];if(!spec)throw error('CONTRACT_UNRESOLVED','未知文章接口');
 const [contractId,service,method,template]=spec;
 const registry=deps.registry||require('../../core/registry.cjs').loadRegistry();
 const c=registry.contracts[contractId];
 if(!c||c.path!==template||c.service!==service||c.authKind!=='admin'||c.method!==(method==='get'?'GET':'POST')||c.effect!==(['create','authorize'].includes(action)?'write':'read')||registry.catalog.bindings[contractId]?.adapterId!=='article-migrate-v1'||c.encoding!==({get:'query',json:'json',form:'form'}[method]))throw error('CONTRACT_UNRESOLVED','文章契约与适配器不匹配');
 registry.validateInput(contractId,{...params,shId:id(session.shId)});
 if(session.expired)throw error('AUTH_EXPIRED','会话过期');
 const p=template.includes('{id}')?template.replace('{id}',id(params.id)):template;
 const req=buildServiceRequest(session,service,method,p,params);
 let res,body;
 try{res=await (deps.fetcher||fetch)(req.url,{...req.init,signal:AbortSignal.timeout(60000)});const raw=await res.text();if(res.status===403){try{body=parseJson(raw);}catch{body={};}}else body=parseJson(raw);}
 catch{throw Object.assign(error(c.effect==='write'?'WRITE_UNKNOWN':'NETWORK_UNKNOWN','请求或响应结果未知；未重试'),{requestSent:'unknown'});}
 if([401,556].includes(res.status)||[401,556].includes(Number(body?.errno))){deps.expire?.(session);throw error('AUTH_EXPIRED','服务端会话已过期，停止发送');}
 if(Number(body?.errno)===496)throw error('VERSION_REQUIRED','服务端要求更新前端版本');
 if(!res.ok||!body||!Object.hasOwn(body,'errno')||Number(body.errno)!==0){
  const denied=res.status===403||Number(body?.errno)===403;
  const e=error(denied?'PERMISSION_DENIED':'BUSINESS_REJECTED','后台请求未成功；未重试');e.httpStatus=res.status;e.errno=body?.errno;
  e.definiteRejection=denied||(res.ok&&Object.hasOwn(body||{},'errno')&&Number.isFinite(Number(body.errno))&&Number(body.errno)!==0);
  // Error messages are bounded and scrubbed; no raw envelopes/credentials reach journals.
  e.serverMessage=String(body?.errmsg||'').slice(0,240).replaceAll(session.token||'\0','[redacted]').replaceAll(session.zToken||'\0','[redacted]');throw e;
 }
 return body.data;
}
async function categories(session,deps){
 const data=await call(session,'categories',{},deps);if(!Array.isArray(data))throw error('CONTRACT_DRIFT','栏目树响应异常');
 const rows=[];function walk(list,parent=[]){for(const v of list){
  if(v.shId!==undefined&&id(v.shId)!==id(session.shId))throw error('SCOPE_MISMATCH','栏目不属于目标协会');
  if(id(v.branchId??'0')!==id(session.branchId??'0'))continue;
  rows.push({id:id(v.id),categorySn:id(v.categorySn),name:v.categoryName,path:[...parent,v.categoryName],leaf:!v.list?.length});walk(v.list||[],[...parent,v.categoryName]);
 }}walk(data);return rows;
}
async function list(session,args={},deps={}){
 const rows=[],seen=new Set();let expected;
 for(let page=1;page<=10000;page++){
  const d=await call(session,'list',{page,size:100,publishStatus:'',...args},deps)||{};
  const chunk=d.list||[];if(!Array.isArray(chunk))throw error('CONTRACT_DRIFT','文章列表结构异常');
  if(d.count!==undefined){if(!Number.isSafeInteger(Number(d.count))||Number(d.count)<0)throw error('CONTRACT_DRIFT','文章总数无效');if(expected!==undefined&&expected!==Number(d.count))throw error('SOURCE_CHANGED','文章分页总数变化');expected=Number(d.count);}
  for(const r of chunk){const key=id(r.id);if(seen.has(key))throw error('CONTRACT_DRIFT','文章分页重复ID');seen.add(key);rows.push({...r,id:key});}
  if(!chunk.length||chunk.length<100||rows.length===expected){if(expected!==undefined&&rows.length!==expected)throw error('CONTRACT_DRIFT','文章分页不完整');return rows;}
 }
 throw error('CONTRACT_DRIFT','文章分页超过上限');
}
function payload(plan,row,contentUrl,cover){
 const p={shId:plan.identity.shId,branchId:plan.identity.branchId,categoryIds:row.article.categoryIds,title:row.article.title,publishTime:row.article.publishTime,publishStatus:plan.input.publication==='published'?1:0,thumbImg:cover||'',source:row.article.sourceName||'',foreword:row.summary,contentUrl:row.article.kind==='body'?contentUrl:null,openOuterLink:row.article.kind==='external',showViews:true,minaShowH5:false,publicStatus:1,openAudioLink:false,visible:3,draft:'',tagId:''};
 if(row.article.kind==='external'){p.remoteUrl=row.article.remoteUrl;p.resourceType=0;}
 return p;
}
module.exports={call,categories,list,payload,SPECS};
