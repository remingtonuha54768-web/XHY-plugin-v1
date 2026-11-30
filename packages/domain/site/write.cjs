'use strict';
const {buildRequest}=require('../../core/transport/admin-request.cjs');
const {parseJson,error,keys,id}=require('./common.cjs');
const SPECS={create:['json','/infoApp/web/addModule',['shId','siteId','parentId','showType','settings']],
  'navigation-save':['form','/infoApp/web/saveNavBars',['shId','siteId','navBars']],
  'public-global':['json','/infoApp/web/updateGlobalSetting',['shId','siteId',...Object.keys(require('./public.cjs').FIELDS.global)]],
  'public-head':['json','/infoApp/web/updateHeadSetting',['shId','siteId',...Object.keys(require('./public.cjs').FIELDS.head)]],
  'public-foot':['json','/infoApp/web/updateFootSetting',['shId','siteId',...Object.keys(require('./public.cjs').FIELDS.foot)]],
  update:['json','/infoApp/web/updateModule',['shId','siteId','parentId','showType','settings','id']],
  'ensure-status':['form','/infoApp/web/updateModuleStatus',['shId','siteId','id']],
  delete:['form','/infoApp/web/deleteModule',['shId','siteId','id']]};
function prepare(session,operation,params){
  if(!Object.hasOwn(SPECS,operation))throw error('CONTRACT_UNRESOLVED','官网写操作未开放');
  const [method,url,allowed]=SPECS[operation];keys(params,allowed,'写参数');
  for(const k of ['shId','siteId',...(operation.startsWith('public-')||operation==='navigation-save'?[]:[operation==='create'?'parentId':'id'])])id(params[k]);
  if(operation==='navigation-save')require('./navigation.cjs').tree(parseJson(params.navBars),{input:true});
  if(operation.startsWith('public-'))require('./public.cjs').validateParams(operation.slice(7),params);
  if(operation==='create'){
    if(!require('../../../contracts/protocols/site-module-create.v1.json').supportedShowTypes.includes(params.showType))throw error('CONTRACT_UNRESOLVED','该类型新增尚未开放');
    if(params.showType===19){if(typeof params.settings?.customerContent!=='string')throw error('INVALID_INPUT','富文本需要完整内容');}
    else {if(params.showType!==0)id(params.settings?.categorySn,'栏目编号');if(typeof params.settings?.title!=='string')throw error('INVALID_INPUT','容器/原生列表需要标题');}
  }
  if(operation==='update'){
    if(!require('../../../contracts/protocols/site-module-save.v1.json').supportedShowTypes.includes(params.showType))throw error('CONTRACT_UNRESOLVED','该类型的更新尚未开放');
    if(params.showType===19){if(typeof params.settings?.customerContent!=='string')throw error('INVALID_INPUT','富文本需要完整内容');}
    else if(params.showType!==0)id(params.settings?.categorySn,'栏目编号');
  }
  const registry=require('../../core/registry.cjs').loadRegistry(),cid='admin.site.'+(operation==='ensure-status'?'status':operation)+(operation.startsWith('public-')?'.v2':'.v1'),contract=registry.contracts[cid];
  if(!contract||contract.path!==url||contract.method!=='POST'||contract.encoding!==method||contract.effect!=='write'||registry.catalog.bindings[cid]?.adapterId!=='site-build-v2')throw error('CONTRACT_UNRESOLVED','写入契约与适配器不匹配');
  registry.validateInput(cid,params);
  return buildRequest(session,method,url,params);
}
async function send(req,session,deps={}){
  let response;
  try{response=await(deps.fetcher||fetch)(req.url,{...req.init,signal:AbortSignal.timeout(30000)});}catch{throw error('WRITE_UNKNOWN','写响应未知；不得重放');}
  let body;try{body=parseJson(await response.text());}catch{throw error('WRITE_UNKNOWN','写响应无法解析；不得重放');}
  if(!body||body.errno===null||!Object.hasOwn(body,'errno')||!/^(0|[1-9]\d*)$/.test(String(body.errno)))throw error('WRITE_UNKNOWN','写响应缺少明确业务状态');
  if(Number(body.errno)!==0){const e=error([401,556].includes(Number(body.errno))?'AUTH_EXPIRED':Number(body.errno)===403?'PERMISSION_DENIED':'BUSINESS_REJECTED','服务端明确拒绝，停止当前身份');e.definitiveRejection=true;e.errno=String(body.errno);throw e;}
  if(!response.ok)throw error('WRITE_UNKNOWN','HTTP与业务状态冲突；不得重放');
  // Never persist server messages, credentials or arbitrary response payloads.
  return {errno:0,httpStatus:response.status,receivedAt:new Date().toISOString()};
}
module.exports={prepare,send,SPECS};
