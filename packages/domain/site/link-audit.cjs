'use strict';
const {keys,error}=require('./common.cjs');
function configureLinks(checks=[],validateUrl){
  if(!Array.isArray(checks)||checks.length>4)throw error('INVALID_INPUT','linkChecks最多4项');
  const seen=new Set();
  return checks.map(c=>{
    keys(c,['key','selector','expectedUrl','expectedText','contentSelector'],'linkCheck');
    if(typeof c.key!=='string'||!/^[-a-zA-Z0-9_]{1,48}$/.test(c.key)||seen.has(c.key))throw error('INVALID_INPUT','linkCheck key无效或重复');seen.add(c.key);
    for(const name of ['selector','contentSelector'])if(typeof c[name]!=='string'||!c[name].trim()||c[name].length>500)throw error('INVALID_INPUT','链接检查需要明确CSS选择器');
    if(typeof c.expectedText!=='string'||!c.expectedText.trim()||c.expectedText.length>300)throw error('INVALID_INPUT','链接检查需要实际目标文字');
    if(typeof c.expectedUrl!=='string'||c.expectedUrl.length>4096)throw error('INVALID_INPUT','expectedUrl需要明确HTTP(S)地址');
    return {...c,expectedUrl:validateUrl(c.expectedUrl)};
  });
}
function inspectLinks(checks){
  return checks.map(c=>{
    const record={...c,status:'observed',eligible:false,destinationVerified:false,verification:'not-followed',clickBehavior:'not-tested',observedAtMs:performance.now(),findings:[]};
    const add=code=>record.findings.push({code});
    let nodes;try{nodes=document.querySelectorAll(c.selector);}catch{record.status='partial';add('LINK_SELECTOR_INVALID');return record;}
    record.count=nodes.length;
    if(nodes.length!==1){record.status='partial';add('LINK_NOT_UNIQUE');return record;}
    const e=nodes[0];
    if(e.tagName!=='A'||e.namespaceURI!=='http://www.w3.org/1999/xhtml'){record.status='partial';add('LINK_NOT_ANCHOR');return record;}
    const r=e.getBoundingClientRect();
    record.rect={x:r.x,y:r.y,width:r.width,height:r.height};record.visible=e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})&&r.width>0&&r.height>0;
    record.text=(e.innerText||'').slice(0,500);record.target=(e.getAttribute('target')||'').slice(0,100);
    const raw=e.getAttribute('href');
    if(raw===null||!raw.trim()||raw.trim()==='#'){add('LINK_EMPTY_OR_PLACEHOLDER');return record;}
    if(raw.length>4096||e.href.length>4096){record.status='partial';add('LINK_URL_TOO_LONG');return record;}
    record.rawHref=raw;record.href=e.href;
    if(e.hasAttribute('download')){add('LINK_DOWNLOAD_NOT_FOLLOWED');return record;}
    if(!record.visible){add('LINK_NOT_VISIBLE');return record;}
    let url;try{url=new URL(e.href);}catch{add('LINK_URL_INVALID');return record;}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password){add('LINK_NON_PUBLIC_URL');return record;}
    if(url.href!==c.expectedUrl){add('LINK_URL_MISMATCH');return record;}
    record.eligible=true;record.verification='pending';return record;
  });
}
function landingEntry(source,link){
  return {key:source.key,kind:'link-destination',url:link.expectedUrl,expectedText:link.expectedText,readySelector:link.contentSelector,
    checks:[{key:'link-content',selector:link.contentSelector,text:link.expectedText}],motion:[],styleScopes:[],styleDependencies:[],svg:[],linkChecks:[],carousels:[]};
}
function finalizeLink(link,source,target){
  const complete=row=>!!row.dom&&!row.error&&!row.blockedCount&&!row.failedCount&&!row.badResponseCount&&!row.dom.truncated&&row.ready!=='timeout-or-invalid-selector';
  const sourceContentMatched=!!source.dom?.expectedTextFound&&source.dom.checks.every(c=>!c.error&&c.visibleCount>0&&c.textMatches>0);
  const content=target.dom?.checks.find(c=>c.key==='link-content');
  const contentMatched=!!content&&!content.error&&content.count===1&&content.visibleCount===1&&content.textMatches===1;
  const urlMatched=target.actualUrl===link.expectedUrl,httpMatched=target.httpStatus>=200&&target.httpStatus<300;
  const incomplete=!complete(source)||!complete(target);
  const matched=sourceContentMatched&&contentMatched&&urlMatched&&httpMatched;
  const status=incomplete?'inconclusive':matched?'matched':'mismatch',findings=[];
  if(incomplete)findings.push({code:'LINK_CAPTURE_INCOMPLETE'});
  if(!sourceContentMatched)findings.push({code:'LINK_SOURCE_CONTENT_MISMATCH'});
  if(!contentMatched)findings.push({code:'LINK_LANDING_CONTENT_MISMATCH'});
  if(!urlMatched)findings.push({code:'LINK_LANDING_URL_MISMATCH'});
  if(!httpMatched)findings.push({code:'LINK_LANDING_HTTP_ERROR',detail:target.httpStatus||0});
  link.destinationVerified=status==='matched';link.verification=status;
  return {key:link.key,expectedUrl:link.expectedUrl,actualUrl:target.actualUrl||null,status,destinationVerified:link.destinationVerified,
    sourceContentMatched,contentMatched,urlMatched,httpMatched,clickBehavior:'not-tested',findings};
}
module.exports={configureLinks,inspectLinks,landingEntry,finalizeLink};
