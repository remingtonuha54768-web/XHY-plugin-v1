'use strict';
const {fs,fileHash,error}=require('./common.cjs');
const CONFIG=Object.freeze({version:1,Bucket:'shy-prod-1-1256800999',Region:'ap-shanghai',cdn:'https://console.shanghuiyidisk.com/'});
function authorization(data,session){
 const c=data?.credentials;
 if(!data?.key?.startsWith('shy/'+session.shId+'/')||data.key.split('/').some(p=>['..','.',''].includes(p))||!c?.tmpSecretId||!c?.tmpSecretKey||!c?.sessionToken)throw error('CONTRACT_DRIFT','COS授权不完整或不属于目标协会');
 return {key:data.key,url:CONFIG.cdn+data.key.split('/').map(encodeURIComponent).join('/'),configVersion:CONFIG.version};
}
async function put(session,data,asset,deps={}){
 if(deps.put)return deps.put(session,data,asset);
 const COS=deps.COSClass||require('cos-nodejs-sdk-v5'),c=data.credentials,cos=new COS({SecretId:c.tmpSecretId,SecretKey:c.tmpSecretKey,SecurityToken:c.sessionToken,ChunkRetryTimes:0,Timeout:60000,AutoSwitchHost:false});
 await new Promise((resolve,reject)=>cos.putObject({Bucket:CONFIG.Bucket,Region:CONFIG.Region,Key:data.key,Body:fs.createReadStream(asset.file),ContentLength:asset.bytes,ContentType:asset.mime},(e,r)=>e||r?.statusCode!==200?reject(error('UPLOAD_UNKNOWN','上传结果未知，先回查key')):resolve()));
}
async function verify(session,receipt,asset,deps={}){
 if(deps.verifyObject)return deps.verifyObject(session,receipt,asset);
 const {download}=require('./download.cjs'),path=require('node:path'),os=require('node:os');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-asset-'));
 try{
  // Bodies are HTML/txt and use exact byte verification, rather than the media classifier.
  const res=await (deps.objectFetcher||deps.fetcher||fetch)(receipt.url,{redirect:'error',headers:{Referer:'https://www.shanghuiyi.com/console/'},signal:AbortSignal.timeout(60000)});
  if(!res.ok)throw error('UPLOAD_UNKNOWN','无法回查COS对象；未重新上传');
  const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
  let count=0;const out=path.join(dir,'object');
  await pipeline(Readable.fromWeb(res.body),new Transform({transform(b,_e,cb){count+=b.length;cb(count>asset.bytes?error('READBACK_MISMATCH','COS对象大小不同'):null,b);}}),fs.createWriteStream(out,{flags:'wx'}));
  if(count!==asset.bytes||fileHash(out)!==asset.sha256)throw error('READBACK_MISMATCH','COS对象哈希不同');
  return true;
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={authorization,put,verify,CONFIG};
