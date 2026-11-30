'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hash,parseJson,id}=require('../../core/values.cjs');
const {read,replace,writeNew,error}=require('../../core/runs/storage.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function ensure(p){fs.mkdirSync(p,{recursive:true});return p;}
function local(p){const full=path.resolve(p);if(full.split(/[\\/]/).some(x=>['.git','.private'].includes(x.toLowerCase())))throw error('INVALID_INPUT','路径不能位于凭证或Git目录');return full;}
function fileHash(p){const h=crypto.createHash('sha256'),fd=fs.openSync(p,'r'),b=Buffer.alloc(1024*1024);try{let n;while((n=fs.readSync(fd,b,0,b.length,null)))h.update(b.subarray(0,n));return h.digest('hex');}finally{fs.closeSync(fd);}}
function newJson(p,v){ensure(path.dirname(local(p)));writeNew(p,v);return path.resolve(p);}
function select(input,deps={}) {
  const selector={shId:id(input.target.shId),...input.identity};
  const session=(deps.load||require('../../../shy-api.cjs').loadSession)(selector);
  if(!session)throw error('CREDENTIAL_UNREADABLE','没有匹配协会会话；请检查DPAPI与Windows用户');
  const identity={shId:id(session.shId),branchId:id(session.branchId??'0'),adminId:id(session.adminId)};
  for(const [k,v]of Object.entries(selector))if(identity[k]!==String(v))throw error('SCOPE_MISMATCH','协会身份不匹配');
  if(session.expired)throw error('AUTH_EXPIRED','目标会话已过期');
  return {session,identity};
}
module.exports={fs,path,hash,parseJson,id,sha,read,replace,writeNew,error,ensure,local,fileHash,newJson,select};
