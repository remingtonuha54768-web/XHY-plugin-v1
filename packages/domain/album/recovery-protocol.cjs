'use strict';
// Explicit protocol adapters. v2 is a synthetic compatibility contract, never a production endpoint claim.
const {buildRequest}=require('../../core/transport/admin-request.cjs');
const {id}=require('../../core/values.cjs');
const {error}=require('../../core/runs/storage.cjs');
const transport=require('./transport.cjs');
const OLD=['admin.album.list.v1','admin.album.detail.v1'];
const NEXT=['admin.album.list.v2','admin.album.detail.v2'];
function select(before,after,adapterId='album-readback-identity-v1'){
  if(!['album-readback-identity-v1','album-readback-query-v2'].includes(adapterId))throw error('RECOVERY_MAPPING_INVALID','未知恢复适配器');
  const cross=adapterId==='album-readback-query-v2';
  const target=cross?NEXT:OLD;
  for(let i=0;i<2;i++){
    const a=before.contracts[OLD[i]],b=after.contracts[target[i]];
    if(a?.effect!=='read'||a.authKind!=='admin'||b?.effect!=='read'||b.authKind!=='admin')throw error('RECOVERY_MAPPING_INVALID','恢复契约缺失或身份/副作用不符');
    if(!cross && before.contractHashes[OLD[i]]!==after.contractHashes[target[i]])throw error('RECOVERY_MAPPING_INVALID','同标识契约被修改');
    if(cross && (b.method!=='GET'||b.encoding!=='query'||b.path!==['/album/query','/album/detail'][i]||after.catalog.bindings[target[i]]?.adapterId!=='album-readback-query-v2'))throw error('RECOVERY_MAPPING_INVALID','新协议与已登记转换器不符');
  }
  return {adapterId:cross?'album-readback-query-v2':'album-readback-identity-v1',environment:cross?'synthetic':'production',targets:target};
}
function reader(registry,session,deps,profile){
  if(profile.environment==='production')return transport.reader(registry,session,deps);
  // Synthetic protocol requires an explicitly injected transport; CLI cannot enable it.
  if(deps.allowSyntheticProtocol!==true||typeof deps.fetcher!=='function')throw error('CONTRACT_UNRESOLVED','v2仅有离线协议证据，不能发送生产请求');
  return async(_session,method,url,params)=>{
    if(method!=='get')throw error('RECOVERY_MAPPING_INVALID','只读转换不允许写入');
    const detail=/^\/album\/(\d+)\/detail$/.exec(url);
    const index=detail?1:url==='/album/list'?0:-1;
    if(index<0)throw error('CONTRACT_UNRESOLVED','未知回查操作');
    const contractId=profile.targets[index],c=registry.contracts[contractId];
    const input=detail?{id:id(detail[1])}:{pageNumber:params.page,pageSize:params.limit,search:params.keyword||''};
    registry.validateInput(contractId,input);
    const response=await transport.send(buildRequest(session,'get',c.path,input),session,deps),data=response.data;
    if(!data||typeof data!=='object'||(index===0?(!Array.isArray(data.items)||!Number.isSafeInteger(data.total)||data.total<0):(!data.record||!Array.isArray(data.images))))throw error('CONTRACT_DRIFT','v2响应不符合已登记转换');
    return {...response,data:index===0?{count:data.total,list:data.items}:{album:data.record,photoList:data.images}};
  };
}
module.exports={select,reader,OLD,NEXT};
