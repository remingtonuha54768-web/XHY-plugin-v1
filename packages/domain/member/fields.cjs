'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {id, hash} = require('../../core/values.cjs');
const {diagnostic} = require('../../core/diagnostics.cjs');
const {buildRequest} = require('../../core/transport/admin-request.cjs');
const {send} = require('../album/transport.cjs');
const {createRun, openRun, error} = require('../../core/runs/storage.cjs');
const {acquire, resource} = require('../../core/runs/locks.cjs');
const CAP = 'member.fields.update', ROOT = path.resolve(__dirname, '../../..');
const FILES = ['packages/domain/member/fields.cjs','packages/core/runs/storage.cjs','packages/core/runs/locks.cjs',
  'packages/core/values.cjs','packages/core/diagnostics.cjs','packages/core/transport/admin-request.cjs',
  'packages/domain/album/transport.cjs','packages/core/transport/read.cjs','sign.cjs','package-lock.json'];
const assert = (v, message, code = 'INVALID_INPUT') => { if (!v) throw error(code, message); };
const equal = (a,b) => hash(a) === hash(b);
const binding = () => ({nodeMajor: process.versions.node.split('.')[0], files: Object.fromEntries(FILES.map(f => [f,hash(fs.readFileSync(path.join(ROOT,f),'utf8'))]))});
function client(target, identity = {}, deps = {}) {
  assert(target && Object.keys(target).every(k => ['shId','branchId'].includes(k)), 'target 只接受 shId/branchId');
  assert(identity && Object.keys(identity).every(k => k === 'adminId'), 'identity 只接受 adminId');
  const selector = {shId:id(target.shId),branchId:id(target.branchId ?? '0'),...(identity.adminId !== undefined ? {adminId:id(identity.adminId)} : {})};
  const s = (deps.load || require('../../../shy-api.cjs').loadSession)(selector);
  assert(s && Object.entries(selector).every(([k,v]) => id(s[k]) === v), '会话与目标不符', 'SCOPE_MISMATCH');
  assert(!s.expired, '会话已过期', 'AUTH_EXPIRED');
  const selected = {shId:selector.shId,branchId:selector.branchId,adminId:id(s.adminId)};
  const request = async (method, endpoint, params) => {
    assert((method === 'get' && ['/user/memberDetail','/job/listV2','/chamberConfig/formConfig'].includes(endpoint)) ||
      (method === 'json' && endpoint === '/user/updateBizFieldAnswer'), '未登记的会员字段请求');
    const options = {...deps, expire: deps.expire || (session => {
      const {createSessionStore} = require('../../../session-store.cjs');
      createSessionStore({directory:require('../../../chamber-session-path.cjs').chamberSessionDirectory(),
        protect:require('../../../credential-protect.cjs').protect,flat:true}).expire(session);
    })};
    return send(buildRequest(s,method,endpoint,params),s,options);
  };
  return {identity:selected, request};
}
function items(field) {
  assert(Array.isArray(field.answerItems), '字段缺少答案数组', 'RESPONSE_INVALID');
  return field.answerItems.map(a => ({answer:String(a.answer ?? ''),bizValue:String(a.bizValue ?? ''),otherOption:String(a.otherOption ?? '')}));
}
async function inspectWith(c, memberId) {
  memberId=id(memberId);
  const d=(await c.request('get','/user/memberDetail',{memberId})).data;
  assert(id(d?.memberId)===memberId && id(d.shId)===c.identity.shId && id(d.branchId)===c.identity.branchId, '会员详情归属不符', 'SCOPE_MISMATCH');
  const config=(await c.request('get','/chamberConfig/formConfig',{})).data;
  assert(id(config?.id)===c.identity.shId,'表单配置协会不符','SCOPE_MISMATCH');
  const formId=id(Number(d.memberType)===2 ? config.companyMemberForm : Number(d.memberType)===1 ? config.personalMemberForm : undefined);
  const jobs=(await c.request('get','/job/listV2',{branchId:c.identity.branchId})).data?.list;
  assert(Array.isArray(jobs)&&Array.isArray(d.formPages),'字段或等级结构无效','RESPONSE_INVALID');
  const fields=[];
  for(const p of d.formPages){
    assert(id(p.shId)===c.identity.shId && id(p.formId)===formId,'页面归属不符','SCOPE_MISMATCH');
    assert(Array.isArray(p.pageFieldAnswers),'页面缺少字段答案','RESPONSE_INVALID');
    for(const group of p.pageFieldAnswers) {
      assert(Array.isArray(group.fields),'页面记录缺少字段数组','RESPONSE_INVALID');
      for(const f of group.fields) {
      assert(id(f.shId)===c.identity.shId && id(f.formId)===formId && id(f.pageId)===id(p.id),'字段归属不符','SCOPE_MISMATCH');
      const recordId=group.recordId == null ? null : id(group.recordId), answerId=f.answerId == null ? null : id(f.answerId);
      assert(recordId !== null || !f.answerItems?.length,'未实例化页面含有答案','RESPONSE_INVALID');
      fields.push({id:id(f.id),pageId:id(p.id),formId,recordId,answerId,
        refId:String(f.refId ?? ''),name:f.fieldName,property:f.fieldProperty || '',type:f.paramType,
        option:f.option || [],answers:items(f),subFormAnswers:f.subFormAnswers || [],
        supported:recordId !== null && answerId !== null && ['companyName','jobId'].includes(f.fieldProperty)});
      }
    }
  }
  assert(new Set(fields.map(f=>f.id+':'+f.recordId)).size===fields.length,'字段实例重复','RESPONSE_INVALID');
  return {memberId,memberType:Number(d.memberType),formId,fields,jobs:jobs.map(j=>({id:id(j.id ?? j.jobId),name:j.jobName}))};
}
async function inspect(input,deps){ const c=client(input.target,input.identity,deps);return {identity:c.identity,...await inspectWith(c,input.memberId)}; }
function choose(info, selector) {
  assert(selector && typeof selector === 'object' && !Array.isArray(selector) && Object.keys(selector).length &&
    Object.keys(selector).every(k=>['id','name','property','pageId','recordId'].includes(k)),'字段选择器无效');
  const matches=info.fields.filter(f=>Object.entries(selector).every(([k,v])=>String(f[k])===String(v)));
  assert(matches.length===1,'字段不存在或不唯一，请使用页面/记录/实例 ID 消歧');
  const f=matches[0]; assert(f.supported,'当前试点仅编码 companyName/jobId；其他字段需补契约和适配'); return f;
}
function encode(f,value,info) {
  if(f.property==='companyName') {assert(f.type==='input' && typeof value==='string','单位名称字段类型或值不符');return [{answer:value,bizValue:'',otherOption:''}];}
  assert(['selectMore','select','radio','selectMoreTile'].includes(f.type),'会员等级字段类型不支持');
  const values=Array.isArray(value)?value:[value]; assert(values.length>0,'等级不能为空');
  const result=values.map(v=>{
    const matches=info.jobs.filter(j=> typeof v==='string' ? j.name===v : v && typeof v==='object' && Object.keys(v).length===1 && Object.hasOwn(v,'id') && j.id===id(v.id));
    assert(matches.length===1,'等级不存在或不唯一，请提供实时等级 ID');return {answer:matches[0].name,bizValue:matches[0].id,otherOption:''};
  });
  assert(new Set(result.map(a=>a.bizValue)).size===result.length,'等级重复');return result;
}
function mapping(f) { const {answers,subFormAnswers,...rest}=f;return rest; }
function snapshot(info) {return info.fields.map(f=>({key:f.id+':'+f.recordId,answers:f.answers,subFormAnswers:f.subFormAnswers}));}
function summary(run) {
  return {runDir:run.dir,capabilityId:CAP,status:run.state.status,total:run.state.steps.length,
    verified:run.state.steps.filter(s=>s.status==='verified').length,
    writeCount:run.state.steps.filter(s=>s.sent).length,steps:run.state.steps.map(s=>({stepId:s.stepId,status:s.status,unchanged:!!s.unchanged}))};
}
async function preview(input,directory,deps={}) {
  assert(input && Object.keys(input).every(k=>['target','identity','records'].includes(k)),'输入只接受 target/identity/records');
  assert(Array.isArray(input.records)&&input.records.length,'records 不能为空');
  const c=client(input.target,input.identity,deps),records=[],steps=[],keys=new Set();
  for(const row of input.records){
    assert(Object.keys(row).every(k=>['memberId','changes'].includes(k)) && Array.isArray(row.changes)&&row.changes.length,'会员更新输入无效');
    const info=await inspectWith(c,row.memberId);
    assert(!records.some(r=>r.memberId===info.memberId),'会员重复');
    records.push({memberId:info.memberId,before:snapshot(info)});
    for(const change of row.changes){
      assert(Object.keys(change).every(k=>['field','value'].includes(k)) && Object.hasOwn(change,'value'),'变更输入无效');
      const f=choose(info,change.field),key=f.id+':'+f.recordId;
      assert(!keys.has(key),'不同会员指向同一字段答案；请合并目标');keys.add(key);
      steps.push({stepId:'field-'+steps.length,memberId:info.memberId,field:mapping(f),before:f.answers,after:encode(f,change.value,info)});
    }
  }
  const run=createRun(directory,{schemaVersion:1,capabilityId:CAP,runId:crypto.randomUUID(),identity:c.identity,records,steps,binding:binding()},
    {status:'preview',steps:steps.map(s=>({stepId:s.stepId,status:'planned'}))});
  return summary(run);
}
async function operate(directory,mode,deps={}) {
  assert(['apply','resume','verify','reconcile'].includes(mode),'未知会员字段任务操作');
  const initial=openRun(directory,CAP),unlock=acquire(path.join(initial.dir,'run.lock'));let release,run;
  try{
    run=openRun(initial.dir,CAP); // Re-read after acquiring the lock; another process may have just committed.
    const p=run.plan;
    assert(equal(p.binding,binding()),'实现版本变化，请使用原版本处理','VERSION_MISMATCH');
    const c=client({shId:p.identity.shId,branchId:p.identity.branchId},{adminId:p.identity.adminId},deps);
    const gate=resource(p.identity.shId,deps.resourceRoot,'member-fields');release=gate.acquire();
    const marker=gate.pending();
    assert(!marker || marker.runId===p.runId && marker.planHash===p.planHash && marker.runDir===run.dir,'存在其他待核验会员字段任务','RESOURCE_UNRESOLVED');
    let state=structuredClone(run.state);
    if(marker){const step=state.steps.find(s=>s.stepId===marker.stepId);assert(step,'待核验记录引用未知步骤','RUN_CORRUPT');if(step.status==='planned')gate.clear(marker);}
    for(const s of state.steps)if(s.status==='dispatching')s.status='unknown';
    run.save(state,'start');
    for(const spec of p.steps){
      const step=state.steps.find(s=>s.stepId===spec.stepId), info=await inspectWith(c,spec.memberId);
      const f=choose(info,{id:spec.field.id,recordId:spec.field.recordId});
      for(const planned of p.steps.filter(s=>s.memberId===spec.memberId)) {
        const current=choose(info,{id:planned.field.id,recordId:planned.field.recordId});
        assert(equal(mapping(current),planned.field),'字段 ID/类型/来源/答案容器或选项变化','PRECONDITION_CHANGED');
        if(current.property==='jobId')for(const a of planned.after)assert(info.jobs.some(j=>j.id===a.bizValue&&j.name===a.answer),'等级配置变化','PRECONDITION_CHANGED');
      }
      // Only this task's already observed target changes may differ from the original snapshot.
      const expected=structuredClone(p.records.find(r=>r.memberId===spec.memberId).before);
      for(const prior of p.steps.filter(s=>s.memberId===spec.memberId)){
        const st=state.steps.find(s=>s.stepId===prior.stepId);
        const current=info.fields.find(f=>f.id===prior.field.id&&f.recordId===prior.field.recordId);
        if(['verified','accepted'].includes(st.status) || st.status==='unknown' && current && equal(current.answers,prior.after)) {
          const target=expected.find(f=>f.key===prior.field.id+':'+prior.field.recordId);
          target.answers=prior.after;
        }
      }
      if(['unknown','accepted','verified'].includes(step.status)) {
        assert(equal(f.answers,spec.after),'该步骤结果未证实；禁止重放','READBACK_MISMATCH');
        assert(equal(snapshot(info),expected),'未知或已执行步骤尚不能完整回查；禁止重放','READBACK_MISMATCH');
        step.status='verified';run.save(state,'verified');
        const pending=gate.pending();if(pending?.stepId===step.stepId)gate.clear(pending);
        continue;
      }
      assert(equal(snapshot(info),expected),'预览后资料已变化','PRECONDITION_CHANGED');
      if(equal(f.answers,spec.after)){step.status='verified';step.unchanged=true;run.save(state,'unchanged');continue;}
      if(['verify','reconcile'].includes(mode))continue;
      const pending=gate.pending();
      if(pending?.stepId===step.stepId && step.status==='planned')gate.clear(pending); // Receipt proves no dispatch.
      assert(!gate.pending(),'存在待核验步骤','RESOURCE_UNRESOLVED');
      const params={fieldId:f.id,recordId:f.recordId,answerId:f.answerId,answers:spec.after};
      gate.mark({runId:p.runId,runDir:run.dir,planHash:p.planHash,stepId:step.stepId});
      step.status='dispatching';step.sent=true;state.status='running';run.save(state,'dispatching');
      try{
        await c.request('json','/user/updateBizFieldAnswer',params);
        step.status='accepted';run.save(state,'accepted');
      }catch(e){step.status=e.requestSent===false?'planned':'unknown';state.status=step.status==='unknown'?'unknown':'needs-attention';
        state.diagnostic=diagnostic(e);run.save(state,'send-failed');throw e;}
      const after=await inspectWith(c,spec.memberId);
      expected.find(v=>v.key===f.id+':'+f.recordId).answers=spec.after;
      assert(equal(snapshot(after),expected),'写后字段或非目标答案不符','READBACK_MISMATCH');
      assert(equal(mapping(choose(after,{id:f.id,recordId:f.recordId})),spec.field),'写后字段映射变化','READBACK_MISMATCH');
      step.status='verified';run.save(state,'verified');gate.clear(gate.pending());
      await deps.afterStep?.(spec);
    }
    state.status=state.steps.every(s=>s.status==='verified')?'completed':'paused';delete state.diagnostic;run.save(state,'finished');return summary(run);
  }catch(e){
    if(!run)throw e;
    const state=structuredClone(run.state);
    state.status=state.steps.some(s=>['dispatching','unknown'].includes(s.status))?'unknown':'needs-attention';
    state.diagnostic=diagnostic(e);run.save(state,'stopped');e.run=summary(run);throw e;
  }finally{if(release)release();unlock();}
}
module.exports={inspect,preview,operate,status:dir=>summary(openRun(dir,CAP)),binding};
