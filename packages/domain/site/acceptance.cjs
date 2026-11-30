'use strict';
const {keys,error,hash,parseJson}=require('./common.cjs');
const {readBoundFile}=require('./files.cjs');

// Exceptions are scoped to immutable evidence, never applied to configuration,
// transport failures, missing images or arbitrary finding codes.
function exclusions(review,findings,baseDir){
  const fail=()=>{throw error('EVIDENCE_INVALID','验收排除项需要明确用户指令、精确页面finding和允许的视觉问题');};
  if(review.schemaVersion!=='site-visual-review/v2')return {excluded:[],manual:[],authorization:null};
  if(review.decision!=='pass-with-exclusions')fail();
  keys(review.authorization,['path','sha256'],'exclusion authorization');
  const file=readBoundFile(baseDir,review.authorization),authorization=parseJson(file.buffer.toString('utf8'));
  keys(authorization,['source','instruction','recordedAt'],'exclusion authorization record');
  if(authorization.source!=='user'||typeof authorization.instruction!=='string'||!authorization.instruction.trim()||authorization.instruction.length>10000||!Number.isFinite(Date.parse(authorization.recordedAt))||Date.parse(authorization.recordedAt)>Date.parse(review.reviewedAt))fail();
  if(!Array.isArray(review.exclusions)||review.exclusions.length>200||!Array.isArray(review.manualExclusions)||review.manualExclusions.length>1||!review.exclusions.length&&!review.manualExclusions.length)fail();
  const excluded=[],seen=new Set();
  for(const e of review.exclusions){
    keys(e,['auditReportHash','pageIndex','findingHash','reason'],'finding exclusion');
    if(!Number.isInteger(e.pageIndex)||e.pageIndex<0||typeof e.reason!=='string'||!e.reason.trim()||e.reason.length>2000)fail();
    const key=hash([e.auditReportHash,e.pageIndex,e.findingHash]);
    const found=findings.find(f=>f.auditReportHash===e.auditReportHash&&f.pageIndex===e.pageIndex&&f.findingHash===e.findingHash);
    if(!found||seen.has(key)||!['NARROW_LAYOUT_SCALED','HORIZONTAL_OVERFLOW'].includes(found.finding.code))fail();
    seen.add(key);excluded.push({...e,code:found.finding.code});
  }
  for(const e of review.manualExclusions){
    keys(e,['code','reason'],'manual exclusion');
    if(e.code!=='INNER_NAV_WRAPPED'||typeof e.reason!=='string'||!e.reason.trim()||e.reason.length>2000)fail();
  }
  return {excluded,manual:review.manualExclusions,authorization:{...review.authorization,...authorization},authorizationAuthenticityAutomaticallyVerified:false};
}
function dispositions(review,findings,baseDir){
 const rows=review.dispositions||[],seen=new Set();if(!Array.isArray(rows)||rows.length>200)throw error('INVALID_INPUT','dispositions最多200项');
 return rows.map(r=>{
  keys(r,['auditReportHash','pageIndex','findingHash','decision','reason','evidence'],'finding disposition');
  const key=hash([r.auditReportHash,r.pageIndex,r.findingHash]),f=findings.find(f=>f.auditReportHash===r.auditReportHash&&f.pageIndex===r.pageIndex&&f.findingHash===r.findingHash);
  if(seen.has(key)||!f||f.finding.code!=='STYLE_NAME_OVERLAP_CANDIDATES'||!['false-positive','intentional-sharing'].includes(r.decision)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>2000)throw error('EVIDENCE_INVALID','仅明确命名候选可凭证据判为非缺陷；必需条件不能豁免');
  seen.add(key);const file=readBoundFile(baseDir,r.evidence);return {...r,code:f.finding.code,severity:'candidate',evidence:{path:file.path,sha256:file.sha256}};
 });
}
module.exports={exclusions,dispositions};
