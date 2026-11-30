'use strict';
const {id,error,hash}=require('./common.cjs');
const Ajv=require('ajv/dist/2020').default;
function normalize(value){
 const schema=require('../../../contracts/schemas/article-migrate.input.json');
 const check=new Ajv({allErrors:true,strict:false}).compile(schema);
 if(!check(value))throw error('INVALID_INPUT','文章输入不符合schema：'+JSON.stringify(check.errors));
 const v=structuredClone(value);v.target.shId=id(v.target.shId);v.identity||={};
 for(const k of Object.keys(v.identity))v.identity[k]=id(v.identity[k]);
 v.publication||='draft';v.resourcePolicy={onMissing:'block',existingCos:'verify-and-reuse',...v.resourcePolicy};
 const seen=new Set();
 for(const a of v.articles){
  a.categoryIds=[...new Set(a.categoryIds.map(x=>id(x)))];a.attachments||=[];
  if(!a.title.trim())throw error('INVALID_INPUT','文章标题不能为空');
  const date=new Date(a.publishTime.replace(' ','T')+'+08:00');
  if(!Number.isFinite(date.getTime())||new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(date)!==a.publishTime.slice(0,10))throw error('INVALID_INPUT','发布时间无效');
  if(a.source.url){const u=new URL(a.source.url);if(!['http:','https:'].includes(u.protocol))throw error('INVALID_INPUT','来源URL须为http(s)');}
  if(a.kind==='external'){const u=new URL(a.remoteUrl);if(!['http:','https:'].includes(u.protocol))throw error('INVALID_INPUT','外链须为http(s)');}
  const key=sourceKey(a);if(seen.has(key))throw error('INVALID_INPUT','输入存在重复来源');seen.add(key);
 }
 return v;
}
function sourceKey(a){return hash({namespace:a.source.namespace,identity:a.source.id||a.source.url});}
module.exports={normalize,sourceKey};
