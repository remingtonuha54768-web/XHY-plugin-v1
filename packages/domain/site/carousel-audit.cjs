'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,error}=require('./common.cjs');
const {sha256}=require('./files.cjs');
function selector(v){if(typeof v!=='string'||!v.trim()||v.length>500)throw error('INVALID_INPUT','carousel需要明确CSS选择器');}
function configureCarousels(probes=[]){
  if(!Array.isArray(probes)||probes.length>2)throw error('INVALID_INPUT','carousels最多2个目标');
  const seen=new Set();
  return probes.map(p=>{
    keys(p,['key','selector','itemSelector','identityAttribute','identityLinks','expectedIds','cloneSelector','timesMs','expectAutoChange','controls'],'carousel');
    if(typeof p.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(p.key)||seen.has(p.key))throw error('INVALID_INPUT','carousel key无效或重复');seen.add(p.key);
    selector(p.selector);selector(p.itemSelector);if(p.cloneSelector!==undefined)selector(p.cloneSelector);
    if(p.identityLinks===undefined){if(typeof p.identityAttribute!=='string'||!/^data-[a-z][a-z0-9-]{0,70}$/.test(p.identityAttribute))throw error('INVALID_INPUT','identityAttribute需要明确data-*业务标识属性');}
    else{
      if(p.identityAttribute!==undefined)throw error('INVALID_INPUT','业务身份只能指定一种来源');
      keys(p.identityLinks,['selector','entries'],'identityLinks');selector(p.identityLinks.selector);
      if(!Array.isArray(p.identityLinks.entries)||!p.identityLinks.entries.length||p.identityLinks.entries.length>100)throw error('INVALID_INPUT','identityLinks需要1至100个明确URL与ID映射');
      const urls=new Set(),ids=new Set();for(const e of p.identityLinks.entries){keys(e,['url','id'],'identity link');let u;try{u=new URL(e.url);}catch{throw error('INVALID_INPUT','identity link需要完整URL');}
        if(typeof e.url!=='string'||u.href!==e.url||!['http:','https:'].includes(u.protocol)||u.username||u.password||urls.has(e.url)||typeof e.id!=='string'||!e.id.trim()||e.id.length>200||ids.has(e.id))throw error('INVALID_INPUT','identity link需要唯一公开URL与字符串ID');urls.add(e.url);ids.add(e.id);
      }
    }
    if(!Array.isArray(p.expectedIds)||!p.expectedIds.length||p.expectedIds.length>100||new Set(p.expectedIds).size!==p.expectedIds.length||p.expectedIds.some(v=>typeof v!=='string'||!v.trim()||v.length>200))throw error('INVALID_INPUT','expectedIds需要1至100个唯一字符串业务标识');
    if(p.identityLinks&&(p.identityLinks.entries.length!==p.expectedIds.length||p.identityLinks.entries.some(e=>!p.expectedIds.includes(e.id))))throw error('INVALID_INPUT','identityLinks必须与expectedIds精确对应');
    const timesMs=p.timesMs||[0,1000,2500],controls=p.controls||[];
    if(!Array.isArray(timesMs)||timesMs.length<2||timesMs.length>6||timesMs[0]!==0||timesMs.some((v,i)=>!Number.isInteger(v)||v<0||v>10000||i&&v<=timesMs[i-1]))throw error('INVALID_INPUT','轮播timesMs需2至6个递增时间点，首项0，最大10000');
    if(p.expectAutoChange!==undefined&&typeof p.expectAutoChange!=='boolean')throw error('INVALID_INPUT','expectAutoChange需要布尔值');
    if(!Array.isArray(controls)||controls.length>6)throw error('INVALID_INPUT','controls最多6项');
    const controlKeys=new Set();for(const c of controls){keys(c,['key','selector','action','waitMs'],'carousel control');selector(c.selector);if(typeof c.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(c.key)||controlKeys.has(c.key))throw error('INVALID_INPUT','control key无效或重复');controlKeys.add(c.key);
      if(c.action!==undefined&&!['click','press-enter'].includes(c.action))throw error('INVALID_INPUT','control action需要click或press-enter');
      if(c.waitMs!==undefined&&(!c.action||!Number.isInteger(c.waitMs)||c.waitMs<0||c.waitMs>2000))throw error('INVALID_INPUT','control waitMs需0至2000且有明确action');
    }
    return {...p,timesMs,controls};
  });
}
// Scoped DOM identities are evidence supplied by the caller, not backend inventory.
function collectCarousel(p){
  const roots=document.querySelectorAll(p.selector);if(roots.length!==1)throw Error('CAROUSEL_ROOT_NOT_UNIQUE');
  const root=roots[0],rr=root.getBoundingClientRect(),rect=r=>({x:r.x,y:r.y,width:r.width,height:r.height});
  const intersects=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top);
  const viewport={left:0,top:0,right:innerWidth,bottom:innerHeight};
  const visible=e=>{const r=e.getBoundingClientRect();return e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width>0&&r.height>0&&intersects(r,rr)&&intersects(r,viewport);};
  const nodes=root.querySelectorAll(p.itemSelector);if(p.cloneSelector)root.querySelectorAll(p.cloneSelector); // Validate even an empty item set.
  let truncated=nodes.length>200;
  const items=Array.from(nodes).slice(0,200).map((e,index)=>{
    let raw,identityUrl=null;
    if(p.identityLinks){const links=e.matches(p.identityLinks.selector)?[e]:e.querySelectorAll(p.identityLinks.selector);if(links.length===1&&links[0].tagName==='A'){identityUrl=links[0].href;raw=p.identityLinks.entries.find(r=>r.url===identityUrl)?.id;}}
    else raw=e.getAttribute(p.identityAttribute);
    const valid=typeof raw==='string'&&!!raw.trim()&&raw.length<=200;
    const nearest=p.cloneSelector?e.closest(p.cloneSelector):null,clone=!!nearest&&root.contains(nearest);
    const images=e.matches('img')?[e]:Array.from(e.querySelectorAll('img'));
    if(images.length>20)truncated=true;
    return {index,id:valid?raw:null,identityUrl,identityValid:valid,clone,cloneHint:!!e.closest('.swiper-slide-duplicate,.slick-cloned'),visible:visible(e),rect:rect(e.getBoundingClientRect()),images:images.slice(0,20).map(img=>{
      const src=img.currentSrc||img.src;if(src.length>2048)truncated=true;
      return {src:src.slice(0,2048),visible:visible(img),complete:img.complete,naturalWidth:img.naturalWidth,naturalHeight:img.naturalHeight,rect:rect(img.getBoundingClientRect())};
    })};
  });
  const controls=p.controls.map(c=>{
    try{const nodes=root.querySelectorAll(c.selector);if(nodes.length!==1)return {...c,count:nodes.length,behavior:'not-tested'};
      const e=nodes[0],r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      return {...c,count:1,tag:e.tagName,role:e.getAttribute('role'),text:(e.textContent||'').slice(0,200),label:(e.getAttribute('aria-label')||'').slice(0,200),visible:visible(e),disabled:e.matches(':disabled')||e.getAttribute('aria-disabled')==='true',tabIndex:e.tabIndex,centerUnobscured:!!hit&&(hit===e||e.contains(hit)),rect:rect(r),behavior:'not-tested'};
    }catch{return {...c,error:'INVALID_SELECTOR',behavior:'not-tested'};}
  });
  const originals=items.filter(i=>!i.clone&&i.identityValid),ids=[...new Set(originals.map(i=>i.id))].sort();
  const allIds=new Set(items.filter(i=>i.identityValid).map(i=>i.id));
  return {atMs:performance.now(),rect:rect(rr),rootVisible:visible(root),domItemCount:nodes.length,cloneCount:items.filter(i=>i.clone).length,ids,
    missingExpectedIds:p.expectedIds.filter(id=>!ids.includes(id)),unexpectedIds:[...allIds].filter(id=>!p.expectedIds.includes(id)),
    duplicateOriginalIds:ids.filter(id=>originals.filter(i=>i.id===id).length>1),orphanCloneIds:[...new Set(items.filter(i=>i.clone&&i.identityValid&&!ids.includes(i.id)).map(i=>i.id))],
    visibleIds:[...new Set(items.filter(i=>i.visible&&i.identityValid).map(i=>i.id))].sort(),
    visibleImageIds:[...new Set(items.filter(i=>i.identityValid&&i.visible&&i.images.some(img=>img.visible&&img.complete&&img.naturalWidth>0)).map(i=>i.id))].sort(),items,controls,truncated};
}
async function captureCarousel(page,probe,dir,prefix,timeout,beginInteraction){
  const result={key:probe.key,selector:probe.selector,status:'partial',frames:[],findings:[],autoChange:'inconclusive',controlsBehavior:'not-tested',visualAcceptance:'not-assessed'};
  const add=(code,frame,detail)=>result.findings.push({code,...(frame===undefined?{}:{frame}),...(detail===undefined?{}:{detail})});
  try{
    const target=page.locator(probe.selector);if(await target.count()!==1)throw error('CAROUSEL_ROOT_NOT_UNIQUE','轮播目标必须唯一');
    const viewport=await page.evaluate(()=>({width:innerWidth,scale:visualViewport?.scale||1}));
    if(Math.abs(viewport.scale-1)>0.01||viewport.width>page.viewportSize().width+2)throw error('CAROUSEL_VIEWPORT_SCALED','缩放视口未适配');
    await target.scrollIntoViewIfNeeded({timeout});
    const b=await target.boundingBox(),v=page.viewportSize();if(!b)throw error('CAROUSEL_ROOT_NOT_VISIBLE','轮播目标不可见');
    const x=Math.max(0,b.x),y=Math.max(0,b.y),right=Math.min(v.width,b.x+b.width),bottom=Math.min(v.height,b.y+b.height);
    if(right<=x||bottom<=y)throw error('CAROUSEL_ROOT_NOT_VISIBLE','轮播目标无可见区域');result.clip={x,y,width:right-x,height:bottom-y};
    const started=Date.now();let incomplete=false;
    for(let i=0;i<probe.timesMs.length;i++){
      const delay=probe.timesMs[i]-(Date.now()-started);if(delay>0)await page.waitForTimeout(delay);
      const frame=await page.evaluate(collectCarousel,probe);frame.requestedMs=probe.timesMs[i];frame.elapsedMs=Date.now()-started;result.frames.push(frame);
      const bytes=await page.screenshot({clip:result.clip,animations:'allow',caret:'hide',timeout});
      const file=prefix+'-frame-'+i+'.png';fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});frame.screenshot={file,sha256:sha256(bytes)};frame.screenshotFinishedMs=Date.now()-started;
      const invalid=frame.items.filter(n=>!n.identityValid).length;
      if(invalid){add('CAROUSEL_IDENTITY_MISSING',i,invalid);incomplete=true;}
      if(frame.truncated){add('CAROUSEL_SAMPLE_TRUNCATED',i);incomplete=true;}
      if(frame.duplicateOriginalIds.length){add('CAROUSEL_ORIGINAL_ID_AMBIGUOUS',i,frame.duplicateOriginalIds);incomplete=true;}
      if(frame.orphanCloneIds.length){add('CAROUSEL_CLONE_WITHOUT_ORIGINAL',i,frame.orphanCloneIds);incomplete=true;}
      if(frame.missingExpectedIds.length)add('CAROUSEL_EXPECTED_ITEMS_MISSING',i,frame.missingExpectedIds);
      if(frame.unexpectedIds.length)add('CAROUSEL_UNEXPECTED_ITEMS',i,frame.unexpectedIds);
      if(!frame.rootVisible){add('CAROUSEL_ROOT_HIDDEN',i);incomplete=true;}
      if(!frame.visibleImageIds.length)add('CAROUSEL_VISIBLE_IMAGE_MISSING',i);
      if(frame.items.some(n=>n.images.some(img=>img.visible&&(!img.complete||!img.naturalWidth))))add('CAROUSEL_VISIBLE_IMAGE_NOT_DECODED',i);
      const r=frame.rect,c=result.clip;if(r.x<c.x-1||r.y<c.y-1||r.x+r.width>c.x+c.width+1||r.y+r.height>c.y+c.height+1){add('CAROUSEL_ROOT_OUTSIDE_CLIP',i);incomplete=true;}
      for(const control of frame.controls){
        if(control.error||control.count!==1){add('CAROUSEL_CONTROL_NOT_UNIQUE',i,control.key);incomplete=true;}
        else if(!control.visible||control.disabled||!control.centerUnobscured)add('CAROUSEL_CONTROL_UNAVAILABLE_SAMPLE',i,control.key);
      }
    }
    result.inventoryMatched=result.frames.every(f=>!f.truncated&&f.items.every(i=>i.identityValid)&&!f.missingExpectedIds.length&&!f.unexpectedIds.length&&!f.duplicateOriginalIds.length&&!f.orphanCloneIds.length);
    result.imageChanged=new Set(result.frames.map(f=>f.screenshot.sha256)).size>1;
    result.visibleImageIdsChanged=new Set(result.frames.map(f=>JSON.stringify(f.visibleImageIds))).size>1;
    const comparable=!incomplete&&result.inventoryMatched&&result.frames.every(f=>f.visibleImageIds.length>0&&!f.items.some(n=>n.images.some(img=>img.visible&&(!img.complete||!img.naturalWidth))));
    result.autoChange=comparable?(result.visibleImageIdsChanged?'observed':'not-observed'):'inconclusive';
    if(probe.expectAutoChange&&result.autoChange==='not-observed')add('CAROUSEL_AUTO_CHANGE_NOT_OBSERVED');
    if(probe.expectAutoChange===false&&result.autoChange==='observed')add('CAROUSEL_UNEXPECTED_AUTO_CHANGE');
    result.controlActions=[];
    for(const control of probe.controls.filter(c=>c.action)){
      const action={key:control.key,action:control.action,status:'inconclusive',causality:'before/after observation; concurrent autoplay is not isolated'};result.controlActions.push(action);
      try{
        if(!beginInteraction)throw error('CAROUSEL_INTERACTION_GUARD_REQUIRED','显式交互需要网络拦截');
        beginInteraction();
        const before=await page.evaluate(collectCarousel,probe),meta=before.controls.find(c=>c.key===control.key);
        if(!meta||meta.count!==1||!meta.visible||meta.disabled||!meta.centerUnobscured||!(meta.tag==='BUTTON'||meta.role==='button')||meta.tag==='A')throw error('CAROUSEL_CONTROL_UNAVAILABLE','控件须为可见按钮');
        action.before=before;
        const save=async(label,frame)=>{const bytes=await page.screenshot({clip:result.clip,animations:'allow',caret:'hide',timeout});const file=prefix+'-control-'+control.key+'-'+label+'.png';fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});frame.screenshot={file,sha256:sha256(bytes)};};
        await save('before',before);
        const button=target.locator(control.selector),url=page.url();
        if(control.action==='click')await button.click({timeout});else await button.press('Enter',{timeout});
        await page.waitForTimeout(control.waitMs===undefined?300:control.waitMs);
        if(page.url()!==url)throw error('CAROUSEL_CONTROL_NAVIGATED','控件离开当前URL');
        const after=await page.evaluate(collectCarousel,probe);action.after=after;await save('after',after);
        const complete=f=>!f.truncated&&f.items.every(i=>i.identityValid)&&!f.missingExpectedIds.length&&!f.unexpectedIds.length&&!f.duplicateOriginalIds.length&&!f.orphanCloneIds.length&&f.visibleImageIds.length&&!f.items.some(n=>n.images.some(i=>i.visible&&(!i.complete||!i.naturalWidth)));
        if(!complete(before)||!complete(after))throw error('CAROUSEL_CONTROL_INCOMPLETE_IMAGES','切换图像或身份不完整');
        action.status=JSON.stringify(before.visibleImageIds)!==JSON.stringify(after.visibleImageIds)?'visible-items-changed':'no-visible-item-change';
        if(action.status==='no-visible-item-change')add('CAROUSEL_CONTROL_NO_CHANGE',undefined,control.key);
      }catch(e){action.error=e.code||'CAROUSEL_CONTROL_FAILED';add(action.error,undefined,control.key);incomplete=true;}
    }
    if(result.controlActions.length)result.controlsBehavior=result.controlActions.some(a=>a.status==='inconclusive')?'inconclusive':'sampled-before-after';
    result.status=incomplete?'partial':'observed';
  }catch(e){result.error={code:e.code||'CAROUSEL_CAPTURE_FAILED',message:'轮播取证未完成；已有帧保留'};add(result.error.code);}
  return result;
}
module.exports={configureCarousels,collectCarousel,captureCarousel};
