'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {keys,id,hash,error,parseJson}=require('./common.cjs'),{equal}=require('./changes.cjs'),{sha256}=require('./files.cjs');
const {safeDirectory,read,writeNew}=require('../../core/runs/storage.cjs'),{acquire}=require('../../core/runs/locks.cjs');
const {metrics,aggregate}=require('./run-metrics.cjs');
function init(input,directory){
  keys(input,['target','identity'],'iteration input');keys(input.target,['shId','siteId'],'target');keys(input.identity,['branchId','adminId'],'identity');
  const body={schemaVersion:'site-iterations/v1',chainId:crypto.randomUUID(),createdAt:new Date().toISOString(),target:{shId:id(input.target.shId),siteId:id(input.target.siteId)},identity:{branchId:id(input.identity.branchId),adminId:id(input.identity.adminId)}};
  const dir=safeDirectory(directory,true);writeNew(path.join(dir,'chain.json'),{...body,headerHash:hash(body)});fs.writeFileSync(path.join(dir,'iterations.jsonl'),'',{flag:'wx',mode:0o600});return status(dir);
}
function open(directory){
  const dir=safeDirectory(directory),header=read(path.join(dir,'chain.json')),{headerHash,...body}=header;
  if(header.schemaVersion!=='site-iterations/v1'||hash(body)!==headerHash)throw error('ITERATION_CORRUPT','迭代链头损坏');
  const file=path.join(dir,'iterations.jsonl');if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>8*1024*1024)throw error('ITERATION_CORRUPT','迭代日志链接或预算无效');
  const text=fs.readFileSync(file,'utf8');if(text&&!text.endsWith('\n'))throw error('ITERATION_CORRUPT','迭代日志尾部不完整');
  let seq=0,headHash=headerHash;const entries=[];
  for(const line of text.trimEnd()?text.trimEnd().split('\n'):[]){
    const event=parseJson(line),{eventHash,...data}=event;
    if(++seq>200||event.seq!==seq||event.previous!==headHash||event.headerHash!==headerHash||hash(data)!==eventHash||!['add','refresh','rebase-add'].includes(event.kind)||!Number.isFinite(Date.parse(event.time)))throw error('ITERATION_CORRUPT','迭代事件链损坏');
    const last=entries.at(-1),entry=event.entry;
    if(event.kind==='add'||event.kind==='rebase-add'){
      const bridge=entry.externalChange;
      if(event.kind==='rebase-add'&&(!last||!bridge||bridge.fromWorldHash!==last.afterWorldHash||bridge.toWorldHash!==entry.beforeWorldHash||hash(bridge.before)!==bridge.fromWorldHash||hash(bridge.after)!==bridge.toWorldHash||typeof bridge.reason!=='string'||!bridge.reason.trim()||typeof bridge.source!=='string'||!bridge.source.trim()))throw error('ITERATION_CORRUPT','外部变更证据不匹配');
      if(entries.length>=50||entries.some(e=>e.runId===entry.runId||e.runDir===entry.runDir)||(last&&last.afterWorldHash!==entry.beforeWorldHash&&event.kind!=='rebase-add'))throw error('ITERATION_CORRUPT','迭代重复或配置不连续');entries.push(entry);
    }else{
      if(!last||last.runId!==entry.runId||last.planHash!==entry.planHash||last.effectHash!==entry.effectHash||last.runDir!==entry.runDir)throw error('ITERATION_CORRUPT','刷新改变了已登记业务效果');entries[entries.length-1]=entry;
    }
    headHash=eventHash;
  }
  return {dir,header,seq,headHash,entries,file};
}
function evidence(directory,label){
  const source=require('./restore.cjs').sourceEvidence(directory),run=source.run;
  const effect=require('./effect.cjs').evidence(run),events=effect.events,last=effect.last;
  const entry={runDir:run.dir,runId:run.plan.runId,planHash:run.plan.planHash,journalSha256:effect.journalSha256,lastEventHash:last.eventHash,lastEventAt:last.time,label:label||'',bindingHash:hash(run.plan.binding),beforeWorldHash:hash(source.before),afterWorldHash:hash(source.written),effectHash:hash({before:source.before,after:source.written,steps:run.state.steps}),metrics:metrics(run,events)};
  return {source,entry};
}
function add(directory,runDirectory,label='',externalChange=null){
  if(typeof label!=='string'||label.length>200)throw error('INVALID_INPUT','迭代label最多200字');
  const initial=open(directory),release=acquire(path.join(initial.dir,'chain.lock')),previousLocks=[];let unlock;
  try{
    const chain=open(initial.dir),runDir=safeDirectory(runDirectory);unlock=acquire(path.join(runDir,'run.lock'));const {source,entry}=evidence(runDir,label);
    if(!equal(source.run.plan.target,chain.header.target)||!equal({branchId:source.run.plan.identity.branchId,adminId:source.run.plan.identity.adminId},chain.header.identity))throw error('SCOPE_MISMATCH','迭代目标或身份不一致');
    const existing=chain.entries.find(e=>e.runId===entry.runId),last=chain.entries.at(-1);let kind='add';
    if(existing){
      if(existing!==last||existing.runDir!==entry.runDir||existing.planHash!==entry.planHash||existing.effectHash!==entry.effectHash)throw error('ITERATION_DUPLICATE','不能重复登记或替换中间迭代');
      kind='refresh';
    }else if(last&&last.afterWorldHash!==entry.beforeWorldHash){
      if(!externalChange)throw error('ITERATION_GAP','新任务基线与前一迭代结果不同；需要显式外部变更记录');
      keys(externalChange,['fromWorldHash','toWorldHash','source','reason'],'external change');
      if(externalChange.fromWorldHash!==last.afterWorldHash||externalChange.toWorldHash!==entry.beforeWorldHash||typeof externalChange.reason!=='string'||!externalChange.reason.trim()||externalChange.reason.length>2000||typeof externalChange.source!=='string'||!externalChange.source.trim()||externalChange.source.length>500)throw error('EVIDENCE_INVALID','外部变更必须绑定相邻完整快照及来源说明');
      kind='rebase-add';
    }else if(externalChange)throw error('INVALID_INPUT','没有配置间隙，不能登记虚构外部变更');
    for(const registered of chain.entries){
      if(registered.runId===entry.runId)continue;
      previousLocks.push(acquire(path.join(safeDirectory(registered.runDir),'run.lock')));
      const prior=evidence(registered.runDir,registered.label);
      if(!equal({...prior.entry,...(registered.externalChange?{externalChange:registered.externalChange}:{})},registered))throw error('ITERATION_SOURCE_CHANGED','已登记源任务日志或业务结果发生变化');
      if(kind==='rebase-add'&&registered===last)entry.externalChange={...externalChange,before:prior.source.written,after:source.before,changes:require('./changes.cjs').diff(prior.source.written,source.before),assertion:'explicit external change; not a tool write'};
    }
    if(existing?.externalChange)entry.externalChange=existing.externalChange;
    if(existing?.journalSha256===entry.journalSha256)return summary(chain);
    if(chain.seq>=200||(kind!=='refresh'&&chain.entries.length>=50))throw error('INVALID_INPUT','迭代链最多50个任务、200个事件');
    const event={seq:chain.seq+1,previous:chain.headHash,headerHash:chain.header.headerHash,time:new Date().toISOString(),kind,entry},record={...event,eventHash:hash(event)};
    const bytes=Buffer.from(JSON.stringify(record)+'\n');if(fs.statSync(chain.file).size+bytes.length>8*1024*1024)throw error('INVALID_INPUT','迭代日志及外部变化证据超过8MiB预算；未追加事件');
    const fd=fs.openSync(chain.file,'a');try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    return summary(open(chain.dir));
  }finally{for(const releasePrevious of previousLocks.reverse())releasePrevious();if(unlock)unlock();release();}
}
function summary(c){return {status:'registered',chainDir:c.dir,chainId:c.header.chainId,target:c.header.target,identity:c.header.identity,headHash:c.headHash,entries:c.entries,metrics:aggregate(c.entries),finalRunId:c.entries.at(-1)?.runId||null};}
function withVerified(directory,headHash,callback){
  const initial=open(directory),release=acquire(path.join(initial.dir,'chain.lock')),unlocks=[];
  try{
    const c=open(initial.dir);if(headHash!==undefined&&headHash!==c.headHash)throw error('ITERATION_HEAD_CHANGED','迭代链已有后续登记；必须重新选择最终版本');
    const sources=new Map();
    for(const entry of c.entries){
      unlocks.push(acquire(path.join(safeDirectory(entry.runDir),'run.lock')));const live=evidence(entry.runDir,entry.label);
      if(!equal({...live.entry,...(entry.externalChange?{externalChange:entry.externalChange}:{})},entry))throw error('ITERATION_SOURCE_CHANGED','已登记源任务日志或业务结果发生变化');
      if(!equal(live.source.run.plan.target,c.header.target)||!equal({branchId:live.source.run.plan.identity.branchId,adminId:live.source.run.plan.identity.adminId},c.header.identity))throw error('SCOPE_MISMATCH','链内身份不一致');sources.set(entry.runId,live.source);
    }
    return callback(summary(c),sources);
  }finally{for(const unlock of unlocks.reverse())unlock();release();}
}
function status(directory){return withVerified(directory,undefined,s=>s);}
module.exports={init,add,status,withVerified};
