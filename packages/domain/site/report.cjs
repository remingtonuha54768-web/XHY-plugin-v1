'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,error,hash,parseJson}=require('./common.cjs'),{readBoundFile,sha256}=require('./files.cjs');
const {equal}=require('./changes.cjs'),{validate}=require('./snapshot.cjs');
const storage=require('./run-storage.cjs'),runner=require('./run.cjs');
function report(directory,snapshot,input={},{baseDir=process.cwd()}={}){
  keys(input,['audits','visualReview','iterations','semanticReview'],'report input');
  if(input.iterations){
    keys(input.iterations,['directory','headHash'],'iterations');const name=input.iterations.directory;
    if(typeof name!=='string'||path.isAbsolute(name)||name.includes('\\')||name.includes(':')||name.split('/').some(p=>!p||['..','.','.git','.private','.codex','.agents'].includes(p))||!/^[a-f0-9]{64}$/.test(input.iterations.headHash||''))throw error('INVALID_INPUT','迭代目录需要证据根内相对路径与精确headHash');
    let cursor=fs.realpathSync(baseDir);for(const part of name.split('/')){cursor=path.join(cursor,part);if(fs.lstatSync(cursor).isSymbolicLink())throw error('INVALID_INPUT','迭代路径不能包含链接');}
    return require('./iterations.cjs').withVerified(cursor,input.iterations.headHash,(chain,sources)=>build(directory,snapshot,input,{baseDir,chain,sources}));
  }
  if(input.semanticReview)throw error('INVALID_INPUT','语义历史复核需要明确迭代链');
  const dir=storage.openRun(directory).dir,unlock=require('../../core/runs/locks.cjs').acquire(path.join(dir,'run.lock'));try{return build(dir,snapshot,input,{baseDir});}finally{unlock();}
}
function build(directory,snapshot,input,{baseDir,chain=null,sources=null}){
  const audits=input.audits===undefined?[]:input.audits;
  if(!Array.isArray(audits)||audits.length>12)throw error('INVALID_INPUT','报告最多绑定12份页面取证');
  const run=storage.openRun(directory),state=run.state;validate(snapshot,run.plan.target,run.plan.identity,require('./consistency.cjs').needs(run.plan.compiled.consistency));
  if(chain&&(chain.finalRunId!==run.plan.runId||chain.entries.at(-1).runDir!==run.dir||!equal(chain.target,run.plan.target)||!equal(chain.identity,{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId})))throw error('ITERATION_FINAL_MISMATCH','指定最终任务不是当前链末尾');
  if(state.status==='completed')require('./restore.cjs').sourceEvidence(directory);
  const journal=fs.readFileSync(path.join(run.dir,'events.jsonl')),effect=require('./effect.cjs').evidence(run),events=effect.events,lastEvent=effect.last;
  const reasons=[],evidence=[],findingIndex=[],auditReports=[],seen=new Set(),finalWorld=state.expectedWorld||runner.world(run.plan.snapshot);
  const configurationVerified=state.status==='completed'&&require('./consistency.cjs').matches(finalWorld,runner.world(snapshot),run.plan.compiled.consistency);
  if(!configurationVerified)reasons.push('FINAL_CONFIGURATION_NOT_VERIFIED');
  function bound(file){keys(file,['path','sha256'],'evidence file');const f=readBoundFile(baseDir,file);return {binding:{path:f.path,sha256:f.sha256,bytes:f.bytes},data:parseJson(f.buffer.toString('utf8'))};}
  for(const file of audits){
    const {binding,data:a}=bound(file),{reportHash,...body}=a;
    if(!['site-page-audit/v1','site-page-audit/v2','site-page-audit/v3'].includes(a.schemaVersion)||hash(body)!==reportHash||!Array.isArray(a.pages)||!a.pages.length||seen.has(reportHash)||!/^[a-f0-9]{64}$/.test(a.sourceSha256||'')||!Number.isFinite(Date.parse(a.finishedAt))||Date.parse(a.finishedAt)<Date.parse(a.checkedAt))throw error('EVIDENCE_INVALID','页面取证格式、摘要或重复证据不合法');seen.add(reportHash);
    if(!equal(a.target,run.plan.target)||!equal(a.identity,{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId})||a.snapshotDigest!==snapshot.snapshotDigest)throw error('EVIDENCE_SCOPE_MISMATCH','页面证据不属于当前最终快照或身份');
    if(!Number.isFinite(Date.parse(a.checkedAt))||Date.parse(a.checkedAt)<Date.parse(lastEvent.time))throw error('EVIDENCE_STALE','页面取证早于最终运行事件；不能把旧迭代当最终证据');
    auditReports.push(a);let images=0;const auditDir=path.resolve(baseDir,path.dirname(file.path));
    const visit=x=>{if(!x||typeof x!=='object')return;if(x.screenshot&&typeof x.screenshot==='object'){readBoundFile(auditDir,{path:x.screenshot.file,sha256:x.screenshot.sha256});images++;}for(const [k,v]of Object.entries(x))if(k!=='screenshot'){if(Array.isArray(v))v.forEach(visit);else visit(v);}};visit(a);
    const findings=a.pages.flatMap(p=>p.findings||[]),unresolved=a.status!=='observed'||a.pages.some(p=>p.status!=='observed'||p.blockedCount||p.failedCount||p.badResponseCount||p.error);
    a.pages.forEach((p,pageIndex)=>(p.findings||[]).forEach(finding=>findingIndex.push({auditReportHash:reportHash,pageIndex,findingHash:hash(finding),finding})));
    if(unresolved)reasons.push('PAGE_EVIDENCE_INCOMPLETE');if(!images)reasons.push('PAGE_SCREENSHOTS_MISSING');
    evidence.push({...binding,reportHash,snapshotDigest:a.snapshotDigest,checkedAt:a.checkedAt,finishedAt:a.finishedAt,status:a.status,pages:a.pages.length,screenshotsVerified:images,findings,excludedFrames:a.scope?.excludedFrames||[],sourceSha256:a.sourceSha256,links:a.linkSummary||null});
  }
  if(!evidence.length)reasons.push('PAGE_EVIDENCE_MISSING');
  const coverage=require('./coverage.cjs').coverage(run.plan.compiled.verification,auditReports);
  if(coverage.missing.length)reasons.push('ACCEPTANCE_COVERAGE_MISSING');
  let visual=null,reviewedFindings=[],acceptance={excluded:[],manual:[],authorization:null};
  if(input.visualReview){
    const {binding,data:v}=bound(input.visualReview),v2=v.schemaVersion==='site-visual-review/v2';keys(v,['schemaVersion','decision','auditReportHashes','reviewedAt','notes','dispositions',...(v2?['authorization','exclusions','manualExclusions']:[])],'visual review');
    if(!['site-visual-review/v1','site-visual-review/v2'].includes(v.schemaVersion)||!(v2?['pass-with-exclusions']:['pass','needs-remediation','not-assessed']).includes(v.decision)||!Array.isArray(v.auditReportHashes)||new Set(v.auditReportHashes).size!==v.auditReportHashes.length||!equal([...v.auditReportHashes].sort(),[...seen].sort())||!Number.isFinite(Date.parse(v.reviewedAt))||typeof v.notes!=='string'||!v.notes.trim()||v.notes.length>10000)throw error('EVIDENCE_INVALID','视觉复核须精确绑定当前全部页面报告并有明确结论');
    if(evidence.some(a=>!Number.isFinite(Date.parse(a.finishedAt))||Date.parse(v.reviewedAt)<Date.parse(a.finishedAt)))throw error('EVIDENCE_STALE','视觉复核早于取证结束');
    acceptance=require('./acceptance.cjs').exclusions(v,findingIndex,baseDir);
    reviewedFindings=require('./acceptance.cjs').dispositions(v,findingIndex,baseDir);
    visual={...binding,...v};if(!['pass','pass-with-exclusions'].includes(v.decision))reasons.push('VISUAL_ACCEPTANCE_NOT_PASSED');
  }else reasons.push('VISUAL_REVIEW_MISSING');
  const remainingFindings=findingIndex.filter(f=>![...acceptance.excluded,...reviewedFindings].some(e=>e.auditReportHash===f.auditReportHash&&e.pageIndex===f.pageIndex&&e.findingHash===f.findingHash));
  if(remainingFindings.length)reasons.push('PAGE_FINDINGS_REQUIRE_REVIEW');
  let semantic=null;
  if(!chain&&run.plan.compiled.verification?.semantic===true)reasons.push('SEMANTIC_REVIEW_MISSING');
  if(chain){
    if(input.semanticReview){const {binding,data}=bound(input.semanticReview);semantic={...require('./semantic-review.cjs').review(data,chain,sources,baseDir),binding};if(evidence.some(a=>Date.parse(semantic.reviewedAt)<Date.parse(a.finishedAt)))throw error('SEMANTIC_REVIEW_STALE','语义复核早于最终页面取证完成');if(semantic.status!=='consistent')reasons.push('SEMANTIC_REVIEW_NOT_RESOLVED');}
    else if(run.plan.compiled.verification?.semantic===true)reasons.push('SEMANTIC_REVIEW_MISSING');
  }
  const scoped=visual?.schemaVersion==='site-visual-review/v2';
  const aggregateAssets=sources?[...sources.values()].flatMap(s=>s.run.state.steps.filter(row=>row.receipt&&(row.intent?.operation==='asset-upload'||row.reused)).map(row=>({runId:s.run.plan.runId,stepId:row.stepId,receipt:row.receipt,reused:!!row.reused,retained:true}))):null;
  const body={schemaVersion:scoped?'site-final-report/v3':chain?'site-final-report/v2':'site-final-report/v1',generatedAt:new Date().toISOString(),status:reasons.length?'partial':scoped?'completed-with-exclusions':'completed',target:run.plan.target,identity:run.plan.identity,
    final:{runId:run.plan.runId,planHash:run.plan.planHash,journalSha256:effect.journalSha256,observationJournalSha256:sha256(journal),effectRevision:effect.revision,lastEventHash:lastEvent.eventHash,lastEventAt:lastEvent.time,runtimeBinding:run.plan.binding,snapshotDigest:snapshot.snapshotDigest,snapshotCheckedAt:snapshot.checkedAt||null},
    configuration:{status:configurationVerified?'verified':'not-verified',runStatus:state.status,consistency:run.plan.compiled.consistency||{mode:'site'},expectedWorldHash:hash(finalWorld),currentWorldHash:hash(runner.world(snapshot))},
    metrics:require('./run-metrics.cjs').metrics(run,events),
    assets:state.steps.filter(s=>s.receipt&&(s.intent?.operation==='asset-upload'||s.reused)).map(s=>({stepId:s.stepId,status:s.status,receipt:s.receipt,retained:true})),
    pageEvidence:evidence,coverage,visualReview:visual,reasons:[...new Set(reasons)],restoration:run.plan.compiled.sourcePlan.design?.restoration||null,
    iterationHistory:chain,aggregateMetrics:chain?.metrics||null,aggregateAssets,semanticReview:semantic,
    acceptance:{...acceptance,reviewedFindings,remainingFindings,status:reasons.length?'incomplete':scoped?'accepted-with-exclusions':'accepted',fullVisualPass:!reasons.length&&!scoped},
    scope:{historicalIterationsAutomaticallyCompared:false,registeredConfigurationContinuityVerified:!!chain,undeclaredRunsDiscovered:false,semanticAssetRolesVerified:false,unlistedPagesVerified:false,configurationEvidence:'provided saved snapshot; no live query performed',visualDecision:'explicit bound reviewer declaration; audit observed alone is not acceptance',configurationWrites:'intent count, not a claim that every request reached the server'}};
  return {...body,reportHash:hash(body)};
}
module.exports={report};
