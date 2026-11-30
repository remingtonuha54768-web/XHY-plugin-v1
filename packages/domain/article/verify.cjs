'use strict';
const {id,hash,error}=require('./common.cjs'),api=require('./api.cjs'),upload=require('./upload.cjs');
function checkDetail(plan,row,expected,data){
 if(!data||typeof data!=='object')throw error('READBACK_MISMATCH','详情为空');
 const same=(k,v)=>String(data[k]??'')===String(v??'');
 if(!same('shId',plan.identity.shId)||!same('branchId',plan.identity.branchId)||!same('title',expected.title)||!same('publishStatus',expected.publishStatus)||!same('publishTime',expected.publishTime)||!same('thumbImg',expected.thumbImg))throw error('READBACK_MISMATCH','文章身份、标题、状态、日期或封面不匹配');
 const actual=Array.isArray(data.categoryIds)?data.categoryIds.map(String):String(data.categoryIds||'').split(',').filter(Boolean);
 if(hash(actual.sort())!==hash([...expected.categoryIds].sort()))throw error('READBACK_MISMATCH','文章栏目不匹配');
 if(row.article.kind==='body'&&data.contentUrl!==expected.contentUrl)throw error('READBACK_MISMATCH','正文URL不匹配');
 if(row.article.kind==='external'&&(Number(data.resourceType)!==0||data.remoteUrl!==row.article.remoteUrl))throw error('READBACK_MISMATCH','外链字段不匹配');
 return {recordVerified:true,openOuterLink:data.openOuterLink??null,presentationVerified:'not-run'};
}
async function verifyRecord(plan,row,created,session,deps){
 const data=await api.call(session,'detail',{id:id(created.articleId)},deps);const result=checkDetail(plan,row,created.payload,data);
 let matches=[];
 for(const delay of [0,500,1500]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  const candidates=await api.list(session,{keyword:row.article.title},deps);
  matches=candidates.filter(v=>id(v.id)===id(created.articleId)&&id(v.shId)===plan.identity.shId&&id(v.branchId??'0')===plan.identity.branchId);
  if(matches.length===1)break;
 }
 if(matches.length!==1)throw error('READBACK_MISMATCH','列表中未找到目标文章或归属不同；只读重查后仍未确认');
 if(created.body)await upload.verify(session,created.body,created.body.asset,deps);
 const required=[row.cover,...row.attachments.map(a=>a.assetId),...row.refs.flatMap(r=>r.values.map(v=>v.assetId))].filter(Boolean);
 for(const assetId of new Set(required))if(!(created.assets||[]).some(r=>r.asset?.sha256===assetId))throw error('READBACK_MISMATCH','缺少计划资源的核验收据');
 for(const receipt of created.assets||[])await upload.verify(session,receipt,receipt.asset,deps);
 return {...result,contentVerified:true,resourcesVerified:row.issues.length===0,resourceIssues:row.issues.length,resourceCoverage:{preparedOccurrences:required.length,verifiedOccurrences:required.length,complete:row.issues.length===0}};
}
module.exports={checkDetail,verifyRecord};
