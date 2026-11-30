'use strict';
function coverage(requirements={},audits=[]){
 const rows=audits.flatMap(a=>a.pages),widths=requirements.widths||[1440],pages=requirements.pages||(requirements.widths?['home']:[]),required=[],missing=[];
 for(const kind of pages)for(const width of widths){const item={kind,width};required.push(item);if(!rows.some(p=>p.kind===kind&&p.width===width&&p.status==='observed'&&p.screenshot))missing.push(item);}
 for(const m of requirements.motion||[])for(const width of widths)for(const state of m.states||(m.kind==='css'?['default','hover','focus','reduced-motion']:['default','reduced-motion'])){
  const item={moduleKey:m.moduleKey,kind:m.kind,auditKey:m.auditKey||m.moduleKey,width,state};required.push(item);
  const mode={'svg-static':'inline-static','svg-css':'css-animation','svg-native':'smil','external-svg':'image'}[m.kind];
  const match=rows.some(p=>{const probe=m.kind==='css'?p.motion:p.svg;return p.width===width&&p.status==='observed'&&probe?.status==='observed'&&(!mode||probe.mode===mode)&&probe.key===item.auditKey&&(probe.state||p.state)===state&&(!m.selector||probe.selector===m.selector)&&probe.frames?.length>=2&&probe.frames.every(f=>f.screenshot)&&(m.timesMs||[]).every(ms=>probe.frames.some(f=>f.requestedMs===ms&&f.screenshot));});
  if(!match)missing.push(item);
 }
 return {status:missing.length?'incomplete':'covered',required,observed:required.filter(r=>!missing.includes(r)),missing,scope:'declared page kinds, widths and keyed motion probes; not automatic visual acceptance'};
}
module.exports={coverage};
