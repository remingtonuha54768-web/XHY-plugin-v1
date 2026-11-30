'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,id,integer,error,hash}=require('./common.cjs');
const {validate}=require('./snapshot.cjs');
const {safeDirectory,writeNew}=require('../../core/runs/storage.cjs');
const {sha256}=require('./files.cjs');
const {configureMotion,configureScopes,collectScopes,captureMotion}=require('./motion-audit.cjs');
const {configureDependencies,captureDependency}=require('./style-dependency.cjs');
const {configureSvg,captureSvg,imageResponse,rememberImageResponse}=require('./svg-audit.cjs');
const {configureLinks,inspectLinks,landingEntry,finalizeLink}=require('./link-audit.cjs');
const {configureCarousels,captureCarousel}=require('./carousel-audit.cjs');
const {configureInventory,collectInventory}=require('./style-inventory.cjs');
const resourcePolicy=require('./public-resource-policy.cjs');

function protectedPath(url) {
  let pathname;try{pathname=decodeURIComponent(new URL(url).pathname);}catch{return true;}
  return /\/(admin|resource|mms)(\/|$)/i.test(pathname);
}
function configure(input,snapshot) {
  keys(input,['target','identity','pages','options'],'input');
  keys(input.target,['shId','siteId'],'target');keys(input.identity,['branchId','adminId'],'identity');
  const target={shId:id(input.target.shId),siteId:id(input.target.siteId)};
  const identity={branchId:id(input.identity.branchId),adminId:id(input.identity.adminId)};
  validate(snapshot,target,identity,{modules:true,categories:false,slides:false});
  const hosts=new Set(['tencent.xiehuiyi.com']);
  // An unconfigured domain such as "1" is not a host binding.
  if(typeof snapshot.site.domain==='string'&&snapshot.site.domain.includes('.')){
    try {const domain=new URL(snapshot.site.domain.includes('://')?snapshot.site.domain:'https://'+snapshot.site.domain);if(!domain.username&&!domain.password)hosts.add(domain.host);}catch{}
  }
  function validateUrl(value,preserveHash=false){
    let url;try{url=new URL(value);}catch{throw error('INVALID_INPUT','页面URL无效');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password||!hosts.has(url.host)||protectedPath(url.href))throw error('SCOPE_MISMATCH','只支持已绑定官网的公开页面');
    const siteIds=url.searchParams.getAll('siteId');
    if(siteIds.length>1||(siteIds.length===1&&siteIds[0]!==target.siteId)||(!siteIds.length&&url.host==='tencent.xiehuiyi.com'))throw error('SCOPE_MISMATCH','页面siteId不匹配');
    if(!preserveHash)url.hash='';return url.href;
  }
  if(!Array.isArray(input.pages)||input.pages.length<1||input.pages.length>3)throw error('INVALID_INPUT','pages需要1至3个明确页面');
  const seen=new Set();
  const pages=input.pages.map(p=>{
    keys(p,['key','kind','url','expectedText','checks','readySelector','motion','styleScopes','styleDependencies','styleInventory','svg','linkChecks','carousels'],'page');
    if(p.readySelector!==undefined&&(typeof p.readySelector!=='string'||!p.readySelector||p.readySelector.length>500))throw error('INVALID_INPUT','readySelector需要明确CSS选择器');
    if(typeof p.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(p.key)||seen.has(p.key))throw error('INVALID_INPUT','页面key不合法或重复');seen.add(p.key);
    if(!['home','category','article'].includes(p.kind)||typeof p.expectedText!=='string'||!p.expectedText.trim()||p.expectedText.length>300)throw error('INVALID_INPUT','需要页面类型及实际预期落地文字');
    const url=validateUrl(p.url,Array.isArray(p.linkChecks)&&p.linkChecks.length>0);
    if(!Array.isArray(p.checks)||p.checks.length>20)throw error('INVALID_INPUT','checks需要数组且最多20项');
    const checkKeys=new Set();
    for(const c of p.checks){
      keys(c,['key','selector','text'],'check');
      if(typeof c.key!=='string'||!c.key||c.key.length>80||checkKeys.has(c.key)||typeof c.selector!=='string'||!c.selector||c.selector.length>500||(c.text!==undefined&&(typeof c.text!=='string'||!c.text||c.text.length>300)))throw error('INVALID_INPUT','选择器检查不合法');
      checkKeys.add(c.key);
    }
    return {...p,url,styleInventory:configureInventory(p.styleInventory),motion:configureMotion(p.motion),styleScopes:configureScopes(p.styleScopes),styleDependencies:configureDependencies(p.styleDependencies),svg:configureSvg(p.svg),carousels:configureCarousels(p.carousels),linkChecks:configureLinks(p.linkChecks,value=>validateUrl(value,true))};
  });
  const o=input.options||{};keys(o,['widths','height','settleMs','timeoutMs','maxItems','maxRequests','excludedFrames','publicResources'],'options');
  const publicResources=resourcePolicy.configure(o.publicResources);
  const excludedFrames=o.excludedFrames===undefined?[]:o.excludedFrames,excludedUrls=new Set();
  if(!Array.isArray(excludedFrames)||excludedFrames.length>5)throw error('INVALID_INPUT','excludedFrames最多5个明确iframe地址');
  for(const item of excludedFrames){
    keys(item,['url','reason'],'excludedFrame');let url;try{url=new URL(item.url);}catch{throw error('INVALID_INPUT','排除iframe需要完整URL');}
    if(typeof item.url!=='string'||url.href!==item.url||url.hash||url.username||url.password||!['http:','https:'].includes(url.protocol)||protectedPath(url.href)||excludedUrls.has(url.href)||typeof item.reason!=='string'||!item.reason.trim()||item.reason.length>300)throw error('INVALID_INPUT','iframe排除需唯一公开精确URL和原因');
    excludedUrls.add(url.href);
  }
  const widths=o.widths||[1440,390];
  if(!Array.isArray(widths)||widths.length<1||widths.length>3||new Set(widths).size!==widths.length||widths.some(w=>!Number.isInteger(w)||w<320||w>2560))throw error('INVALID_INPUT','widths需要1至3个320至2560宽度');
  if(pages.reduce((n,p)=>n+1+p.linkChecks.length+p.carousels.length+p.styleDependencies.length+[...p.motion,...p.svg].reduce((n,m)=>n+m.states.length,0),0)*widths.length>36)throw error('INVALID_INPUT','含链接目标及其他状态的矩阵最多36个独立页面上下文，请拆分任务');
  const samplingWindowMs=pages.reduce((sum,p)=>sum+[...p.motion,...p.svg].reduce((n,m)=>n+m.states.length*m.timesMs.at(-1),0)+p.carousels.reduce((n,c)=>n+c.timesMs.at(-1)+c.controls.reduce((n,k)=>n+(k.action?(k.waitMs===undefined?300:k.waitMs):0),0),0),0)*widths.length;
  if(samplingWindowMs>180000)throw error('INVALID_INPUT','动态/SVG/轮播累计声明采样时长最多180000毫秒，请拆分矩阵');
  return {target,identity,pages,options:{widths,height:integer(o.height,900,1600,'height'),settleMs:integer(o.settleMs,1200,5000,'settleMs'),timeoutMs:integer(o.timeoutMs,15000,30000,'timeoutMs'),maxItems:integer(o.maxItems,150,300,'maxItems'),maxRequests:integer(o.maxRequests,400,800,'maxRequests'),excludedFrames,publicResources}};
}

// Runs in the browser's isolated world; no application state or credentials are read.
function collect({expectedText,checks,maxItems}) {
  const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
  const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'&&e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});};
  const short=s=>String(s||'').slice(0,600);
  const images=document.images,links=document.querySelectorAll('a[href]'),elements=document.querySelectorAll('*');
  const img=[];for(let i=0;i<Math.min(images.length,maxItems);i++){const e=images[i],r=rect(e);img.push({src:short(e.currentSrc||e.src),sourceAttribute:short(e.getAttribute('src')),loading:e.loading,alt:short(e.alt),complete:e.complete,naturalWidth:e.naturalWidth,naturalHeight:e.naturalHeight,visible:visible(e),inViewport:r.x<(visualViewport?.width||innerWidth)&&r.y<(visualViewport?.height||innerHeight)&&r.x+r.width>0&&r.y+r.height>0,rect:r,cloneHint:!!e.closest('.swiper-slide-duplicate,.slick-cloned')});}
  const anchors=[];for(let i=0;i<Math.min(links.length,maxItems);i++){const e=links[i];anchors.push({text:short(e.innerText),url:short(e.href),visible:visible(e),destinationVerified:false});}
  const results=checks.map(c=>{
    try{
      const nodes=document.querySelectorAll(c.selector);let visibleCount=0,textMatches=0;
      for(let i=0;i<Math.min(nodes.length,5000);i++){if(visible(nodes[i])){visibleCount++;if(c.text===undefined||nodes[i].innerText?.includes(c.text))textMatches++;}}
      return {...c,count:nodes.length,visibleCount,textMatches,truncated:nodes.length>5000,samples:Array.prototype.slice.call(nodes,0,5).map(e=>({tag:e.tagName,rect:rect(e),color:getComputedStyle(e).color,backgroundColor:getComputedStyle(e).backgroundColor,animationName:getComputedStyle(e).animationName}))};
    }catch{return {...c,error:'INVALID_SELECTOR'};}
  });
  const styled=[];for(let i=0;i<Math.min(elements.length,5000)&&styled.length<maxItems;i++){
    const e=elements[i],s=getComputedStyle(e);if(s.animationName!=='none')styled.push({tag:e.tagName,id:short(e.id),className:short(e.getAttribute('class')),name:s.animationName,duration:s.animationDuration,playState:s.animationPlayState,visible:visible(e)});
  }
  const animations=document.getAnimations();
  return {title:short(document.title),expectedTextFound:!!document.body?.innerText.includes(expectedText),viewport:{innerWidth,innerHeight,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,visualWidth:visualViewport?.width,scale:visualViewport?.scale,meta:document.querySelector('meta[name="viewport"]')?.content||null},checks:results,images:img,links:anchors,
    animation:{verification:'metadata-only',computed:styled,states:animations.slice(0,maxItems).map(a=>({playState:a.playState,currentTime:typeof a.currentTime==='number'?a.currentTime:null})),inlineSvgCount:document.querySelectorAll('svg').length,smilElementCount:document.querySelectorAll('svg animate,svg animateTransform,svg animateMotion,svg set').length},
    totals:{images:images.length,links:links.length,elements:elements.length,animations:animations.length},truncated:images.length>maxItems||links.length>maxItems||elements.length>5000||animations.length>maxItems||styled.length>=maxItems||results.some(c=>c.truncated)};
}
function findings(row) {
  const out=[];const add=(code,detail)=>out.push({code,...(detail===undefined?{}:{detail})});
  if(row.error)add('CAPTURE_FAILED');
  if(row.ready==='timeout-or-invalid-selector')add('READINESS_NOT_CONFIRMED');
  if(row.httpStatus<200||row.httpStatus>=400)add('HTTP_STATUS',row.httpStatus);
  if(row.blockedCount)add('REQUESTS_BLOCKED',row.blockedCount);
  if(row.failedCount)add('RESOURCE_REQUEST_FAILED',row.failedCount);
  if(row.badResponseCount)add('RESOURCE_HTTP_ERROR',row.badResponseCount);
  if(row.dom){
    const d=row.dom,v=d.viewport;
    if(!d.expectedTextFound)add('LANDING_TEXT_MISSING');
    if(v.scrollWidth>v.clientWidth+2)add('HORIZONTAL_OVERFLOW');
    if(row.width<=600&&(v.clientWidth>row.width+2||v.scale<0.95))add('NARROW_LAYOUT_SCALED');
    for(const c of d.checks)if(c.error||!c.visibleCount||!c.textMatches)add('REQUIRED_ELEMENT_MISSING',c.key);
    const broken=d.images.filter(i=>i.visible&&i.inViewport&&(!i.complete||!i.naturalWidth));if(broken.length)add('VIEWPORT_IMAGE_NOT_DECODED',broken.length);
    if(d.truncated)add('DOM_SAMPLE_TRUNCATED');
  }
  for(const scope of row.styleScopes||[]){
    if(scope.error)add('STYLE_SCOPE_NOT_RESOLVED',scope.key);
    for(const match of scope.matches||[]){
      if(match.error)add('STYLE_SELECTOR_INVALID',{key:scope.key,selector:match.selector});
      if(match.count===0)add('STYLE_SELECTOR_NO_MATCH',{key:scope.key,selector:match.selector});
      if(match.truncated)add('STYLE_SCOPE_TRUNCATED',scope.key);
      if(match.outsideCount)add('STYLE_SELECTOR_OUTSIDE_SCOPE',{key:scope.key,selector:match.selector,outsideCount:match.outsideCount});
    }
  }
  if(row.motion)out.push(...row.motion.findings);
  if(row.styleDependency)out.push(...row.styleDependency.findings);
  if(row.svg)out.push(...row.svg.findings);
  if(row.carousel)out.push(...row.carousel.findings);
  if(row.styleInventory){out.push(...row.styleInventory.findings);if(row.styleInventory.candidates.length)add('STYLE_NAME_OVERLAP_CANDIDATES',row.styleInventory.candidates.length);}
  for(const link of row.linkChecks||[])out.push(...link.findings.map(f=>({...f,linkKey:link.key})));
  if(row.linkVerification)out.push(...row.linkVerification.findings);
  return out;
}
async function audit(input,snapshot,outDir,deps={}) {
  const config=configure(input,snapshot),dir=safeDirectory(outDir,true);
  const extended=config.pages.some(p=>p.motion.length||p.styleScopes.length||p.styleDependencies.length||p.styleInventory||p.svg.length||p.carousels.length);
  const withLinks=config.pages.some(p=>p.linkChecks.length);
  const report={schemaVersion:withLinks?'site-page-audit/v3':extended?'site-page-audit/v2':'site-page-audit/v1',status:'running',checkedAt:new Date().toISOString(),target:config.target,identity:config.identity,snapshotDigest:snapshot.snapshotDigest,inputHash:hash(input),sourceSha256:sha256(fs.readFileSync(__filename)),motionSourceSha256:sha256(fs.readFileSync(path.join(__dirname,'motion-audit.cjs'))),lockSha256:sha256(fs.readFileSync(path.resolve(__dirname,'../../../package-lock.json'))),options:config.options,
    scope:{authenticated:false,screenshot:'initial-viewport',snapshotProvesLivePageIdentity:false,links:'recorded-not-followed',motion:'metadata-only',visualAcceptance:'not-assessed',requests:'GET/HEAD public pages only; service workers, websockets, redirects, other methods and protected paths blocked'},pages:[]};
  if(extended)Object.assign(report.scope,{motion:config.pages.some(p=>p.motion.length)?'explicit-target-frames-and-states':'metadata-only',screenshot:'initial-viewport plus fixed target clips; motion targets may be scrolled into view',styles:'explicit selector match sets, not full CSS isolation proof',interaction:'hover/focus only; independent context per state; no clicks; hover unsupported on touch widths'});
  if(config.pages.some(p=>p.styleDependencies.length)){
    report.styleDependencySourceSha256=sha256(fs.readFileSync(path.join(__dirname,'style-dependency.cjs')));
    report.scope.styleDependencies='temporarily disable one explicit stylesheet in an isolated context; bounded root and properties; before/disabled/restored evidence, not persistent website edits';
  }
  if(config.pages.some(p=>p.svg.length)){
    report.svgSourceSha256=sha256(fs.readFileSync(path.join(__dirname,'svg-audit.cjs')));
    report.scope.svg='explicit inline-static/css-animation/SMIL/image probes; passive image response evidence; no upload verification or mechanism isolation';
  }
  if(config.pages.some(p=>p.carousels.length)){
    report.carouselSourceSha256=sha256(fs.readFileSync(path.join(__dirname,'carousel-audit.cjs')));
    report.scope.carousels='explicit DOM business identities, clone mapping and visible image sets; optional declared local button click/Enter with all new requests blocked; before/after changes do not isolate autoplay causality or prove backend inventory';
    report.scope.interaction='hover/focus and optional explicit carousel buttons; isolated scenarios; all new requests blocked from first carousel action; touch hover unsupported';
  }
  if(withLinks){
    report.linkSourceSha256=sha256(fs.readFileSync(path.join(__dirname,'link-audit.cjs')));
    report.scope.links='explicit unique visible anchor href must equal declared scoped URL; direct isolated target load and content check; no clicks, downloads, redirect following or recursive crawl';
  }
  writeNew(path.join(dir,'input.json'),input);
  if(config.pages.some(p=>p.styleInventory)){report.inventorySourceSha256=sha256(fs.readFileSync(path.join(__dirname,'style-inventory.cjs')));report.scope.styleInventory='bounded declared CSSOM providers and light DOM; overlap candidates require review; no automatic renaming; SVG IDs/references are in SVG probes';}
  report.scope.excludedFrames=config.options.excludedFrames;
  if(config.options.publicResources.length){report.scope.publicResources=config.options.publicResources;report.scope.interaction='explicit controls; only declared exact public image GETs allowed after interaction, each redirect hop revalidated; other requests blocked';}
  let browser;
  try{
    browser=await (deps.launch||(()=>require('patchright').chromium.launch({channel:'msedge',headless:true})))();
    report.browserVersion=browser.version();
    for(const sourceEntry of config.pages)for(const width of config.options.widths){
      const scenarios=[{},...sourceEntry.carousels.map(carousel=>({carousel})),...sourceEntry.motion.flatMap(probe=>probe.states.map(state=>({probe,state}))),...sourceEntry.styleDependencies.map(dependency=>({dependency})),...sourceEntry.svg.flatMap(svg=>svg.states.map(state=>({svg,state})))];
      for(const scenario of scenarios){
        const entry=scenario.link?landingEntry(sourceEntry,scenario.link):sourceEntry;
        const row={key:entry.key,kind:entry.kind,url:entry.url,width,height:config.options.height,status:'running',requests:0,excludedFrameCount:0,excludedFrames:[],blockedCount:0,failedCount:0,badResponseCount:0,blocked:[],failed:[],badResponses:[]};report.pages.push(row);
        const captureIndex=report.pages.length-1,networkUrl=new URL(entry.url);networkUrl.hash='';
        const currentUrlMatches=page=>scenario.link||sourceEntry.linkChecks.length?page.url()===entry.url:page.url().split('#')[0]===entry.url;
        if(scenario.link){row.linkKey=scenario.link.key;row.sourceCaptureIndex=scenario.sourceIndex;scenario.link.destinationCaptureIndex=captureIndex;}
        if(scenario.probe){row.motionKey=scenario.probe.key;row.state=scenario.state;}
        if(scenario.dependency)row.dependencyKey=scenario.dependency.key;
        if(scenario.carousel)row.carouselKey=scenario.carousel.key;
        if(scenario.svg){row.svgKey=scenario.svg.key;row.state=scenario.state;}
        const svgResources={records:new Map(),exceeded:false};
        if(scenario.state==='hover'&&width<=600){row.status='partial';row.motion={status:'unsupported',key:scenario.probe.key,state:'hover',frames:[],findings:[{code:'HOVER_UNAVAILABLE_ON_TOUCH'}]};row.findings=findings(row);continue;}
        const context=await browser.newContext({viewport:{width,height:row.height},isMobile:width<=600,hasTouch:width<=600,deviceScaleFactor:1,serviceWorkers:'block',acceptDownloads:false,reducedMotion:scenario.state==='reduced-motion'?'reduce':'no-preference'});
        try{
          const page=await context.newPage();page.setDefaultTimeout(config.options.timeoutMs);let interactionStarted=false;
          await context.routeWebSocket('**/*',socket=>{row.blockedCount++;if(row.blocked.length<30)row.blocked.push({reason:'WEBSOCKET'});socket.close();});
          await context.route('**/*',async route=>{
            const req=route.request();row.requests++;
            let reason;
            const url=new URL(req.url());url.hash='';
            const declaredResource=resourcePolicy.allowed(config.options.publicResources,url.href,req);
            if(interactionStarted&&!declaredResource){row.blockedCount++;if(row.blocked.length<30)row.blocked.push({url:url.href,method:req.method(),reason:'CONTROL_INTERACTION_NETWORK'});return route.abort();}
            const excluded=config.options.excludedFrames.find(f=>f.url===url.href);
            if(row.requests<=config.options.maxRequests&&excluded&&req.method()==='GET'&&req.isNavigationRequest()&&req.frame()!==page.mainFrame()){
              row.excludedFrameCount++;if(row.excludedFrames.length<30)row.excludedFrames.push({...excluded,disposition:'not-fetched; empty frame substituted for declared audit scope'});
              return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:'<!doctype html><html><head><title>Excluded from audit</title></head><body></body></html>'});
            }
            if(row.requests>config.options.maxRequests)reason='REQUEST_BUDGET';
            else if(!['GET','HEAD'].includes(req.method()))reason='METHOD';
            else if(!['http:','https:'].includes(url.protocol)||url.username||url.password||protectedPath(url.href))reason='PROTECTED_URL';
            else if(req.isNavigationRequest()&&(req.frame()!==page.mainFrame()||url.href!==networkUrl.href))reason='UNPLANNED_NAVIGATION';
            if(reason){row.blockedCount++;if(row.blocked.length<30)row.blocked.push({url:url.href,method:req.method(),reason});return route.abort();}
            // Browser routing sees only the first request of a redirect chain.
            // Fetch one hop explicitly so redirected GETs cannot escape these checks.
            let response;
            try{
              let resourceUrl=url.href,hops=0;
              for(;;){
                response=await route.fetch({maxRedirects:0,maxRetries:0,timeout:config.options.timeoutMs,...(declaredResource?{url:resourceUrl,headers:{accept:'image/*',cookie:'',authorization:'',referer:''}}:{})});
                if(declaredResource){row.publicResourceReads||=[];row.publicResourceReads.push({url:resourceUrl,method:'GET',resourceType:'image',afterInteraction:interactionStarted,status:response.status()});}
                if(!(response.status()>=300&&response.status()<400)||!declaredResource)break;
                let next;try{next=new URL(response.headers().location,resourceUrl).href;}catch{break;}
                if(++hops>5||++row.requests>config.options.maxRequests||!resourcePolicy.allowed(config.options.publicResources,next,req))break;
                await response.dispose();response=null;resourceUrl=next;
              }
              if(response.status()>=300&&response.status()<400){row.blockedCount++;if(row.blocked.length<30)row.blocked.push({url:url.href,method:req.method(),reason:'REDIRECT',status:response.status(),location:response.headers().location||null});return await route.abort();}
              if(declaredResource&&!/^image\//i.test(response.headers()['content-type']||'')){row.blockedCount++;row.blocked.push({url:resourceUrl,reason:'PUBLIC_RESOURCE_NOT_IMAGE'});return await route.abort();}
              if(scenario.svg?.mode==='image'&&req.resourceType()==='image'){
                if(svgResources.records.size<16||svgResources.records.has(url.href))rememberImageResponse(svgResources,url.href,await imageResponse(response,url.href));
                else svgResources.exceeded=true;
              }
              await route.fulfill({response});
            }catch{await route.abort().catch(()=>{});}
            finally{if(response)await response.dispose().catch(()=>{});}
          });
          page.on('requestfailed',r=>{row.failedCount++;if(row.failed.length<30)row.failed.push({url:r.url(),error:r.failure()?.errorText});});
          page.on('response',r=>{if(r.status()>=400){row.badResponseCount++;if(row.badResponses.length<30)row.badResponses.push({url:r.url(),status:r.status()});}});
          const response=await page.goto(entry.url,{waitUntil:'domcontentloaded',timeout:config.options.timeoutMs});row.httpStatus=response?.status()||0;
          if(entry.readySelector){
            try{await page.locator(entry.readySelector).first().waitFor({state:'visible',timeout:config.options.timeoutMs});row.ready='visible';}
            catch{row.ready='timeout-or-invalid-selector';}
          }
          await page.waitForTimeout(config.options.settleMs);
          row.actualUrl=page.url();if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','页面离开计划地址');
          row.dom=await page.evaluate(collect,{expectedText:entry.expectedText,checks:entry.checks,maxItems:config.options.maxItems});
          if(scenario.carousel){
            row.carousel=await captureCarousel(page,scenario.carousel,dir,'carousel-'+captureIndex+'-'+entry.key+'-'+width,config.options.timeoutMs,()=>{interactionStarted=true;});
            if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','轮播取证后页面离开计划地址');
          }else if(scenario.svg){
            row.svg=await captureSvg(page,scenario.svg,scenario.state,dir,'svg-'+report.pages.length+'-'+entry.key+'-'+width,config.options.timeoutMs,svgResources);
            if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','SVG取证后页面离开计划地址');
          }else if(scenario.dependency){
            row.styleDependency=await captureDependency(page,scenario.dependency,dir,'dependency-'+report.pages.length+'-'+entry.key+'-'+width,config.options.timeoutMs);
            if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','样式取证后页面离开计划地址');
          }else if(scenario.probe){
            row.motion=await captureMotion(page,scenario.probe,scenario.state,dir,'motion-'+report.pages.length+'-'+entry.key+'-'+width,config.options.timeoutMs);
            if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','交互后页面离开计划地址');
          }else{
            const file=(scenario.link?'link-'+captureIndex+'-':'')+entry.key+'-'+width+'.png';
            const bytes=await page.screenshot({fullPage:false,timeout:config.options.timeoutMs});
            fs.writeFileSync(path.join(dir,file),bytes,{flag:'wx',mode:0o600});row.screenshot={file,sha256:sha256(bytes)};
            if(!scenario.link&&entry.linkChecks.length){
              row.linkChecks=await page.evaluate(inspectLinks,entry.linkChecks);
              for(const link of row.linkChecks)if(link.eligible)scenarios.push({link,source:row,sourceIndex:captureIndex});
            }
          }
          row.actualUrl=page.url();if(!currentUrlMatches(page))throw error('SCOPE_MISMATCH','取证后页面离开计划地址');
          if(entry.styleInventory){row.styleInventory=await page.evaluate(collectInventory,entry.styleInventory);}
          if(entry.styleScopes.length)row.styleScopes=await page.evaluate(collectScopes,entry.styleScopes);
          const scopePartial=row.styleScopes?.some(s=>s.error||s.matches?.some(m=>m.error||m.truncated))||row.styleInventory?.status==='partial';
          row.status=row.dom.truncated||row.blockedCount||scopePartial||row.linkChecks?.some(l=>l.status==='partial')||(row.motion&&row.motion.status!=='observed')||(row.styleDependency&&row.styleDependency.status!=='observed')||(row.svg&&row.svg.status!=='observed')||(row.carousel&&row.carousel.status!=='observed')||row.ready==='timeout-or-invalid-selector'?'partial':'observed';
        }catch(e){row.status='partial';row.error={code:e.code||'BROWSER_CAPTURE_FAILED',message:'页面取证未完成；不据此判断页面为空'};}
        finally{await context.close();}
        if(row.carousel){
          row.carousel.networkComplete=!row.blockedCount&&!row.failedCount&&!row.badResponseCount;
          if(!row.carousel.networkComplete||row.error){row.status='partial';row.carousel.status='partial';row.carousel.autoChange='inconclusive';if(row.carousel.controlActions?.length){row.carousel.controlsBehavior='inconclusive';for(const a of row.carousel.controlActions)a.status='inconclusive';}row.carousel.findings.push({code:row.error?'CAROUSEL_CAPTURE_INCOMPLETE':'CAROUSEL_REQUESTS_INCOMPLETE'});}
        }
        if(scenario.link){row.linkVerification=finalizeLink(scenario.link,scenario.source,row);if(row.linkVerification.status==='inconclusive')row.status='partial';}
        row.findings=findings(row);
      }
    }
    report.status=report.pages.every(p=>p.status==='observed')?'observed':'partial';
  }catch(e){report.status='failed';report.error={code:e.code||'BROWSER_FAILED',message:'浏览器未完成全部取证'};for(const row of report.pages)if(row.status==='running'){row.status='partial';row.error=report.error;}}
  finally{
    if(browser)await browser.close().catch(()=>{});
    for(const row of report.pages)for(const link of row.linkChecks||[])if(link.verification==='pending'){link.verification='inconclusive';link.findings.push({code:'LINK_TARGET_NOT_COMPLETED'});}
    for(const row of report.pages)row.findings=findings(row);
    if(withLinks){
      const inspected=report.pages.flatMap(p=>p.linkChecks||[]);
      report.linkSummary={planned:config.pages.reduce((n,p)=>n+p.linkChecks.length,0)*config.options.widths.length,inspected:inspected.length,destinations:report.pages.filter(p=>p.linkKey).length,verified:inspected.filter(l=>l.destinationVerified).length};
    }
    report.finishedAt=new Date().toISOString();report.reportHash=hash(report);writeNew(path.join(dir,'report.json'),report);
  }
  return {status:report.status,outDir:dir,target:report.target,captures:report.pages.length,findings:report.pages.reduce((n,r)=>n+r.findings.length,0),...(withLinks?{links:report.linkSummary}:{}),visualAcceptance:'not-assessed'};
}
module.exports={audit,configure,collect,findings};
