'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,error}=require('./common.cjs');
const {sha256}=require('./files.cjs');
const STATES=['default','hover','focus','reduced-motion'];
const SAMPLE_PROPERTIES=['opacity','transform','color','backgroundColor','backgroundImage','backgroundSize','backgroundPosition','backdropFilter','filter','visibility','display','animationName','animationDuration','animationDelay','animationPlayState','transitionProperty','transitionDuration'];
function selector(value){if(typeof value!=='string'||!value.trim()||value.length>500)throw error('INVALID_INPUT','需要长度不超过500的CSS选择器');return value;}
function configureMotion(probes=[]){
  if(!Array.isArray(probes)||probes.length>2)throw error('INVALID_INPUT','motion最多2个目标');
  const seen=new Set();
  return probes.map(p=>{
    keys(p,['key','selector','states','timesMs','expectMotion','textSelectors','styleSamples'],'motion');
    if(typeof p.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(p.key)||seen.has(p.key))throw error('INVALID_INPUT','motion key无效或重复');seen.add(p.key);
    selector(p.selector);
    const states=p.states||STATES,timesMs=p.timesMs||[0,250,750],textSelectors=p.textSelectors||[];
    if(!Array.isArray(states)||!states.length||states.length>4||new Set(states).size!==states.length||states.some(s=>!STATES.includes(s)))throw error('INVALID_INPUT','motion states无效');
    if(!Array.isArray(timesMs)||timesMs.length<2||timesMs.length>6||timesMs[0]!==0||timesMs.some((n,i)=>!Number.isInteger(n)||n<0||n>60000||(i>0&&n<=timesMs[i-1])))throw error('INVALID_INPUT','timesMs需2至6个递增时间点，首项0，最大60000');
    if(p.expectMotion!==undefined&&typeof p.expectMotion!=='boolean')throw error('INVALID_INPUT','expectMotion需要布尔值');
    if(!Array.isArray(textSelectors)||textSelectors.length>5)throw error('INVALID_INPUT','textSelectors最多5项');textSelectors.forEach(selector);
    const styleSamples=p.styleSamples||[],sampleKeys=new Set();
    if(!Array.isArray(styleSamples)||styleSamples.length>5)throw error('INVALID_INPUT','styleSamples最多5项');
    for(const sample of styleSamples){
      keys(sample,['key','selector','properties'],'styleSample');selector(sample.selector);
      if(typeof sample.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(sample.key)||sampleKeys.has(sample.key))throw error('INVALID_INPUT','styleSample key无效或重复');sampleKeys.add(sample.key);
      if(!Array.isArray(sample.properties)||!sample.properties.length||sample.properties.length>10||new Set(sample.properties).size!==sample.properties.length||sample.properties.some(p=>!SAMPLE_PROPERTIES.includes(p)))throw error('INVALID_INPUT','styleSample properties需1至10个已支持的计算样式属性');
    }
    return {...p,states,timesMs,textSelectors,styleSamples};
  });
}
function configureScopes(scopes=[]){
  if(!Array.isArray(scopes)||scopes.length>10)throw error('INVALID_INPUT','styleScopes最多10项');
  const seen=new Set();
  return scopes.map(s=>{
    keys(s,['key','root','selectors'],'styleScope');
    if(typeof s.key!=='string'||!s.key||s.key.length>80||seen.has(s.key))throw error('INVALID_INPUT','styleScope key无效或重复');seen.add(s.key);selector(s.root);
    if(!Array.isArray(s.selectors)||!s.selectors.length||s.selectors.length>10)throw error('INVALID_INPUT','styleScope selectors需要1至10项');s.selectors.forEach(selector);return s;
  });
}
// Explicit selector match sets only: this does not infer the origin of CSS rules.
function collectScopes(scopes){
  const label=e=>({tag:e.tagName,id:e.id.slice(0,100),className:(e.getAttribute('class')||'').slice(0,150)});
  return scopes.map(s=>{
    try{
      const roots=document.querySelectorAll(s.root);
      if(roots.length!==1)return {key:s.key,error:'SCOPE_ROOT_NOT_UNIQUE',count:roots.length};
      return {key:s.key,root:s.root,matches:s.selectors.map(selector=>{
        try{const nodes=document.querySelectorAll(selector),outside=[],samples=[];let outsideCount=0;
          for(let i=0;i<Math.min(nodes.length,5000);i++){const e=nodes[i];if(samples.length<5)samples.push(label(e));if(!roots[0].contains(e)){outsideCount++;if(outside.length<5)outside.push(label(e));}}
          return {selector,count:nodes.length,outsideCount,outside,samples,truncated:nodes.length>5000};
        }catch{return {selector,error:'INVALID_SELECTOR'};}
      })};
    }catch{return {key:s.key,error:'INVALID_SELECTOR'};}
  });
}
function collectFrame({selector,textSelectors,styleSamples=[]}){
  const nodes=document.querySelectorAll(selector);if(nodes.length!==1)throw Error('MOTION_TARGET_NOT_UNIQUE');
  const e=nodes[0],s=getComputedStyle(e),r=e.getBoundingClientRect();
  const rect={x:r.x,y:r.y,width:r.width,height:r.height};
  const animations=e.getAnimations({subtree:true});
  const sampledStyles=styleSamples.map(sample=>{
    try{
      const nodes=e.querySelectorAll(sample.selector);let truncated=nodes.length>20;
      const samples=Array.prototype.slice.call(nodes,0,20).map((node,index)=>{
        const style=getComputedStyle(node),r=node.getBoundingClientRect();
        const bounded=value=>{const s=String(value||'');if(s.length>2048)truncated=true;return s.slice(0,2048);};
        return {index,tag:node.tagName,id:bounded(node.id),className:bounded(node.getAttribute('class')),rect:{x:r.x,y:r.y,width:r.width,height:r.height},visible:node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width>0&&r.height>0,styles:Object.fromEntries(sample.properties.map(p=>[p,bounded(style[p])]))};
      });
      return {key:sample.key,selector:sample.selector,count:nodes.length,truncated,samples};
    }catch{return {key:sample.key,selector:sample.selector,error:'INVALID_SELECTOR'};}
  });
  const text=textSelectors.map(selector=>{
    try{const nodes=e.querySelectorAll(selector);return {selector,count:nodes.length,truncated:nodes.length>20,samples:Array.from(nodes).slice(0,20).map(node=>{
      const r=node.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
      return {text:(node.textContent||'').slice(0,200),visible:node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width>0&&r.height>0,centerInViewport:x>=0&&x<innerWidth&&y>=0&&y<innerHeight,centerUnobscured:!!hit&&(node===hit||node.contains(hit))};
    })};}catch{return {selector,error:'INVALID_SELECTOR'};}
  });
  return {atMs:performance.now(),rect,focused:document.activeElement===e,hovered:e.matches(':hover'),reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches,
    visible:e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width>0&&r.height>0,
    styles:Object.fromEntries(['opacity','transform','color','backgroundColor','filter','visibility','animationName','animationDuration','animationPlayState','transitionProperty','transitionDuration'].map(k=>[k,s[k]])),
    animations:animations.slice(0,100).map(a=>{const t=a.effect?.getComputedTiming();return {playState:a.playState,playbackRate:a.playbackRate,currentTime:typeof a.currentTime==='number'?a.currentTime:null,duration:typeof t?.duration==='number'?t.duration:null,iterations:t?.iterations===Infinity?'infinite':t?.iterations};}),truncated:animations.length>100||text.some(t=>t.truncated)||sampledStyles.some(s=>s.truncated),text,sampledStyles};
}
async function captureMotion(page,probe,state,dir,prefix,timeout,inspection){
  const result={key:probe.key,selector:probe.selector,state,status:'partial',frames:[],findings:[],visualAcceptance:'not-assessed'};
  const add=(code,detail)=>result.findings.push({code,...(detail===undefined?{}:{detail})});
  try{
    const target=page.locator(probe.selector);
    if(await target.count()!==1)throw error('MOTION_TARGET_NOT_UNIQUE','目标必须唯一');
    const viewport=await page.evaluate(()=>({width:innerWidth,scale:visualViewport?.scale||1}));
    if(Math.abs(viewport.scale-1)>0.01||viewport.width>page.viewportSize().width+2)throw error('MOTION_VIEWPORT_SCALED','整体缩放页面尚未适配局部截图坐标');
    await target.scrollIntoViewIfNeeded({timeout});
    // A fixed viewport clip keeps motion inside the target comparable across frames.
    const box=await target.boundingBox(),v=page.viewportSize();
    if(!box||box.width<=0||box.height<=0)throw error('MOTION_TARGET_NOT_VISIBLE','目标无可见区域');
    const x=Math.max(0,box.x),y=Math.max(0,box.y),right=Math.min(v.width,box.x+box.width),bottom=Math.min(v.height,box.y+box.height);
    if(right<=x||bottom<=y)throw error('MOTION_TARGET_NOT_VISIBLE','目标在视口外');
    result.clip={x,y,width:right-x,height:bottom-y};
    if(state==='hover')await target.hover({timeout});
    if(state==='focus'){await target.focus({timeout});if(!await target.evaluate(e=>document.activeElement===e))throw error('MOTION_TARGET_NOT_FOCUSABLE','目标不能获得焦点');}
    const started=Date.now();
    for(let i=0;i<probe.timesMs.length;i++){
      const delay=probe.timesMs[i]-(Date.now()-started);if(delay>0)await page.waitForTimeout(delay);
      const frame=await page.evaluate(collectFrame,{selector:probe.selector,textSelectors:probe.textSelectors,styleSamples:probe.styleSamples||[]});
      if(inspection)frame.svg=await page.evaluate(inspection.collect,inspection.input);
      frame.requestedMs=probe.timesMs[i];frame.elapsedMs=Date.now()-started;
      // Retain each observation so a later screenshot failure can report earlier frames.
      result.frames.push(frame);
      const bytes=await page.screenshot({clip:result.clip,animations:'allow',caret:'hide',timeout});
      const file=prefix+'-frame-'+i+'.png';fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});frame.screenshot={file,sha256:sha256(bytes)};
      frame.screenshotFinishedMs=Date.now()-started;
      const r=frame.rect,c=result.clip;
      if(r.x<c.x-1||r.y<c.y-1||r.x+r.width>c.x+c.width+1||r.y+r.height>c.y+c.height+1)add('MOTION_TARGET_OUTSIDE_CLIP',i);
      if(!frame.visible)add('MOTION_TARGET_HIDDEN',i);
      if(state==='hover'&&!frame.hovered)add('HOVER_NOT_RETAINED',i);
      if(state==='focus'&&!frame.focused)add('FOCUS_NOT_RETAINED',i);
      for(const text of frame.text){
        if(text.error||!text.count)add('MOTION_TEXT_MISSING',text.selector);
        if(text.samples?.some(t=>!t.visible||t.centerInViewport&&!t.centerUnobscured))add('MOTION_TEXT_OBSCURED_SAMPLE',text.selector);
      }
      for(const sample of frame.sampledStyles||[])if(sample.error||!sample.count)add('MOTION_STYLE_SAMPLE_UNRESOLVED',sample.key);
    }
    result.imageChanged=new Set(result.frames.map(f=>f.screenshot.sha256)).size>1;
    result.computedChanged=new Set(result.frames.map(f=>JSON.stringify({rect:f.rect,styles:f.styles}))).size>1;
    result.sampledStylesChanged=new Set(result.frames.map(f=>JSON.stringify(f.sampledStyles||[]))).size>1;
    result.sampledStylesIdentity='selector-order-only; not stable DOM or business identity';
    result.timelineAdvanced=result.frames.some((f,i)=>i&&f.animations.some((a,j)=>a.currentTime!==result.frames[0].animations[j]?.currentTime));
    if(state==='default'&&probe.expectMotion&&!result.imageChanged&&!result.computedChanged&&!result.sampledStylesChanged)add('MOTION_CHANGE_NOT_OBSERVED');
    if(state==='reduced-motion'&&result.frames.some(f=>f.animations.some(a=>a.playState==='running'&&a.playbackRate!==0&&a.duration>0)))add('REDUCED_MOTION_ANIMATION_ACTIVE');
    result.status=result.frames.some(f=>f.truncated||f.text.some(t=>t.error)||(f.sampledStyles||[]).some(s=>s.error||!s.count))?'partial':'observed';
  }catch(e){result.error={code:e.code||'MOTION_CAPTURE_FAILED',message:'动态取证未完成；已有帧保留'};add(result.error.code);}
  return result;
}
module.exports={configureMotion,configureScopes,collectScopes,collectFrame,captureMotion};
