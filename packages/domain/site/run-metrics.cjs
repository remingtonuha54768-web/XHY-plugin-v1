'use strict';
function metrics(run,events){
  const steps=run.state.steps,writes=steps.filter(s=>s.intent&&s.intent.operation!=='asset-upload'),uploads=steps.filter(s=>s.intent?.operation==='asset-upload');
  const dispatches=events.filter(e=>e.kind==='dispatching'),ids=dispatches.flatMap(e=>e.state.steps.filter(s=>s.status==='dispatching').map(s=>s.stepId));
  return {configurationWriteIntents:writes.length,uploadRequests:uploads.reduce((n,s)=>n+(s.uploadRequests||0),0),createdInstances:new Set(writes.filter(s=>s.intent.operation==='create'&&s.resultId).map(s=>s.resultId)).size,unknown:steps.filter(s=>['dispatching','accepted','unknown'].includes(s.status)).length,skippedWithoutWrite:steps.filter(s=>s.status==='verified'&&!s.intent&&!s.reused).length,reusedAssets:steps.filter(s=>s.reused).length,dispatchEvents:dispatches.length,journalRedispatches:ids.length-new Set(ids).size,readRequests:null,retries:'transport retries not independently instrumented; journalRedispatches counts only repeated step dispatch events'};
}
function aggregate(entries){
  const names=['configurationWriteIntents','uploadRequests','createdInstances','unknown','skippedWithoutWrite','reusedAssets','dispatchEvents','journalRedispatches'];
  return {...Object.fromEntries(names.map(k=>[k,entries.reduce((n,e)=>n+e.metrics[k],0)])),runs:entries.length,readRequests:null,transportRetries:null,scope:'registered runs only; intentions and journal events are not proof of server arrival'};
}
module.exports={metrics,aggregate};
