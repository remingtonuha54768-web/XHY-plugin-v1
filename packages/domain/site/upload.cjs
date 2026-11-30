'use strict';
const crypto=require('node:crypto');
const {error}=require('./common.cjs');
const {metadata}=require('./assets.cjs');
const cos=require('../article/upload.cjs');
const MIME={png:'image/png',jpeg:'image/jpeg',gif:'image/gif',svg:'image/svg+xml'};
function describe(file,kind='image'){
  if(kind==='html'){
    if(!file.bytes||file.bytes>2*1024*1024)throw error('INVALID_ASSET','HTML文件须为1字节至2MiB');
    let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(file.buffer);}catch{throw error('INVALID_ASSET','HTML文件必须为UTF-8');}
    if(text.includes('{{asset:'))throw error('INVALID_ASSET','转存HTML不能含未解析资源占位符，请先明确实际资源URL');
    return {mime:'text/html; charset=utf-8',name:'xhy-site-'+file.sha256+'.txt',format:'html'};
  }
  const meta=metadata(file.buffer);
  if([meta.width,meta.height].some(n=>n!==null&&(!Number.isFinite(n)||n<=0)))throw error('INVALID_ASSET','图像尺寸无效');
  return {mime:MIME[meta.format],name:'xhy-site-'+file.sha256+'.'+meta.format,format:meta.format};
}
async function authorize(session,asset,deps={}){
  try{return await require('../article/api.cjs').call(session,'authorize',{typeName:asset.format==='html'?'fullInput':'ueditor',fileName:asset.name},deps);}
  catch(e){if(e.definiteRejection||['AUTH_EXPIRED','PERMISSION_DENIED','VERSION_REQUIRED'].includes(e.code))e.definitiveRejection=true;throw e;}
}
function receipt(data,session,asset){
  const r=cos.authorization(data,session);
  // Strict portable object keys keep URL substitution safe in HTML, CSS and JSON strings.
  if(!/^shy\/[0-9]+\/[A-Za-z0-9_./-]+$/.test(r.key))throw error('CONTRACT_DRIFT','对象key编码尚未支持');
  if(asset.format==='html'&&!require('./public.cjs').htmlUrl(r.url,session.shId))throw error('CONTRACT_DRIFT','HTML对象未返回预期fullInput目录和txt地址');
  return {...r,sha256:asset.sha256,bytes:asset.bytes,mime:asset.mime};
}
function validateReceipt(session,r,asset){
  if(!r||r.sha256!==asset.sha256||r.bytes!==asset.bytes||r.mime!==asset.mime||
    r.configVersion!==cos.CONFIG.version||
    !r.key?.startsWith('shy/'+session.shId+'/')||r.key.split('/').some(p=>['.','..',''].includes(p))||
    !/^shy\/[0-9]+\/[A-Za-z0-9_./-]+$/.test(r.key)||r.url!==cos.CONFIG.cdn+r.key.split('/').map(encodeURIComponent).join('/'))throw error('RUN_CORRUPT','上传收据不属于当前资源或协会');
  return r;
}
async function verify(session,r,asset,deps={}){
  validateReceipt(session,r,asset);
  const response=await(deps.objectFetcher||fetch)(r.url,{redirect:'error',headers:{Referer:'https://www.shanghuiyi.com/console/'},signal:AbortSignal.timeout(60000)});
  if(!response.ok||!response.body)throw error('UPLOAD_UNKNOWN','对象暂不可回查；未重传');
  const hash=crypto.createHash('sha256');let bytes=0;
  for await(const part of response.body){bytes+=part.length;if(bytes>asset.bytes)throw error('READBACK_MISMATCH','对象字节数不同');hash.update(part);}
  if(bytes!==asset.bytes||hash.digest('hex')!==asset.sha256)throw error('READBACK_MISMATCH','对象SHA-256不同');
  return true;
}
function resolve(value,state){
  if(typeof value==='string')return value.replace(/\{\{asset:([a-z][a-z0-9-]*)\}\}/g,(_token,key)=>{
    const step=state.steps.find(s=>s.stepId==='asset:'+key);
    if(step?.status!=='verified'||!step.receipt?.url)throw error('DEPENDENCY_MISSING','资源尚未完成字节核验');
    return step.receipt.url;
  });
  if(Array.isArray(value))return value.map(v=>resolve(v,state));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,resolve(v,state)]));
  return value;
}
module.exports={describe,authorize,receipt,validateReceipt,verify,resolve,put:cos.put};
