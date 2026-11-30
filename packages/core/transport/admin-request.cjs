'use strict';
const {sign}=require('../../../sign.cjs');
const ORIGIN='https://www.shanghuiyi.com', BASE=ORIGIN+'/admin';
function safePath(p) {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9_/-]+$/.test(p) || p.startsWith('//') || p.includes('..')) throw new Error('path 必须是 /user/memberList 形式的本站 API 路径，不能带域名或查询串。');
  return p;
}
function scopeParams(input,s) {
  if (!input || typeof input !== 'object') throw new Error('参数必须是 JSON 对象或数组。');
  const copy=JSON.parse(JSON.stringify(input));
  const apply = p => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('顶层数组只能包含对象。');
    if (Object.hasOwn(p,'shId') && String(p.shId)!==String(s.shId)) throw new Error('参数 shId 与已登录协会不一致，请使用正确身份重新登录。');
    p.shId=s.shId;
    const branchId = s.branchId ?? '0';
    if (!((typeof branchId === 'string' && /^\d+$/.test(branchId)) ||
      (typeof branchId === 'number' && Number.isSafeInteger(branchId) && branchId >= 0))) throw Error('branchId 精度不安全');
    if (BigInt(branchId)>0n) {
      if(Object.hasOwn(p,'branchId') && String(p.branchId)!==String(s.branchId)) throw new Error('参数 branchId 与已登录分会不一致。');
      p.branchId=BigInt(branchId) <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(branchId) : String(branchId);
    }
    return p;
  };
  return Array.isArray(copy)?copy.map(apply):apply(copy);
}
// qs 默认 indexed 数组格式；与前端 FORM/GET 封装一致。
function encodeParams(obj) {
  const pairs=[];
  function walk(key,v) {
    if(v===undefined) return;
    if(v!==null && typeof v==='object') {for(const k of Object.keys(v)) walk(key+'['+k+']',v[k]);}
    else pairs.push(encodeURIComponent(key)+'='+encodeURIComponent(v===null?'':String(v)));
  }
  for(const k of Object.keys(obj)) walk(k,obj[k]);
  return pairs.join('&');
}
function buildRequest(s,method,p,input) {
  safePath(p);
  if (!['get','form','json'].includes(method)) throw new Error('method 必须为 get / form / json。');
  const params=scopeParams(input,s);
  if(Array.isArray(params)&&method!=='json') throw new Error('顶层数组仅支持 JSON。');
  const headers={Accept:'application/json',Authorization:'Bearer '+s.token,'Z-TOKEN':s.zToken,
    'X-CONSOLE-VERSION':s.version,Origin:ORIGIN,Referer:ORIGIN+'/console/',...sign(params)};
  if(s.userAgent) headers['User-Agent']=s.userAgent;
  const url=new URL(BASE+p);
  const now=Date.now()/1000;
  const cookies=(s.cookies||[]).filter(c=>(c.expires===-1||c.expires>now)&&
    (c.domain==='www.shanghuiyi.com'||c.domain==='.shanghuiyi.com'||c.domain==='.www.shanghuiyi.com')&&
    (url.pathname===c.path||url.pathname.startsWith(c.path.endsWith('/')?c.path:c.path+'/')));
  if(cookies.length) headers.Cookie=cookies.map(c=>c.name+'='+c.value).join('; ');
  let body;
  if(method==='json') {headers['Content-Type']='application/json';body=JSON.stringify(params);}
  else if(method==='form') {headers['Content-Type']='application/x-www-form-urlencoded';body=encodeParams(params);}
  else url.search=encodeParams(params);
  return {url:url.toString(),init:{method:method==='get'?'GET':'POST',headers,body,redirect:'error'}};
}

module.exports={safePath,scopeParams,encodeParams,buildRequest};
