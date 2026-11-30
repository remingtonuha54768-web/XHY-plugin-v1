'use strict';
const {keys,integer,error,hash}=require('./common.cjs');
const {sha256}=require('./files.cjs');
const {configureMotion,captureMotion}=require('./motion-audit.cjs');
const MODES=['inline-static','css-animation','smil','image'];
function configureSvg(probes=[]){
  if(!Array.isArray(probes)||probes.length>4)throw error('INVALID_INPUT','svg最多4个目标');
  const seen=new Set();
  return probes.map(p=>{
    keys(p,['key','selector','mode','states','timesMs','maxElements'],'svg');
    if(!MODES.includes(p.mode)||seen.has(p.key))throw error('INVALID_INPUT','SVG mode无效或key重复');seen.add(p.key);
    const states=p.states===undefined?['default','reduced-motion']:p.states;
    if(!Array.isArray(states)||!states.length||states.some(s=>!['default','reduced-motion'].includes(s)))throw error('INVALID_INPUT','SVG states仅支持default/reduced-motion');
    if(p.timesMs!==undefined&&!Array.isArray(p.timesMs))throw error('INVALID_INPUT','SVG timesMs需要数组');
    const timing=configureMotion([{key:p.key,selector:p.selector,states,timesMs:p.timesMs===undefined?(['image','inline-static'].includes(p.mode)?[0,150]:[0,250,750]):p.timesMs}])[0];
    return {...timing,mode:p.mode,maxElements:integer(p.maxElements,200,500,'maxElements')};
  });
}
function collectSvg({selector,mode,maxElements}){
  let matches;try{matches=document.querySelectorAll(selector);}catch{return {error:'SVG_INVALID_SELECTOR'};}
  if(matches.length!==1)return {error:'SVG_TARGET_NOT_UNIQUE'};
  const root=matches[0],ns='http://www.w3.org/2000/svg';
  if(mode==='image'){
    if(root.tagName!=='IMG')return {error:'SVG_IMAGE_TARGET_NOT_IMG'};
    const src=root.currentSrc||root.src;
    return {kind:'image',src:src.length<=4096?src:null,sourceTooLong:src.length>4096,complete:root.complete,naturalWidth:root.naturalWidth,naturalHeight:root.naturalHeight,mechanisms:'not-inspected-inside-image'};
  }
  if(root.namespaceURI!==ns||root.localName!=='svg')return {error:'SVG_TARGET_NOT_SVG'};
  const all=[root,...root.querySelectorAll('*')];
  if(all.length>maxElements)return {error:'SVG_ELEMENT_BUDGET',count:all.length};
  const idNodes=document.querySelectorAll('[id]'),ids=new Map(),idBudget=idNodes.length>5000;
  for(let i=0;i<Math.min(idNodes.length,5000);i++){const e=idNodes[i];if(!ids.has(e.id))ids.set(e.id,[]);ids.get(e.id).push(e);}
  let truncated=false;
  const short=value=>{const s=String(value||'');if(s.length>500)truncated=true;return s.slice(0,500);};
  const matrix=m=>m?{a:m.a,b:m.b,c:m.c,d:m.d,e:m.e,f:m.f}:null;
  const refs=[],duplicates=[],smil=[];
  function reference(node,attribute,raw){
    if(refs.length>=200){truncated=true;return;}
    let url;try{url=new URL(raw,document.baseURI);}catch{refs.push({node,attribute,value:short(raw),status:'unparsed'});return;}
    const current=new URL(location.href);current.hash='';const base=new URL(url);base.hash='';
    if(base.href!==current.href||!url.hash){refs.push({node,attribute,value:short(raw),status:'external-not-followed'});return;}
    let id;try{id=decodeURIComponent(url.hash.slice(1));}catch{id=url.hash.slice(1);}
    const found=ids.get(id)||[];
    refs.push({node,attribute,value:short(raw),id:short(id),count:found.length,status:idBudget?'document-budget-incomplete':!found.length?'missing':found.length>1?'ambiguous':root.contains(found[0])?'resolved-inside':'resolved-outside'});
  }
  const samples=all.map((e,index)=>{
    if(e.id&&(ids.get(e.id)||[]).length>1)duplicates.push({node:index,id:short(e.id),count:ids.get(e.id).length});
    const s=getComputedStyle(e),r=e.getBoundingClientRect(),animated={};
    for(const name of ['x','y','cx','cy','r','rx','ry','width','height','x1','x2','y1','y2','pathLength']){
      try{const v=e[name]?.animVal?.value;if(typeof v==='number'&&Number.isFinite(v))animated[name]=v;}catch{}
    }
    const href=e.getAttribute('href')||e.getAttributeNS('http://www.w3.org/1999/xlink','href');if(href)reference(index,'href',href);
    for(const property of ['fill','stroke','filter','clip-path','mask','marker-start','marker-mid','marker-end']){
      const value=s.getPropertyValue(property);for(const m of value.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g))reference(index,property,m[1].trim());
    }
    if(e.namespaceURI===ns&&['animate','animateTransform','animateMotion','set'].includes(e.localName)){
      let start=null,duration=null;try{start=e.getStartTime();if(!Number.isFinite(start))start=null;}catch{}try{duration=e.getSimpleDuration();if(!Number.isFinite(duration))duration=null;}catch{}
      smil.push({node:index,type:e.localName,attributeName:short(e.getAttribute('attributeName')),begin:short(e.getAttribute('begin')),durationAttribute:short(e.getAttribute('dur')),startTime:start,duration,targetIndex:all.indexOf(e.targetElement)});
    }
    let ctm=null;try{ctm=matrix(e.getScreenCTM?.());}catch{}
    return {index,tag:e.localName,id:short(e.id),rect:{x:r.x,y:r.y,width:r.width,height:r.height},animated,ctm,styles:Object.fromEntries(['fill','stroke','opacity','transform','visibility','display','animation-name'].map(p=>[p,short(s.getPropertyValue(p))]))};
  });
  const animations=root.getAnimations({subtree:true});
  const css=animations.filter(a=>typeof CSSAnimation!=='undefined'&&a instanceof CSSAnimation),other=animations.filter(a=>!(typeof CSSAnimation!=='undefined'&&a instanceof CSSAnimation));
  let svgTime=null;try{svgTime=root.getCurrentTime();}catch{}
  return {kind:'inline',nodeCount:all.length,viewBox:short(root.getAttribute('viewBox')),svgTime,samples,references:refs,duplicateIds:duplicates,smil,
    cssAnimations:css.slice(0,100).map(a=>({name:short(a.animationName),playState:a.playState,currentTime:typeof a.currentTime==='number'?a.currentTime:null})),otherAnimationCount:other.length,
    truncated:truncated||idBudget||css.length>100,documentIdBudgetExceeded:idBudget};
}

// Passive evidence from the already-fetched image response. Never refetch an image.
async function imageResponse(response,url){
  const headers=response.headers(),length=headers['content-length'];
  const record={url,status:response.status(),contentType:headers['content-type']||null};
  if(!/^\d+$/.test(length||'')||Number(length)>2*1024*1024)return {...record,error:'SVG_IMAGE_BODY_BUDGET_OR_LENGTH_UNKNOWN'};
  try{const bytes=await response.body();if(bytes.length>2*1024*1024)return {...record,error:'SVG_IMAGE_BODY_BUDGET'};return {...record,bytes:bytes.length,sha256:sha256(bytes),text:bytes.toString('utf8')};}
  catch{return {...record,error:'SVG_IMAGE_BODY_UNAVAILABLE'};}
}
function rememberImageResponse(resources,url,record){
  const previous=resources.records.get(url);
  if(!previous){resources.records.set(url,record);return;}
  if(previous.sha256&&previous.sha256===record.sha256&&previous.status===record.status&&!previous.error&&!record.error)return;
  const revisions=[...(previous.revisions||[{status:previous.status,sha256:previous.sha256||null,error:previous.error||null}]),{status:record.status,sha256:record.sha256||null,error:record.error||null}].slice(0,4);
  resources.records.set(url,{url,error:'SVG_IMAGE_RESPONSE_CHANGED',revisions});
}
function parseImageSource(text){
  // Detached XML document: do not insert it into the page or execute its scripts.
  const doc=new DOMParser().parseFromString(text,'image/svg+xml');
  return {svg:doc.documentElement?.localName==='svg'&&doc.documentElement?.namespaceURI==='http://www.w3.org/2000/svg'&&!doc.querySelector('parsererror'),mechanisms:'not-executed-or-verified-from-source'};
}
async function captureSvg(page,probe,state,dir,prefix,timeout,resources={records:new Map(),exceeded:false}){
  const first=await page.evaluate(collectSvg,probe);
  if(first.error)return {key:probe.key,mode:probe.mode,state,status:'partial',frames:[],findings:[{code:first.error}],visualAcceptance:'not-assessed',uploadVerification:'not-performed'};
  const result=await captureMotion(page,probe,state,dir,prefix,timeout,{collect:collectSvg,input:probe});
  Object.assign(result,{mode:probe.mode,uploadVerification:'not-performed',mechanismAttribution:'not-isolated',visualAcceptance:'not-assessed'});
  const add=(code,detail)=>{if(!result.findings.some(f=>f.code===code&&JSON.stringify(f.detail)===JSON.stringify(detail)))result.findings.push({code,...(detail===undefined?{}:{detail})});};
  const frames=result.frames.map(f=>f.svg).filter(Boolean);
  for(const frame of frames){if(frame.error){result.status='partial';add(frame.error);}if(frame.truncated){result.status='partial';add('SVG_SAMPLE_TRUNCATED');}}
  const valid=frames.filter(f=>!f.error);
  if(!valid.length)return result;
  if(probe.mode==='image'){
    const src=valid[0]?.src;
    if(!src||!/^https?:\/\//.test(src)){result.status='partial';add('SVG_IMAGE_SOURCE_UNSUPPORTED');return result;}
    if(valid.some(f=>f.src!==src)){result.status='partial';add('SVG_IMAGE_SOURCE_CHANGED');}
    if(valid.some(f=>!f.complete||!f.naturalWidth||!f.naturalHeight))add('SVG_IMAGE_NOT_DECODED');
    const sourceUrl=new URL(src);sourceUrl.hash='';
    const source=resources.records.get(sourceUrl.href);
    if(!source){result.status='partial';add(resources.exceeded?'SVG_IMAGE_RESPONSE_BUDGET':'SVG_IMAGE_RESPONSE_NOT_OBSERVED');}
    else{
      const {text,...metadata}=source;result.imageSource=metadata;
      if(source.error){result.status='partial';add(source.error);}
      else{
        const parsed=await page.evaluate(parseImageSource,text);result.imageSource.svgRootVerified=parsed.svg;
        if(!parsed.svg)add('SVG_IMAGE_NOT_SVG');
        if(source.status<200||source.status>=300)add('SVG_IMAGE_HTTP_ERROR',source.status);
      }
    }
    if(state==='reduced-motion'&&result.imageChanged)add('SVG_REDUCED_MOTION_CHANGED');
    return result;
  }
  result.cssAnimationObserved=valid.some(f=>f.cssAnimations.length>0);result.smilDeclared=valid.some(f=>f.smil.length>0);
  result.svgValuesChanged=new Set(valid.map(f=>hash(f.samples.map(n=>({index:n.index,rect:n.rect,animated:n.animated,ctm:n.ctm,styles:n.styles}))))).size>1;
  result.smilStarted=valid.some(f=>f.smil.some(a=>a.startTime!==null&&f.svgTime>=a.startTime));
  for(const frame of valid){
    if(frame.duplicateIds.length)add('SVG_ID_COLLISION',frame.duplicateIds);
    for(const ref of frame.references)if(['missing','ambiguous','resolved-outside'].includes(ref.status))add(ref.status==='missing'?'SVG_REFERENCE_MISSING':ref.status==='ambiguous'?'SVG_REFERENCE_AMBIGUOUS':'SVG_REFERENCE_OUTSIDE_TARGET',{id:ref.id,attribute:ref.attribute});
  }
  if(probe.mode==='inline-static'&&(result.cssAnimationObserved||result.smilDeclared||valid.some(f=>f.otherAnimationCount)))add('SVG_STATIC_HAS_ANIMATION');
  if(state==='default'){
    if(probe.mode==='css-animation'&&!result.cssAnimationObserved)add('SVG_CSS_ANIMATION_NOT_OBSERVED');
    if(probe.mode==='smil'&&!result.smilDeclared)add('SVG_SMIL_NOT_DECLARED');
    if(probe.mode==='smil'&&result.smilDeclared&&!result.smilStarted)add('SVG_SMIL_NOT_STARTED');
    if(['css-animation','smil'].includes(probe.mode)&&!result.svgValuesChanged&&!result.imageChanged)add('SVG_CHANGE_NOT_OBSERVED');
  }else if(result.svgValuesChanged||result.imageChanged)add('SVG_REDUCED_MOTION_CHANGED');
  return result;
}
module.exports={configureSvg,collectSvg,captureSvg,imageResponse,rememberImageResponse,parseImageSource};
