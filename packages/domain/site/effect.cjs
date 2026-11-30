'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash,parseJson}=require('./common.cjs'),{sha256}=require('./files.cjs');
// Read-only verification remains in the audit journal, but does not create a new
// delivered effect. Only an exactly unchanged, completed state may inherit it.
function state(value){const {observation,...rest}=value;return rest;}
function evidence(run){
 const raw=fs.readFileSync(path.join(run.dir,'events.jsonl'),'utf8'),lines=raw.replaceAll('\r\n','\n').trimEnd().split('\n'),events=lines.map(parseJson);let index=events.length-1;
 while(run.plan.evidenceVersion===2&&index>0&&events[index].kind==='verified'&&events[index].state.status==='completed'&&hash(state(events[index].state))===hash(state(events[index-1].state)))index--;
 const last=events[index],bytes=Buffer.from(lines.slice(0,index+1).join('\n')+'\n');
 return {events,last,journalSha256:sha256(run.plan.evidenceVersion===2?bytes:Buffer.from(raw)),observationJournalSha256:sha256(Buffer.from(raw)),revision:hash({planHash:run.plan.planHash,state:state(last.state)})};
}
module.exports={evidence};
