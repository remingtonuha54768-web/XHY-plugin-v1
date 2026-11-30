'use strict';
const {keys,error}=require('./common.cjs');
function protectedPath(value){let p;try{p=decodeURIComponent(new URL(value).pathname);}catch{return true;}return /\/(admin|resource|mms)(\/|$)/i.test(p);}
function configure(rows=[]){
 if(!Array.isArray(rows)||rows.length>100)throw error('INVALID_INPUT','publicResources最多100个已核对公开图片地址');
 const seen=new Set();return rows.map(r=>{keys(r,['url','resourceType','reason'],'public resource');let u;try{u=new URL(r.url);}catch{throw error('INVALID_INPUT','资源需要完整URL');}
  if(typeof r.url!=='string'||u.href!==r.url||u.hash||u.username||u.password||!['http:','https:'].includes(u.protocol)||protectedPath(u.href)||r.resourceType!=='image'||seen.has(u.href)||typeof r.reason!=='string'||!r.reason.trim()||r.reason.length>500)throw error('INVALID_INPUT','资源须为唯一精确公开图片URL并说明核对依据');seen.add(u.href);return {...r};});
}
function allowed(rows,url,request){return request.method()==='GET'&&!request.isNavigationRequest()&&request.resourceType()==='image'&&rows.some(r=>r.url===url&&r.resourceType==='image')&&!protectedPath(url);}
module.exports={configure,allowed};
