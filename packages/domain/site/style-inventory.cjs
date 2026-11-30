'use strict';
const {keys,error}=require('./common.cjs');
function configureInventory(p){
  if(p===undefined)return null;
  keys(p,['root','providers'],'styleInventory');
  const selector=s=>typeof s==='string'&&s.trim()&&s.length<=500;
  if(!selector(p.root)||!Array.isArray(p.providers)||!p.providers.length||p.providers.length>5)throw error('INVALID_INPUT','styleInventory需要root和1至5个明确provider');
  const seen=new Set();for(const v of p.providers){keys(v,['key','selector'],'provider');if(typeof v.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(v.key)||seen.has(v.key)||!selector(v.selector))throw error('INVALID_INPUT','provider key或selector无效');seen.add(v.key);}
  return p;
}
// CSSOM supplies parsed rules; name candidates are never used to rewrite CSS.
function collectInventory(p){
  const out={status:'observed',scope:'declared providers and light DOM only; name overlap is a review candidate, not proof of a conflicting cascade',providers:[],classes:[],candidates:[],findings:[]};
  const partial=(code,detail)=>{out.status='partial';out.findings.push({code,detail});};
  let roots;try{roots=document.querySelectorAll(p.root);}catch{partial('STYLE_INVENTORY_INVALID_ROOT');return out;}
  if(roots.length!==1){partial('STYLE_INVENTORY_ROOT_NOT_UNIQUE');return out;}
  const root=roots[0],nodes=[root,...root.querySelectorAll('*')],all=document.querySelectorAll('*');
  if(nodes.length>2000||all.length>5000){partial('STYLE_INVENTORY_DOM_BUDGET');return out;}
  const classes=new Map();for(const e of nodes)for(const name of e.classList){if(name.length>200){partial('STYLE_INVENTORY_NAME_BUDGET');continue;}classes.set(name,(classes.get(name)||0)+1);}
  if(classes.size>300){partial('STYLE_INVENTORY_CLASS_BUDGET');return out;}
  for(const [name,inside] of classes){let outside=0;for(const e of all)if(e!==root&&!root.contains(e)&&e.classList.contains(name))outside++;out.classes.push({name,inside,outside});if(outside)out.candidates.push({kind:'class-shared-outside-root',name,outside});}
  let rules=0,bytes=0;
  for(const provider of p.providers){
    const record={...provider,keyframes:[],variables:[],variableReferences:[],classCandidates:[]};out.providers.push(record);
    try{
      const matches=document.querySelectorAll(provider.selector);if(matches.length!==1)throw Error('STYLE_INVENTORY_PROVIDER_NOT_UNIQUE');
      const node=matches[0];if(!['STYLE','LINK'].includes(node.tagName)||!node.sheet)throw Error('STYLE_INVENTORY_PROVIDER_NOT_LOADED');
      record.disabled=node.sheet.disabled;record.href=node.sheet.href;const visited=new Set();
      const walk=sheet=>{if(visited.has(sheet))return;visited.add(sheet);visit(sheet.cssRules);};
      const visit=list=>{for(const rule of list){
        if(++rules>2000||(bytes+=rule.cssText.length)>524288)throw Error('STYLE_INVENTORY_CSS_BUDGET');
        if(rule.type===7){record.keyframes.push(rule.name);continue;}
        if(rule.selectorText){if(rule.selectorText.includes('\\'))partial('STYLE_INVENTORY_ESCAPED_SELECTOR',provider.key);for(const m of rule.selectorText.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g))record.classCandidates.push(m[1]);}
        if(rule.style){for(const name of rule.style){if(name.startsWith('--'))record.variables.push(name);const value=rule.style.getPropertyValue(name);for(const m of value.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g))record.variableReferences.push(m[1]);}}
        if(rule.type===3){if(!rule.styleSheet)throw Error('STYLE_INVENTORY_IMPORT_UNAVAILABLE');walk(rule.styleSheet);}else if(rule.cssRules)visit(rule.cssRules);
      }};
      walk(node.sheet);
      for(const key of ['variables','variableReferences','classCandidates'])record[key]=[...new Set(record[key])].sort();
    }catch(e){record.error=e.message.startsWith('STYLE_INVENTORY_')?e.message:'STYLE_INVENTORY_CSS_UNREADABLE';partial(record.error,provider.key);}
  }
  for(const kind of ['keyframes','variables','classCandidates']){
    const uses=new Map();for(const provider of out.providers)for(const name of provider[kind]){if(!uses.has(name))uses.set(name,[]);uses.get(name).push(provider.key);}
    for(const [name,providers] of uses)if(providers.length>1)out.candidates.push({kind,name,providers});
  }
  out.ruleCount=rules;out.sourceCharacters=bytes;
  return out;
}
module.exports={configureInventory,collectInventory};
