'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {open:openRun} = require('./runs/capabilities.cjs');
const versions = () => ({cliVersion: 1, coreVersion: require('../../package.json').version,
  catalogVersion: require('../../contracts/catalog.json').catalogVersion});
function effect(argv) {
  const siteEffect=require('../../scripts/site-entry.cjs').effect(argv);if(siteEffect!==null)return siteEffect;
  if (argv[0] === 'article') return argv[1] === 'inspect' ? 'read' : 'none';
  if (argv[0] === 'operation' && argv[1] === 'read') return 'read';
  if (argv[0] === 'run' || argv[0] === 'operation') return 'write';
  return 'none';
}
function stepsOf(value) {
  if (!value?.runDir) return [];
  const run = openRun(value.runDir);
  return run.state.steps.map((s,i) => ({stepId:s.stepId,contractId:run.plan.capabilityId==='site.build'?require('../../scripts/site-entry.cjs').contract(run.plan.steps[i]):run.plan.steps[i].contractId,
    sent:s.status === 'planned' || s.reused || run.plan.capabilityId==='site.build'&&!s.intent ? false : ['dispatching','unknown'].includes(s.status) ? 'unknown' : true,
    writeOutcome:s.status === 'rejected' ? 'rejected' : s.status === 'planned' || s.reused || run.plan.capabilityId==='site.build'&&!s.intent ? 'not-sent' : ['dispatching','unknown'].includes(s.status) ? 'unknown' : 'accepted',
    verification:{status:s.status === 'rejected' ? 'failed' : s.status === 'verified' ? 'passed' : 'not-run'}}));
}
function result(argv,value,error) {
  const e = effect(argv), raw = error?.run || value;
  let steps=[];try {if(argv[0]!=='article-convert')steps=stepsOf(raw);} catch { /* A corrupt journal cannot provide trustworthy receipts. */ }
  const runtimeStatus=raw?.status || null;
  const status=runtimeStatus === 'unknown' ? 'unknown' : error ? (steps.some(s=>s.sent!==false)?'needs-attention':'blocked')
    : ['paused','partial','conflict','rejected','failed'].includes(runtimeStatus) ? 'needs-attention'
    : ['preview','blocked','needs-attention'].includes(runtimeStatus) ? runtimeStatus : 'completed';
  const writes=steps.filter(s=>s.sent!==false), uncertain=steps.some(s=>s.writeOutcome==='unknown') ||
    !!(error && e==='write' && !steps.length && argv.includes('--run-dir') && argv[1]!=='preview');
  const writeOutcome=e!=='write' ? 'not-applicable' : uncertain ? 'unknown' : !writes.length ? 'not-sent'
    : writes.every(s=>s.writeOutcome==='rejected') ? 'rejected' : writes.some(s=>s.writeOutcome==='rejected') || writes.length<steps.length ? 'partial' : 'accepted';
  const verification={status:e==='none' ? 'not-applicable' : e==='read' ? (error?'failed':'passed')
    : steps.length && steps.every(s=>s.verification.status==='passed') ? 'passed'
    : error?.code === 'READBACK_MISMATCH' ? 'failed' : 'not-run'};
  const failure=error ? {code:error.code || 'INVALID_INPUT',message:'命令未完成；检查参数、版本及本地任务报告。',
    requestSent:error.requestSent ?? (uncertain?'unknown':false),
    ...(error.httpStatus!==undefined?{httpStatus:error.httpStatus}:{}),...(error.errno!==undefined?{errno:error.errno}:{})} : null;
  const body={schemaVersion:1,command:argv.slice(0,argv[0]==='operation'?3:2).filter(x=>!x.startsWith('--')).join(' ') || 'help',
    status,runtimeStatus,effect:e,writeOutcome,verification,steps,
    aggregation:{total:steps.length,possiblySent:writes.length,verified:steps.filter(s=>s.verification.status==='passed').length},
    data:error?null:value,error:failure,artifacts:raw?.runDir?[{kind:'run',path:path.resolve(raw.runDir)}]:value?.out?[{kind:'report',path:value.out}]:[],versions:versions()};
  if(argv[0]==='article-convert'){
    // An incomplete installation may be missing this group's normalizer too.
    // Preserve the common error envelope without loading unverified group code.
    if(error)return {...body,artifacts:[]};
    return require('../../scripts/article-convert-entry.cjs').result(argv,body,value,error);
  }
  return body;
}
function exitCode(argv,body,error) {
  if(argv[0]==='article-convert'&&!error&&argv[1]==='status')return 0;
  if(argv[0]==='article-convert'&&!error&&argv[1]==='cancel'&&body.runtimeStatus==='cancelled'&&body.data?.cleanupStatus==='verified'&&!body.data?.unresolvedEffects)return 0;
  const siteArgs=require('../../scripts/site-entry.cjs').args(argv);if(!error&&siteArgs?.[0]==='status')return 0;
  if (!error && (argv[0]==='run' && argv[1]==='status' || ['apply','resume'].includes(argv[1]) && !argv.includes('--submit'))) return 0;
  if (body.status==='unknown') return 4;
  if (error?.code==='AUTH_EXPIRED' || error?.exitCode===3) return 3;
  if (['VERSION_MISMATCH','CONTRACT_UNRESOLVED','CONTRACT_DRIFT','VERSION_REQUIRED'].includes(error?.code)) return 5;
  if (error?.code==='NETWORK_UNKNOWN') return 4;
  return error || ['blocked','needs-attention'].includes(body.status) ? 1 : 0;
}
function usesExistingTask(argv) {
  return argv[0]==='operation'&&argv[1]==='apply' ||
    argv[0]==='run'&&['resume','verify','reconcile','cancel'].includes(argv[1]) ||
    argv[0]==='article'&&argv[1]==='report';
}
async function execute(main,argv,deps) {
  let value,error;try {
    const root=path.resolve(__dirname,'../..'),file=path.join(root,'distribution.manifest.json');
    let installed;
    const siteCommand=require('../../scripts/site-entry.cjs').args(argv)!==null;
    if(fs.existsSync(file)&&!siteCommand){
      installed=JSON.parse(fs.readFileSync(file));
      require('../../scripts/distribution.cjs').verify(root,installed.contentHash);
      const dirIndex=argv.indexOf('--run-dir');
      if(usesExistingTask(argv) && dirIndex>=0 && argv[dirIndex+1])checkRunVersion(argv[dirIndex+1],installed.contentHash);
    }
    if(installed && usesExistingTask(argv) && argv.includes('--run-dir'))require('./runs/version-index.cjs').record(argv[argv.indexOf('--run-dir')+1],deps?.referenceIndex);
    value=await main(argv,deps);
    if(installed && usesExistingTask(argv) && value?.runDir)require('./runs/version-index.cjs').record(value.runDir,deps?.referenceIndex);
    if(installed && argv[0]==='operation'&&argv[1]==='preview' && value.runDir){
      const run=openRun(value.runDir);
      fs.writeFileSync(path.join(run.dir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,contentHash:installed.contentHash,runId:run.plan.runId,planHash:run.plan.planHash},null,2)+'\n',{flag:'wx'});
      require('./runs/version-index.cjs').record(run.dir,deps?.referenceIndex);
    }
  } catch(e) {
    error=e;
    const i=argv.indexOf('--run-dir');
    if(usesExistingTask(argv)&&i>=0&&argv[i+1]&&!error.run){try{error.run=require('./runs/capabilities.cjs').runner(argv[i+1]).status(argv[i+1]);}catch{/* No invented receipts for an unreadable task. */}}
  }
  const body=result(argv,value,error);return {body,exitCode:exitCode(argv,body,error)};
}
function checkRunVersion(directory,expected){
  const file=path.join(directory,'distribution.ref.json');
  const fail=()=>{throw Object.assign(Error('任务所需分发版本不符；按原摘要解析安装目录'),{code:'VERSION_MISMATCH'});};
  if(!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink())fail();
  const ref=JSON.parse(fs.readFileSync(file)),run=openRun(directory);
  if(ref.schemaVersion!==1||ref.contentHash!==expected||ref.runId!==run.plan.runId||ref.planHash!==run.plan.planHash)fail();
}
async function run(main,argv=process.argv.slice(2)) {
  const r=await execute(main,argv);console.log(JSON.stringify(r.body,null,2));process.exitCode=r.exitCode;
}
module.exports={result,exitCode,execute,run,checkRunVersion};
