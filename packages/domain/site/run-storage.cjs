'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash}=require('../../core/values.cjs');
const {safeDirectory,read,writeNew,error}=require('../../core/runs/storage.cjs');
const STATES=['planned','dispatching','accepted','unknown','verified','rejected','conflict'];
function fail(){throw error('RUN_CORRUPT','官网v2计划或事件链损坏，停止执行');}
function validatePlan(plan){
  const {planHash,...body}=plan;
  if(plan.schemaVersion!==2||plan.runtimeFormat!=='site-run/v2'||plan.capabilityId!=='site.build'||hash(body)!==planHash||
    typeof plan.runId!=='string'||!plan.binding||!plan.snapshot||!plan.compiled||!Array.isArray(plan.steps)||
    new Set(plan.steps.map(s=>s.stepId)).size!==plan.steps.length||plan.steps.some(s=>typeof s.stepId!=='string'))fail();
}
function validateState(plan,state){
  if(!state||!Array.isArray(state.steps)||state.steps.length!==plan.steps.length||
    !['preview','running','paused','unknown','completed','rejected','conflict'].includes(state.status)||
    state.steps.some((s,i)=>s.stepId!==plan.steps[i].stepId||!STATES.includes(s.status)))fail();
  if(state.status==='completed'&&state.steps.some(s=>s.status!=='verified'))fail();
}
function openRun(directory){
  const dir=safeDirectory(directory),plan=read(path.join(dir,'plan.json'));validatePlan(plan);
  const journal=path.join(dir,'events.jsonl');if(fs.lstatSync(journal).isSymbolicLink())fail();
  const raw=fs.readFileSync(journal,'utf8');if(!raw.endsWith('\n'))fail();
  let seq=0,previous=null,state;
  for(const line of raw.trimEnd().split('\n')){
    const event=JSON.parse(line),{eventHash,...body}=event;
    if(event.seq!==++seq||event.previous!==previous||event.planHash!==plan.planHash||hash(body)!==eventHash)fail();
    validateState(plan,event.state);state=event.state;previous=eventHash;
  }
  if(!state)fail();
  return {dir,plan,get state(){return structuredClone(state);},save(next,kind){
    validateState(plan,next);
    const body={seq:seq+1,previous,planHash:plan.planHash,kind,time:new Date().toISOString(),state:next};
    const event={...body,eventHash:hash(body)},fd=fs.openSync(journal,'a');
    try{fs.writeFileSync(fd,JSON.stringify(event)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    seq++;previous=event.eventHash;state=structuredClone(next);
  }};
}
function createRun(directory,body){
  const dir=safeDirectory(directory,true),plan={...body,planHash:hash(body)};validatePlan(plan);
  writeNew(path.join(dir,'plan.json'),plan);
  const state={status:'preview',steps:plan.steps.map(s=>({stepId:s.stepId,status:'planned'}))};
  const event={seq:1,previous:null,planHash:plan.planHash,kind:'preview',time:new Date().toISOString(),state};
  const fd=fs.openSync(path.join(dir,'events.jsonl'),'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify({...event,eventHash:hash(event)})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return openRun(dir);
}
module.exports={openRun,createRun,validatePlan,validateState};
