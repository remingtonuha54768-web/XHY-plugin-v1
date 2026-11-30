'use strict';
const {keys,error,hash}=require('./common.cjs'),{cell,equal}=require('./changes.cjs'),{readBoundFile}=require('./files.cjs');
const VALUES={role:['official-logo','design-mark','photo','generated-decoration','other','absent'],format:['svg','raster','html','other','absent'],motion:['static','carousel','css-animation','smil','other','absent']};
function review(input,chain,sources,baseDir){
  keys(input,['schemaVersion','chainHead','reviewedAt','claims','resolutions'],'semantic review');
  const sparse=input.schemaVersion==='site-semantic-review/v2';
  if(!['site-semantic-review/v1','site-semantic-review/v2'].includes(input.schemaVersion)||input.chainHead!==chain.headHash||!Number.isFinite(Date.parse(input.reviewedAt))||Date.parse(input.reviewedAt)<Date.parse(chain.entries.at(-1)?.lastEventAt))throw error('SEMANTIC_REVIEW_STALE','语义复核必须绑定当前链头和最终运行');
  if(!Array.isArray(input.claims)||!input.claims.length||input.claims.length>100||!Array.isArray(input.resolutions)||input.resolutions.length>100)throw error('INVALID_INPUT','语义复核需要1至100个声明，至多100个冲突解释');
  const claims=[],groups=new Map(),seen=new Set(),subjects=new Map(),conflicts=[],contentChanges=[],reasons=[];
  const evidence=ref=>{keys(ref,['path','sha256'],'semantic evidence');const f=readBoundFile(baseDir,ref);return {path:f.path,sha256:f.sha256,bytes:f.bytes};};
  for(const c of input.claims){
    keys(c,['id','key','runId','subject','fieldHash','attribute','value','evidence','note',...(sparse?['carryForward']:[])],'semantic claim');
    if(c.carryForward!==undefined&&typeof c.carryForward!=='boolean')throw error('INVALID_INPUT','carryForward需要布尔值');
    if(typeof c.id!=='string'||!/^[-a-zA-Z0-9_]{1,64}$/.test(c.id)||seen.has(c.id)||typeof c.key!=='string'||!/^[-a-zA-Z0-9_]{1,64}$/.test(c.key)||!Object.hasOwn(VALUES,c.attribute)||!VALUES[c.attribute].includes(c.value)||typeof c.note!=='string'||!c.note.trim()||c.note.length>2000)throw error('INVALID_INPUT','语义声明ID、属性或说明无效');seen.add(c.id);
    const source=sources.get(c.runId);if(!source)throw error('SEMANTIC_SCOPE_MISMATCH','声明引用了未登记任务');
    keys(c.subject,['moduleId','section','field'],'semantic subject');const s=c.subject;
    if(typeof s.field!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(s.field)||((s.moduleId===undefined)===(s.section===undefined))||(s.moduleId!==undefined&&(typeof s.moduleId!=='string'||!/^(0|[1-9][0-9]*)$/.test(s.moduleId)))||(s.section!==undefined&&!['global','head','foot'].includes(s.section)))throw error('INVALID_INPUT','声明须精确指向模块settings或公共配置字段');
    const object=s.moduleId!==undefined?source.written.modules.find(m=>m.id===s.moduleId)?.settings:source.written.publicSettings[s.section],value=object?cell(object,s.field):{present:false};
    if(hash(value)!==c.fieldHash||(c.value==='absent')===value.present)throw error('SEMANTIC_FIELD_MISMATCH','声明字段摘要或存在状态与该迭代已核验配置不符');
    const subjectKey=c.key+'@'+c.runId;if(subjects.has(subjectKey)&&!equal(subjects.get(subjectKey),s))throw error('SEMANTIC_SCOPE_MISMATCH','同一资源键在同一迭代指向不同字段');subjects.set(subjectKey,s);
    const claim={...c,evidence:evidence(c.evidence),iteration:chain.entries.findIndex(e=>e.runId===c.runId),assertion:'reviewer-declared; field binding and evidence bytes checked, semantic truth not inferred'};claims.push(claim);
    const key=c.key+':'+c.attribute;if(!groups.has(key))groups.set(key,[]);const list=groups.get(key);if(list.some(v=>v.runId===c.runId))throw error('INVALID_INPUT','同迭代同属性只能有一个声明');list.push(claim);
  }
  for(const [key,list]of groups){
    list.sort((a,b)=>a.iteration-b.iteration);
    if(sparse){
      let previous;
      for(let i=0;i<chain.entries.length;i++){
        const explicit=list.find(c=>c.iteration===i);if(explicit){previous=explicit;continue;}
        if(!previous)continue; // A declaration starts when its subject is introduced.
        const e=chain.entries[i],s=previous.subject,source=sources.get(e.runId),object=s.moduleId!==undefined?source.written.modules.find(m=>m.id===s.moduleId)?.settings:source.written.publicSettings[s.section],value=object?cell(object,s.field):{present:false};
        if(!previous.carryForward||(previous.value==='absent')===value.present)continue;
        const inherited={...previous,id:previous.id+'-inherited-'+i,runId:e.runId,iteration:i,fieldHash:hash(value),inheritedFrom:previous.id,assertion:'explicit reviewer carry-forward; semantic truth not inferred'};list.push(inherited);claims.push(inherited);
      }
      list.sort((a,b)=>a.iteration-b.iteration);
    }
    if(list.at(-1).runId!==chain.finalRunId)reasons.push({code:'SEMANTIC_FINAL_CLAIM_MISSING',key});
    if(chain.entries.some((e,i)=>(!sparse||i>=list[0].iteration)&&!list.some(c=>c.runId===e.runId)))reasons.push({code:'SEMANTIC_ITERATION_CLAIM_MISSING',key});
    for(let i=1;i<list.length;i++){const a=list[i-1],b=list[i];if(a.fieldHash!==b.fieldHash)contentChanges.push({key,from:a.id,to:b.id,beforeFieldHash:a.fieldHash,afterFieldHash:b.fieldHash});if(a.value!==b.value||(!sparse&&a.fieldHash!==b.fieldHash)||!equal(a.subject,b.subject))conflicts.push({key,from:a.id,to:b.id,before:a.value,after:b.value,fieldChanged:a.fieldHash!==b.fieldHash,status:'unresolved'});}
  }
  const resolved=new Set();for(const r of input.resolutions){
    keys(r,['from','to','reason','evidence'],'semantic resolution');const match=conflicts.find(c=>c.from===r.from&&c.to===r.to),key=r.from+'>'+r.to;
    if(!match||resolved.has(key)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>2000)throw error('INVALID_INPUT','冲突解释必须对应唯一实际变更，并有明确原因');resolved.add(key);Object.assign(match,{status:'reviewer-resolved',reason:r.reason,evidence:evidence(r.evidence)});
  }
  for(const c of conflicts)if(c.status==='unresolved')reasons.push({code:'SEMANTIC_CONFLICT_UNRESOLVED',from:c.from,to:c.to,key:c.key});
  return {status:reasons.length?'needs-review':'consistent',chainHead:chain.headHash,reviewedAt:input.reviewedAt,claims,contentChanges,conflicts,reasons,scope:'only declared subjects/properties; bounded reviewer assertions, not automated logo authentication, format detection or animation mechanism attribution'};
}
module.exports={review};
