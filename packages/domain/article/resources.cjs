'use strict';
const {parseFragment}=require('parse5');
const {sha}=require('./common.cjs');
const FILE=/\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|rtf|wps)(?:[?#]|$)/i;
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
function srcset(value){
 const out=[];let pos=0;
 while(pos<value.length){while(/[\s,]/.test(value[pos]||'')&&pos<value.length)pos++;
  const start=pos;while(pos<value.length&&!/\s/.test(value[pos]))pos++;
  let url=value.slice(start,pos),trailing=/,+$/.test(url);url=url.replace(/,+$/,'');
  let descriptor='';if(!trailing){const d=pos;while(pos<value.length&&value[pos]!==',')pos++;descriptor=value.slice(d,pos).trim();}
  if(value[pos]===',')pos++;if(url)out.push({url,descriptor});
 }return out;
}
// Audits are source data, never executable instructions. Keep only resource evidence.
function importAudit(a){
 const clean=list=>(Array.isArray(list)?list:[]).filter(v=>v&&['image','attachment'].includes(v.kind)&&typeof v.url==='string').map(v=>({kind:v.kind,attr:v.attribute|| (v.kind==='attachment'?'href':'src'),url:v.url}));
 const expected=clean(a.currentResources??a.outputResources??a.sourceResources);
 const candidates=clean([...(a.sourceResources||[]),...(a.outputResources||[]),...(a.currentResources||[])]);
 const incomplete=a.status==='failed'||['missingCount','currentMissingCount','unverifiedCount'].some(k=>Number(a[k])>0)||['missingResources','currentMissingResources','validationErrors'].some(k=>a[k]?.length>0);
 return {expected,candidates,incomplete};
}
function discover(html,{audit,baseUrl,attachmentUrls=[]}={}){
 const root=parseFragment(html,{sourceCodeLocationInfo:true}),refs=[],unsupported=[];let text='';
 const absolute=u=>{try{return new URL(u,baseUrl).href;}catch{return u;}};
 const attachments=new Set([...attachmentUrls,...(audit?.candidates||[]).filter(v=>v.kind==='attachment').map(v=>v.url)].map(absolute));
 function walk(n){
  if(['script','style','iframe','object','embed','video','audio'].includes(n.tagName)){unsupported.push(n.tagName);if(['script','style'].includes(n.tagName))return;}
  if(n.nodeName==='#text')text+=n.value;
  for(const a of n.attrs||[]){
   const l=n.sourceCodeLocation?.attrs?.[a.name];if(!l)continue;
   if(a.name==='style'&&/url\s*\(/i.test(a.value))unsupported.push('css-url');
   const image=n.tagName==='img'&&['src','data-src','data-original','data-lazy-src','srcset','data-srcset'].includes(a.name);
   const poster=a.name==='poster';const attachment=n.tagName==='a'&&a.name==='href'&&(FILE.test(a.value)||attachments.has(absolute(a.value))||(n.attrs||[]).some(x=>x.name==='download'));
   if(!image&&!poster&&!attachment)continue;
   const values=a.name.includes('srcset')?srcset(a.value):[{url:a.value,descriptor:''}];
   refs.push({occurrenceId:'ref-'+refs.length,kind:attachment?'attachment':'image',attr:a.name,start:l.startOffset,end:l.endOffset,values});
  }
  for(const c of n.childNodes||[])walk(c);if(n.content)walk(n.content);
 }walk(root);
 const issues=[];
 if(audit?.incomplete)issues.push({code:'UPSTREAM_RESOURCE_INCOMPLETE'});
 // Historical COS stages may leave original URLs in audits. Compare occurrence
 // counts by kind/attribute, while URL evidence identifies dynamic attachments.
 const expected={};for(const v of audit?.expected||[]){const k=v.kind+':'+v.attr;expected[k]=(expected[k]||0)+1;}
 for(const [k,count]of Object.entries(expected)){const found=refs.filter(r=>r.kind+':'+r.attr===k).reduce((n,r)=>n+r.values.length,0);if(found<count)issues.push({code:'RESOURCE_COVERAGE_MISSING',resource:k,expected:count,found});}
 return {refs,text:text.replace(/\s+/gu,''),unsupported:[...new Set(unsupported)],issues};
}
function rewrite(html,refs,resolve){
 const patches=refs.map(ref=>({start:ref.start,end:ref.end,value:ref.attr+'="'+esc(ref.values.map(v=>resolve(v)+' '+v.descriptor).map(x=>x.trim()).join(', '))+'"'}));
 for(const p of patches.sort((a,b)=>b.start-a.start))html=html.slice(0,p.start)+p.value+html.slice(p.end);
 return html;
}
function decodeData(url){
 const m=/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(url);if(!m)return null;
 const encoded=m[2].replace(/\s+/g,'');if(!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)||encoded.length>28*1024*1024)throw Error('base64图片编码或大小无效');
 const bytes=Buffer.from(encoded,'base64');return {bytes,mime:m[1].toLowerCase(),hash:sha(bytes)};
}
module.exports={discover,rewrite,srcset,decodeData,esc,importAudit};
