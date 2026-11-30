'use strict';
const path=require('node:path'),fs=require('node:fs');
const storage=require('./run-storage.cjs'),runner=require('./run.cjs'),consistency=require('./consistency.cjs');
const {error}=require('./common.cjs');
async function observe(directory,deps={}){
 const run=storage.openRun(directory),scope=run.plan.compiled.consistency;
 const snapshot=await(deps.inspect||require('./inspect.cjs').inspect)({target:run.plan.target,identity:{branchId:run.plan.identity.branchId,adminId:run.plan.identity.adminId},...(scope?.mode==='scoped'?{options:{includeCategories:scope.categories.length>0,includeSlides:false}}:{})},deps);
 require('./snapshot.cjs').validate(snapshot,run.plan.target,run.plan.identity,consistency.needs(scope));
 return {status:'observed',runId:run.plan.runId,runStatus:run.state.status,target:run.plan.target,configurationMatches:consistency.matches(run.state.expectedWorld||runner.world(run.plan.snapshot),runner.world(snapshot),scope),snapshot,scope:{runModified:false,pendingCleared:false,writeAuthorized:false,originalWriterRequired:true}};
}
function resolve(directory,store){
 const run=storage.openRun(directory),file=path.join(run.dir,'distribution.ref.json');
 if(!fs.existsSync(file))throw error('VERSION_MISMATCH','任务没有独立分发绑定；请使用原源码快照或retained-runtime resolve-run');
 const ref=JSON.parse(fs.readFileSync(file,'utf8'));
 require('../../core/cli-result.cjs').checkRunVersion(run.dir,ref.contentHash);
 const runtime=require('../../../scripts/distribution.cjs').resolve(ref.contentHash,store);
 return {status:'resolved',runId:run.plan.runId,runtime,command:[process.execPath,path.join(runtime.directory,'site-cli.cjs'),'reconcile','--run-dir',run.dir],executed:false};
}
module.exports={observe,resolve};
