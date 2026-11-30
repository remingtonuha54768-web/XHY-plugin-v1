'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,error,hash,parseJson}=require('./common.cjs'),{readBoundFile,sha256}=require('./files.cjs');
const {safeDirectory,writeNew}=require('../../core/runs/storage.cjs');
const storage=require('./run-storage.cjs'),iterations=require('./iterations.cjs');
// Metadata is generated from existing evidence. Review decisions are supplied by
// the caller; missing decisions remain not-assessed, including in the final report.
function auditTemplate(directory,input={}){
 keys(input,['pages'],'audit template');
 const run=storage.openRun(directory),v=run.plan.compiled.verification||{},supplied=input.pages||[],missing=[];
 if(!Array.isArray(supplied))throw error('INVALID_INPUT','pages需要明确落地页数组');
 const pages=(v.pages?.length?v.pages:['home']).map(kind=>{
  const p=supplied.find(p=>p.kind===kind)||{};
  if(!p.url||!p.expectedText)missing.push({kind,fields:['url','expectedText']});
  return {key:kind,kind,url:p.url||'',expectedText:p.expectedText||'',checks:p.checks||[],...Object.fromEntries(['readySelector','motion','svg','carousels','linkChecks','styleScopes','styleDependencies','styleInventory'].filter(k=>p[k]!==undefined).map(k=>[k,p[k]]))};
 });
 for(const m of v.motion||[]){
  const key=m.auditKey||m.moduleKey,field=m.kind==='css'?'motion':'svg';
  if(pages.some(p=>p[field]?.some(probe=>probe.key===key)))continue;
  const probe={key,selector:m.selector||'',...(m.states?{states:m.states}:{}),...(m.timesMs?{timesMs:m.timesMs}:{})};
  if(field==='svg')probe.mode={'svg-static':'inline-static','svg-css':'css-animation','svg-native':'smil','external-svg':'image'}[m.kind];
  (pages[0][field]||=[]).push(probe);if(!probe.selector)missing.push({moduleKey:m.moduleKey,field:'selector'});
 }
 return {status:missing.length?'draft':'prepared',missing,matrix:{target:run.plan.target,identity:{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId},pages,options:{widths:v.widths||[1440]}},requirements:v,scope:'edit missing URLs/text/selectors; submit matrix to page-audit; no visual decision inferred'};
}
function prepare(input,directory,{baseDir=process.cwd()}={}){
 keys(input,['runs','audits','visualReview','semanticReview'],'review preparation');
 if(!Array.isArray(input.runs)||!input.runs.length||input.runs.length>50||!Array.isArray(input.audits)||input.audits.length>12)throw error('INVALID_INPUT','需要1至50个有序run及最多12份audit路径');
 const absolute=name=>{if(typeof name!=='string'||!name.trim())throw error('INVALID_INPUT','需要明确本地路径');return path.resolve(baseDir,name);};
 const runInputs=input.runs.map(r=>{keys(r,['directory','label','externalChange'],'review run');return {...r,directory:absolute(r.directory)};});
 const final=storage.openRun(runInputs.at(-1).directory),observation=final.state.observation;
 if(!observation)throw error('EVIDENCE_INVALID','任务没有最终快照引用；旧任务使用低层report显式绑定快照');
 const snapshotBytes=fs.readFileSync(observation.path);if(sha256(snapshotBytes)!==observation.sha256)throw error('EVIDENCE_INVALID','最终快照字节发生变化');
 const snapshot=parseJson(snapshotBytes.toString('utf8')),dir=safeDirectory(directory,true);
 const put=(name,data)=>{writeNew(path.join(dir,name),data);return {path:name,sha256:sha256(fs.readFileSync(path.join(dir,name)))};};
 put('job.json',input);put('snapshot.json',snapshot);
 const scope={target:final.plan.target,identity:{branchId:final.plan.identity.branchId,adminId:final.plan.identity.adminId}};
 iterations.init(scope,path.join(dir,'chain'));let chain;
 for(const r of runInputs)chain=iterations.add(path.join(dir,'chain'),r.directory,r.label,r.externalChange);
 const audits=[],reports=[];
 for(const [i,name]of input.audits.entries()){
  const file=absolute(name),bytes=fs.readFileSync(file),a=parseJson(bytes.toString('utf8')),{reportHash,...body}=a;
  if(hash(body)!==reportHash)throw error('EVIDENCE_INVALID','取证报告摘要不符');
  const sub='audits/'+i;fs.mkdirSync(path.join(dir,sub),{recursive:true});
  const copied=new Set();function visit(x){if(!x||typeof x!=='object')return;
   if(x.screenshot&&typeof x.screenshot==='object'){const f=readBoundFile(path.dirname(file),{path:x.screenshot.file,sha256:x.screenshot.sha256});if(!copied.has(f.path)){const to=path.join(dir,sub,f.path);fs.mkdirSync(path.dirname(to),{recursive:true});fs.writeFileSync(to,f.buffer,{flag:'wx',mode:0o600});copied.add(f.path);}}
   for(const [k,v]of Object.entries(x))if(k!=='screenshot'){if(Array.isArray(v))v.forEach(visit);else visit(v);}}
  visit(a);fs.writeFileSync(path.join(dir,sub,'report.json'),bytes,{flag:'wx',mode:0o600});audits.push({path:sub+'/report.json',sha256:sha256(bytes)});reports.push(a);
 }
 let evidenceIndex=0;function copyEvidence(name){const bytes=fs.readFileSync(absolute(name)),file='review-evidence-'+(++evidenceIndex)+'.bin';fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});return {path:file,sha256:sha256(bytes)};}
 function finding(r){const a=reports[r.auditIndex],p=a?.pages?.[r.pageIndex],f=p?.findings?.[r.findingIndex];if(!f)throw error('EVIDENCE_INVALID','评审finding索引不存在');return {auditReportHash:a.reportHash,pageIndex:r.pageIndex,findingHash:hash(f),reason:r.reason};}
 const v=input.visualReview||{};keys(v,['decision','notes','reviewedAt','dispositions','authorization','exclusions','manualExclusions'],'review decision');
 if(['pass','pass-with-exclusions'].includes(v.decision)&&(typeof v.notes!=='string'||!v.notes.trim()))throw error('INVALID_INPUT','通过结论必须附实际视觉评审说明，不能使用自动草稿说明');
 const excluded=v.decision==='pass-with-exclusions';
 const visual={schemaVersion:excluded?'site-visual-review/v2':'site-visual-review/v1',decision:v.decision||'not-assessed',notes:v.notes||'尚未完成视觉复核；请查看截图后填写实际结论。',reviewedAt:v.reviewedAt||new Date().toISOString(),auditReportHashes:reports.map(a=>a.reportHash),dispositions:(v.dispositions||[]).map(r=>({...finding(r),decision:r.decision,evidence:copyEvidence(r.evidence)})),...(excluded?{authorization:copyEvidence(v.authorization),exclusions:(v.exclusions||[]).map(finding),manualExclusions:v.manualExclusions||[]}:{})};
 const reportInput={audits,iterations:{directory:'chain',headHash:chain.headHash},visualReview:put('visual-review.json',visual)};
 if(input.semanticReview){
  const s=input.semanticReview;keys(s,['reviewedAt','claims','resolutions'],'semantic preparation');
  const claims=(s.claims||[]).map((c,i)=>{keys(c,['id','key','iteration','subject','attribute','value','note','evidence','carryForward'],'semantic preparation claim');
   const entry=chain.entries[c.iteration];if(!entry)throw error('INVALID_INPUT','语义iteration使用从0起的登记序号');
   const source=require('./restore.cjs').sourceEvidence(entry.runDir),subject=c.subject,object=subject.moduleId!==undefined?source.written.modules.find(m=>m.id===subject.moduleId)?.settings:source.written.publicSettings[subject.section];
   const {iteration,evidence,...rest}=c;return {...rest,id:c.id||'claim-'+i,runId:entry.runId,fieldHash:hash(object?require('./changes.cjs').cell(object,subject.field):{present:false}),evidence:copyEvidence(evidence)};});
  reportInput.semanticReview=put('semantic-review.json',{schemaVersion:'site-semantic-review/v2',chainHead:chain.headHash,reviewedAt:s.reviewedAt||new Date().toISOString(),claims,resolutions:(s.resolutions||[]).map(r=>({...r,evidence:copyEvidence(r.evidence)}))});
 }
 put('report-input.json',reportInput);
 const result=require('./report.cjs').report(final.dir,snapshot,reportInput,{baseDir:dir});put('report.json',result);
 return {status:result.status,outDir:dir,report:path.join(dir,'report.json'),reportInput:path.join(dir,'report-input.json'),snapshot:path.join(dir,'snapshot.json'),coverage:result.coverage,reasons:result.reasons,scope:'offline metadata preparation; explicit review decisions only; no production request'};
}
module.exports={prepare,auditTemplate};
