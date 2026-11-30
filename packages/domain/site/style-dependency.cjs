'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,integer,error,hash}=require('./common.cjs');
const {sha256}=require('./files.cjs');
const DEFAULT_PROPERTIES=['display','visibility','opacity','color','background-color','font-size','font-family','font-weight','line-height','position','transform','padding','margin','border-color','fill','stroke','content','animation-name','transition-property'];
function selector(value){if(typeof value!=='string'||!value.trim()||value.length>500)throw error('INVALID_INPUT','需要长度不超过500的CSS选择器');}
function key(value,seen){if(typeof value!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(value)||seen.has(value))throw error('INVALID_INPUT','样式依赖key无效或重复');seen.add(value);}
function configureDependencies(probes=[]){
  if(!Array.isArray(probes)||probes.length>2)throw error('INVALID_INPUT','styleDependencies最多2项');
  const seen=new Set();
  return probes.map(p=>{
    keys(p,['key','provider','root','consumers','properties','maxElements'],'styleDependency');key(p.key,seen);selector(p.provider);selector(p.root);
    if(!Array.isArray(p.consumers)||!p.consumers.length||p.consumers.length>10)throw error('INVALID_INPUT','consumers需要1至10项');
    const names=new Set();for(const c of p.consumers){keys(c,['key','selector','expect'],'consumer');key(c.key,names);selector(c.selector);if(!['changed','unchanged'].includes(c.expect))throw error('INVALID_INPUT','consumer expect需要changed或unchanged');}
    const properties=p.properties===undefined?DEFAULT_PROPERTIES:p.properties;
    if(!Array.isArray(properties)||!properties.length||properties.length>30||new Set(properties).size!==properties.length||properties.some(s=>typeof s!=='string'||!/^([a-z][a-z-]{0,60}|--[a-zA-Z0-9_-]{1,80})$/.test(s)))throw error('INVALID_INPUT','properties需要1至30个CSS属性名称');
    return {...p,properties,maxElements:integer(p.maxElements,200,500,'maxElements')};
  });
}

// Kept in an isolated browser JSHandle, never in application globals.
function createProbe(probe){
  const fail=code=>({error:code});
  let providers,roots,consumers;
  try{
    providers=document.querySelectorAll(probe.provider);roots=document.querySelectorAll(probe.root);
    if(providers.length!==1||roots.length!==1)return fail('STYLE_DEPENDENCY_TARGET_NOT_UNIQUE');
    consumers=probe.consumers.map(c=>({...c,nodes:document.querySelectorAll(c.selector)}));
  }catch{return fail('STYLE_DEPENDENCY_INVALID_SELECTOR');}
  const provider=providers[0],root=roots[0];
  if(!(['STYLE','LINK'].includes(provider.tagName))||(provider.tagName==='LINK'&&!provider.relList.contains('stylesheet')))return fail('STYLE_PROVIDER_NOT_STYLESHEET');
  const sheet=provider.sheet;
  if(!sheet)return fail('STYLE_PROVIDER_NOT_LOADED');
  if(sheet.disabled)return fail('STYLE_PROVIDER_ALREADY_DISABLED');
  if(provider.tagName==='STYLE'&&provider.textContent.length>262144)return fail('STYLE_SOURCE_TEXT_BUDGET');
  const nodes=[root,...root.querySelectorAll('*')];
  if(nodes.length>probe.maxElements)return fail('STYLE_DEPENDENCY_ELEMENT_BUDGET');
  if(consumers.some(c=>c.nodes.length!==1||!root.contains(c.nodes[0])))return fail('STYLE_CONSUMER_NOT_UNIQUE_IN_ROOT');
  if(probe.properties.some(p=>!p.startsWith('--')&&!CSS.supports(p,'initial')))return fail('STYLE_PROPERTY_UNSUPPORTED');
  const label=e=>({tag:e.tagName,id:e.id.slice(0,100),className:(e.getAttribute('class')||'').slice(0,150)});
  let mutationCount=0,disabledByProbe=false;
  const observer=new MutationObserver(records=>{mutationCount+=records.length;});
  observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true});
  const identityValid=()=>provider.isConnected&&provider.sheet===sheet&&document.querySelectorAll(probe.provider).length===1&&document.querySelector(probe.provider)===provider&&root.isConnected&&document.querySelectorAll(probe.root).length===1&&document.querySelector(probe.root)===root&&consumers.every(c=>document.querySelectorAll(c.selector).length===1&&document.querySelector(c.selector)===c.nodes[0]);
  const source=()=>{
    let count=0,length=0;const parts=[],seen=new Set();
    function visit(current){
      if(seen.has(current))return;seen.add(current);
      for(const rule of current.cssRules){
        if(++count>500)throw Error('STYLE_SOURCE_RULE_BUDGET');
        const text=rule.cssText;length+=text.length;if(length>262144)throw Error('STYLE_SOURCE_TEXT_BUDGET');parts.push(text);
        if(rule.type===3){if(!rule.styleSheet)throw Error('STYLE_IMPORT_NOT_LOADED');visit(rule.styleSheet);}
      }
    }
    try{visit(sheet);return {text:parts.join('\n')};}catch(e){return {error:['STYLE_SOURCE_RULE_BUDGET','STYLE_SOURCE_TEXT_BUDGET','STYLE_IMPORT_NOT_LOADED'].includes(e.message)?e.message:'STYLE_SOURCE_UNREADABLE'};}
  };
  return {
    metadata:{provider:label(provider),href:provider.tagName==='LINK'?provider.href:null,inlineText:provider.tagName==='STYLE'?provider.textContent:null,root:label(root),nodeCount:nodes.length,properties:probe.properties},
    snapshot(){
      mutationCount+=observer.takeRecords().length;
      const animations=document.getAnimations();
      let truncated=false;
      const value=(s,p)=>{const v=s.getPropertyValue(p);if(v.length>2048)truncated=true;return v.slice(0,2048);};
      const snapshot={at:performance.now(),identityValid:identityValid(),source:source(),disabled:sheet.disabled,mutationCount,activeAnimations:animations.filter(a=>a.playState==='running'&&a.playbackRate!==0).length,
        nodes:nodes.map((e,index)=>{
          const r=e.getBoundingClientRect();
          return {index,label:label(e),connected:e.isConnected,consumers:consumers.filter(c=>c.nodes[0].contains(e)).map(c=>c.key),rect:{x:r.x,y:r.y,width:r.width,height:r.height},
            styles:Object.fromEntries(['element','::before','::after'].map(pseudo=>{const s=getComputedStyle(e,pseudo==='element'?null:pseudo);return [pseudo,Object.fromEntries(probe.properties.map(p=>[p,value(s,p)]))];}))};
        })};
      return {...snapshot,truncated};
    },
    disable(){if(!identityValid()||sheet.disabled)return {error:'STYLE_PROVIDER_CHANGED'};sheet.disabled=true;disabledByProbe=true;return {disabled:sheet.disabled};},
    restore(){const identity=identityValid(),wasDisabled=sheet.disabled;if(disabledByProbe)sheet.disabled=false;return {disabledByProbe,wasDisabled,restored:!sheet.disabled,identityValid:identity};},
    dispose(){observer.disconnect();}
  };
}
function compare(before,after){
  return before.nodes.flatMap((b,i)=>{
    const a=after.nodes[i],changes=[];
    if(!a||a.index!==b.index||!a.connected||!b.connected)return [{index:b.index,label:b.label,consumers:b.consumers,changes:[{property:'node',before:b.connected,after:a?.connected||false}]}];
    for(const property of Object.keys(b.rect))if(b.rect[property]!==a.rect[property])changes.push({property:'rect.'+property,before:b.rect[property],after:a.rect[property]});
    for(const [pseudo,styles]of Object.entries(b.styles))for(const [property,value]of Object.entries(styles))if(value!==a.styles[pseudo][property])changes.push({property:pseudo+'.'+property,before:value,after:a.styles[pseudo][property]});
    return changes.length?[{index:b.index,label:b.label,consumers:b.consumers,changes}]:[];
  });
}
async function captureDependency(page,probe,dir,prefix,timeout){
  const result={key:probe.key,provider:probe.provider,root:probe.root,status:'partial',checkpoints:[],findings:[],attribution:'inconclusive',visualAcceptance:'not-assessed'};
  const add=(code,detail)=>result.findings.push({code,...(detail===undefined?{}:{detail})});
  let handle;const snapshots={};
  async function checkpoint(stage){
    const snapshot=await handle.evaluate(s=>s.snapshot());
    if(snapshot.source.text!==undefined)snapshot.source={sha256:sha256(Buffer.from(snapshot.source.text,'utf8'))};
    snapshots[stage]=snapshot;
    const file=prefix+'-'+stage+'.json',bytes=Buffer.from(JSON.stringify(snapshot,null,2)+'\n');fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});
    const record={stage,snapshot:{file,sha256:sha256(bytes),digest:hash(snapshot)}};result.checkpoints.push(record);
    const png=await page.screenshot({fullPage:false,animations:'allow',caret:'hide',timeout}),pngFile=prefix+'-'+stage+'.png';
    fs.writeFileSync(path.join(dir,pngFile),png,{flag:'wx',mode:0o600});record.screenshot={file:pngFile,sha256:sha256(png)};
  }
  try{
    handle=await page.evaluateHandle(createProbe,probe);
    const init=await handle.evaluate(s=>s.error?{error:s.error}:s.metadata);
    if(init.error)throw error(init.error,'样式依赖目标未就绪');
    const {inlineText,...metadata}=init;result.providerEvidence={...metadata,inlineSha256:inlineText===null?null:sha256(Buffer.from(inlineText,'utf8'))};
    await checkpoint('before');
    const disabled=await handle.evaluate(s=>s.disable());if(disabled.error||!disabled.disabled)throw error(disabled.error||'STYLE_DISABLE_FAILED','停用未完成');
    await checkpoint('disabled');
  }catch(e){result.error={code:e.code||'STYLE_DEPENDENCY_CAPTURE_FAILED',message:'样式依赖取证未完成；保留已采集证据'};add(result.error.code);}
  finally{
    if(handle){
      try{
        result.restore=await handle.evaluate(s=>s.error?{notStarted:true}:s.restore());
        if(!result.restore.notStarted)await checkpoint('restored');
      }catch{add('STYLE_RESTORE_EVIDENCE_INCOMPLETE');}
      await handle.evaluate(s=>{if(s.dispose)s.dispose();}).catch(()=>{});await handle.dispose().catch(()=>{});
    }
  }
  if(snapshots.before&&snapshots.disabled&&snapshots.restored){
    result.changes=compare(snapshots.before,snapshots.disabled);result.restorationChanges=compare(snapshots.before,snapshots.restored);
    const restore=result.restore;
    const samples=Object.values(snapshots);
    for(const code of new Set(samples.map(s=>s.source.error).filter(Boolean)))add(code);
    if(samples.some(s=>s.mutationCount))add('STYLE_DEPENDENCY_DOM_CHANGED');
    if(samples.some(s=>s.activeAnimations))add('STYLE_DEPENDENCY_DYNAMIC_SAMPLE');
    if(samples.some(s=>s.truncated))add('STYLE_DEPENDENCY_VALUE_TRUNCATED');
    if(samples.some(s=>s.source.sha256&&s.source.sha256!==snapshots.before.source.sha256))add('STYLE_DEPENDENCY_SOURCE_CHANGED');
    const stable=samples.every(s=>s.identityValid&&!s.mutationCount&&!s.activeAnimations&&!s.truncated&&s.source.sha256&&s.source.sha256===snapshots.before.source.sha256)&&!result.restorationChanges.length&&restore?.restored&&restore?.identityValid&&restore?.wasDisabled&&!snapshots.before.disabled&&snapshots.disabled.disabled&&!snapshots.restored.disabled;
    if(!stable)add('STYLE_DEPENDENCY_UNSTABLE');
    result.attribution=stable?'restored-match':'inconclusive';
    result.consumers=probe.consumers.map(c=>{
      const changedNodes=result.changes.filter(n=>n.consumers.includes(c.key)).map(n=>n.index),expectationMet=stable?(c.expect==='changed'?!!changedNodes.length:!changedNodes.length):null;
      if(expectationMet===false)add(c.expect==='changed'?'EXPECTED_STYLE_DEPENDENCY_NOT_OBSERVED':'PROTECTED_STYLE_CONSUMER_CHANGED',c.key);
      return {...c,changedNodes,expectationMet};
    });
    result.undeclaredChanges=result.changes.filter(n=>!n.consumers.length).map(n=>n.index);
    if(stable&&result.undeclaredChanges.length)add('UNDECLARED_STYLE_EFFECT',result.undeclaredChanges);
    if(stable&&!result.error&&result.checkpoints.length===3&&result.checkpoints.every(c=>c.screenshot))result.status='observed';
  }
  return result;
}
module.exports={configureDependencies,captureDependency,createProbe,compare};
