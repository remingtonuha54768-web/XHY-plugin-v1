#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {protect} = require('./credential-protect.cjs');

const ORIGIN = 'https://www.shanghuiyi.com';

const PRIVATE = require('./chamber-session-path.cjs').chamberSessionDirectory();
const {createSessionStore,normalizeSelector}=require('./session-store.cjs');
const sessionStore=createSessionStore({directory:PRIVATE,protect,flat:true});
const {sharedMobileStore,resolveLoginMobile,maskedMobile}=require('./mobile-store.cjs');
const HELP = `协会易接口工具（Windows / Node 22.13+）
  node shy-api.cjs login                打开独立 Edge，用户自行扫码/验证
  node shy-api.cjs super-import         从标准输入读取 {token,zToken} 并单独加密保存
  node shy-api.cjs super-forget         清除超级管理员凭证
  powershell -File ./import-mobile.ps1  隐藏输入并加密保存默认登录手机号
  node shy-api.cjs mobile-import        从标准输入读取 JSON {mobile} 保存默认手机号
  node shy-api.cjs mobile-status        查看已保存手机号（脱敏）
  node shy-api.cjs mobile-forget        仅清除默认登录手机号
  node shy-api.cjs login --chamber 协会名称   使用已保存手机号获取验证码并登录
  node shy-api.cjs login --mobile 手机号 --chamber 协会名称   获取验证码并提交登录
  追加 --sms-sent-mobile 同一手机号：已在受控浏览器确认短信发送成功后继续登录
  login 追加 --keep-open：保存成功后保留浏览器，关闭窗口后命令结束（需保持终端开启）
  login 追加 --auto-slider：尝试一次已支持的拼图滑块；失败或不支持时等待人工完成
  node shy-api.cjs status               仅显示缓存的身份信息，不显示令牌
  node shy-api.cjs sessions             列出所有协会与管理身份的缓存
  sessions --verify [--force]          只读校验列表；默认复用5分钟校验，force强制核验
  node shy-api.cjs verify --sh-id ID    强制只读核验指定身份，不重放业务请求
  node shy-api.cjs import-sessions --session-dir 旧目录  显式导入旧缓存，保留来源且不覆盖
  node shy-api.cjs use --sh-id 225       切换当前会话（不会重新登录）
  会话选择：--sh-id 225 [--branch-id 0 --admin-id 管理员ID]
  login 带会话选择参数时，只接受匹配身份，避免保存错误协会
  node shy-api.cjs request --method json --path /user/memberList --params payload.json
  node shy-api.cjs request --method get --path /pay_notify/invoice/detail --params detail.json
  node shy-api.cjs request --method form --path /chamber_branch/add --params branch-add.payload.json
  node shy-api.cjs forget               只删除当前会话；可带会话选择参数
请求选项：--out result.json  --timeout 60000
无缓存时 request 自动打开登录窗口。过期则退出码3，重新 login 后由调用者决定重发。
固定目标域名，不跟随重定向，不自动重试请求。上传文件暂不支持。`;

function saveSession(session,options) {
  return sessionStore.save(session,options);
}
function loadSession(selector={}) {return sessionStore.load(selector);}
function identity(s) {
  return {shId:s.shId,chamberName:s.chamberName,adminId:s.adminId,adminName:s.adminName,
    branchId:s.branchId,currentIdentity:s.currentIdentity,version:s.version,savedAt:s.savedAt,expired:!!s.expired,
    lastCheckedAt:s.lastCheckedAt,lastCheckStatus:s.lastCheckStatus,lastVerifiedAt:s.lastVerifiedAt,usageCount:s.usageCount,lastUsedAt:s.lastUsedAt};
}
function parseArgs(argv) {
  const command = argv.shift() || 'help', o = {};
  while(argv.length) {
    const key=argv.shift();
    if(key==='--verify'||key==='--force') {
      if(command!=='sessions'||o[key.slice(2)])throw Error(key+' 仅可在 sessions 中使用一次。');
      o[key.slice(2)]=true;continue;
    }
    if(key==='--keep-open'||key==='--auto-slider') {
      if(command!=='login' || o[key.slice(2)])throw new Error(key+' 仅可在 login 中使用一次。');
      o[key.slice(2)]=true;continue;
    }
    if (!['--method','--path','--params','--out','--timeout','--mobile','--chamber','--sms-sent-mobile','--sh-id','--branch-id','--admin-id','--session-dir'].includes(key) || !argv.length) throw new Error('无效参数：'+key);
    o[key.slice(2)]=argv.shift();
  }
  if(o.force&&!o.verify)throw Error('--force 需要 sessions --verify。');
  if(o['session-dir']&&command!=='import-sessions')throw Error('--session-dir 仅用于 import-sessions。');
  return {command,o};
}
function parseJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/,''), (_k, v, ctx) => {
    if (typeof v === 'number' && ctx && typeof ctx.source === 'string' && /^-?\d+$/.test(ctx.source)) {
      const n = BigInt(ctx.source);
      if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) return ctx.source;
    }
    return v;
  });
}
function readJson(file) { return parseJson(fs.readFileSync(file,'utf8')); }
async function parseResponseJson(res) { return typeof res.text==='function'?parseJson(await res.text()):await res.json(); }
function isSuccessErrno(data) { return !!(data && typeof data==='object' && !Array.isArray(data) && Object.hasOwn(data,'errno') && (data.errno===0 || data.errno==='0')); }
function isExpiredErrno(data) { return !!(data && typeof data==='object' && !Array.isArray(data) && (data.errno===401 || data.errno==='401' || data.errno===556 || data.errno==='556')); }
const {safePath,scopeParams,encodeParams,buildRequest}=require('./packages/core/transport/admin-request.cjs');
function redact(value,s) {
  const keys=/^(authorization|z[-_]?token|cookie|password|secret|token|access[-_]?token|private[-_]?key)$/i;
  if(Array.isArray(value)) return value.map(v=>redact(v,s));
  if(value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,keys.test(k)?'[REDACTED]':redact(v,s)]));
  if(typeof value==='string') for(const secret of [s?.token,s?.zToken,...(s?.cookies||[]).map(c=>c?.value)]) if(typeof secret==='string' && secret.length>=8) value=value.split(secret).join('[REDACTED]');
  return value;
}
function expiredError(s) {const e=new Error('登录会话已过期，请运行 node shy-api.cjs login --sh-id '+s.shId+' --branch-id '+(s.branchId??'0')+' --admin-id '+s.adminId+'。原请求未自动重试。');e.exitCode=3;return e;}
async function apiRequest(s,method,p,input,{timeout=60000,fetcher=fetch,expire=()=>sessionStore.expire(s),allowExpired=false}={}) {
  if(s.expired && !allowExpired) throw expiredError(s);
  const req=buildRequest(s,method,p,input);
  let res;
  try {res=await fetcher(req.url,{...req.init,signal:AbortSignal.timeout(timeout)});}
  catch {throw new Error('请求超时/连接失败/重定向被阻止。操作结果可能未知，未自动重试；写操作请先查询核验。');}
  if([401,556].includes(res.status)) {expire();throw expiredError(s);}
  let data;
  try {data=await parseResponseJson(res);} catch {throw new Error('服务端未返回 JSON（HTTP '+res.status+'），未自动重试。');}
  if(!data || typeof data!=='object' || Array.isArray(data)) throw new Error('服务端返回非对象 JSON（HTTP '+res.status+'），未自动重试。');
  if(isExpiredErrno(data)) {expire();throw expiredError(s);}
  if(data.errno===496 || data.errno==='496') throw Object.assign(new Error('服务端要求更新前端版本，请重新 login 后再核对接口。'),{code:'CONSOLE_VERSION_REQUIRED'});
  if(!res.ok || !isSuccessErrno(data)) throw new Error('接口失败：HTTP '+res.status+'，errno='+String(data.errno)+'，'+String(redact(data.errmsg||'未知响应',s)));
  return redact(data,s);
}

async function capturePage(page) {
  if(new URL(page.url()).origin!==ORIGIN || /#\/login(?:[/?]|$)/.test(page.url())) return null;
  return page.evaluate(() => {
    const get=k=>localStorage.getItem(k), parse=k=>{try{return JSON.parse(get(k));}catch{return null;}};
    const token=get('_XHY_AUTHORIZATION_'),zToken=get('_XHY_Z_TOKEN_'),shId=get('shId'),adminId=get('_XHY_ADMIN_ID_');
    if(!token||!zToken||!shId||!adminId) return null;
    const currentIdentity=parse('currentIdentity');
    if(!currentIdentity) return null;
    const asset=Array.from(document.scripts).map(s=>s.src).find(s=>s.includes('/console-vue/'))||'';
    const version=asset.match(/\/console-vue\/([^/]+)\//)?.[1];
    if(!version) return null;
    return {schema:1,token,zToken,shId,adminId,version,chamberName:get('shortName')||get('name'),adminName:get('username'),
      branchId:String(currentIdentity.branchId??get('branchId')??0),currentIdentity,identityList:parse('identityList')||[],userAgent:navigator.userAgent};
  });
}
async function runLoginBrowser(browser, action, {keepOpen=false, log=console.error}={}) {
  try {
    const session=await action();
    if(keepOpen && browser.isConnected()) {
      log('登录会话已保存，浏览器将保持开启。请保持终端开启；关闭浏览器或按 Ctrl+C 结束。后续网页身份变化不会自动更新缓存。');
      await new Promise(resolve=>{
        const disconnected=()=>{browser.off('disconnected',disconnected);resolve();};
        browser.once('disconnected',disconnected);
        if(!browser.isConnected())disconnected();
      });
    }
    return session;
  } finally {await browser.close();}
}
async function login({timeout=15*60*1000,mobile,chamber,smsSentMobile,selector={},keepOpen=false,autoSlider=false}={}) {
  selector=normalizeSelector(selector);
  mobile=resolveLoginMobile({mobile,chamber},()=>sharedMobileStore(protect).load());
  if(smsSentMobile!==undefined && (!mobile || smsSentMobile!==mobile)) throw Error('--sms-sent-mobile 必须与本次 --mobile 相同，且已在浏览器确认短信发送成功。');
  let superSession;
  if(mobile||chamber){
    if(!/^1\d{10}$/.test(mobile||'')||!chamber?.trim())throw Error('需要有效的 --mobile 和 --chamber。');
    superSession=require('./sms-code.cjs').loadSuperSession(protect);
  }
  fs.mkdirSync(PRIVATE,{recursive:true});
  protect('acl','',PRIVATE);
  const probe=Buffer.from('credential-store-preflight').toString('base64');
  if(protect('unprotect',protect('protect',probe))!==probe) throw new Error('凭证保护预检失败。');
  const {chromium}=require('patchright');
  // 非持久化 context：不读取用户日常浏览器资料，不将 localStorage 导出到磁盘。
  const browser=await chromium.launch({channel:'msedge',headless:false});
  return runLoginBrowser(browser, async()=>{
    const context=await browser.newContext();
    const page=await context.newPage();
    await page.goto(ORIGIN+'/console/#/login',{waitUntil:'domcontentloaded',timeout:60000});
    if(superSession){
      console.error('专用窗口已打开，正在获取验证码并提交登录。如有多个管理身份，请在窗口中选择。');
      await require('./sms-code.cjs').loginWithSms(page,{mobile,chamber,superSession,smsSentMobile,autoSlider,expire:s=>require('./super-session.cjs').sharedStore(protect).expire(s)});
      superSession=null;
    }else console.error('专用登录窗口已打开。请自行扫码/输入验证码，并完成协会与管理身份选择。完成后会自动保存'+(keepOpen?'并保留窗口。':'并关闭窗口。'));
    const deadline=Date.now()+timeout;
    let previous='',stable=0;
    while(Date.now()<deadline) {
      if(!browser.isConnected()||page.isClosed()) throw new Error('登录窗口已关闭，未保存新会话。');
      let candidate=null;
      try {candidate=await capturePage(page);} catch {}
      if(candidate) {
        const key=JSON.stringify(candidate);
        stable=key===previous?stable+1:0;previous=key;
        if(stable>=2) {
          if(!Object.entries(selector).every(([k,v])=>String(candidate[k])===v))throw Error('登录身份与指定协会/管理身份不匹配，未保存或覆盖任何会话。');
          candidate.cookies=await context.cookies(ORIGIN+'/admin/');
          // 明确的只读查询验证会话可用，仅保存状态，不保存查询返回数据。
          await apiRequest(candidate,'get','/chamber_admin/getAdminByUserId',{userId:candidate.adminId},{timeout:30000,expire:()=>{}});
          const after=await capturePage(page);
          if(!after||JSON.stringify(after)!==key)throw Error('登录身份在核验期间发生变化，未保存会话。');
          candidate.savedAt=new Date().toISOString();
          candidate.lastVerifiedAt=candidate.lastCheckedAt=candidate.savedAt;
          candidate.lastCheckStatus='valid';
          // 只记录本次实际用于短信登录的号码；不从管理员资料猜测登录手机号。
          if(mobile)candidate.loginMobile=mobile;
          candidate=saveSession(candidate,{successfulUse:true});
          console.error('已加密保存登录会话：'+JSON.stringify(identity(candidate)));
          return candidate;
        }
      } else {previous='';stable=0;}
      await new Promise(r=>setTimeout(r,1000));
    }
    throw new Error('等待登录超时，未保存新会话。请重新 login。');
  }, {keepOpen});
}
async function main(argv=process.argv.slice(2)) {
  const {command,o}=parseArgs([...argv]);
  const selector=normalizeSelector({shId:o['sh-id'],branchId:o['branch-id'],adminId:o['admin-id']});
  if(command==='help'||command==='--help') {console.log(HELP);return;}
  if(command==='login') {await login({mobile:o.mobile,chamber:o.chamber,smsSentMobile:o['sms-sent-mobile'],selector,keepOpen:!!o['keep-open'],autoSlider:!!o['auto-slider']});return;}
  if(command==='mobile-import') {
    if(process.stdin.isTTY)console.error('输入 JSON {"mobile":"..."} 后结束输入；推荐运行 import-mobile.ps1 隐藏输入。');
    let input;
    try {input=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''));}
    catch {throw Error('手机号输入必须是 JSON 对象 {mobile}。');}
    sharedMobileStore(protect).save(input?.mobile);
    console.error('默认登录手机号已加密保存：'+maskedMobile(input.mobile));return;
  }
  if(command==='mobile-status') {
    const mobile=sharedMobileStore(protect).load();
    console.log(mobile===null?'尚未保存默认登录手机号。':maskedMobile(mobile));return;
  }
  if(command==='mobile-forget') {
    console.log(sharedMobileStore(protect).forget()?'默认登录手机号已清除。':'没有已保存的默认登录手机号。');return;
  }
  if(command==='super-import') {
    if(process.stdin.isTTY) console.error('输入 JSON {"token":"...","zToken":"..."}，然后结束输入；建议通过受保护的本机输入渠道传入。');
    const input=fs.readFileSync(0,'utf8');
    let s;try{s=JSON.parse(input.replace(/^\uFEFF/,''));}catch{throw Error('凭证输入必须是 JSON 对象。');}
    require('./sms-code.cjs').saveSuperSession(s,protect);
    console.error('超级管理员凭证已单独加密保存。');return;
  }
  if(command==='super-forget') {require('./sms-code.cjs').forgetSuperSession();console.error('超级管理员本地凭证已清除。');return;}
  if(command==='import-sessions') {
    if(!o['session-dir'])throw Error('需要 --session-dir 指定旧缓存根目录。');
    console.log(JSON.stringify(sessionStore.importFrom(path.resolve(o['session-dir']))));return;
  }
  const verify=(s,options)=>apiRequest(s,'get','/chamber_admin/getAdminByUserId',{userId:s.adminId},{timeout:10000,allowExpired:!!(options?.force||o.force||command==='verify'),...options});
  if(command==='sessions') {
    const rows=sessionStore.list().filter(({session:s})=>Object.entries(selector).every(([k,v])=>String(s[k]??'0')===v));
    const checks=o.verify?await require('./session-check.cjs').checkSessions(rows.map(r=>r.session),{store:sessionStore,verify,force:!!o.force}):[];
    console.log(JSON.stringify(rows.map(({session,active},i)=>({...identity(session),active,...checks[i]})),null,2));return;
  }
  if(command==='verify') {
    const s=loadSession(selector);if(!s)throw Error('没有匹配会话，请先登录或选择身份。');
    const result=await require('./session-check.cjs').checkSession(s,{store:sessionStore,verify,force:true,throwOnError:true});
    console.log(JSON.stringify({...identity(s),...result},null,2));return;
  }
  if(command==='use') {console.log(JSON.stringify(identity(sessionStore.use(selector)),null,2));return;}
  if(command==='status') {const s=loadSession(selector);console.log(s?JSON.stringify(identity(s),null,2):'没有匹配的当前会话，请运行 sessions / use 或 login。');return;}
  if(command==='forget') {console.log(sessionStore.forget(selector)?'指定本地会话已清除，其他会话保留。':'没有匹配的会话。');return;}
  if(command!=='request') throw new Error(HELP);
  safePath(o.path);
  if(!['json','form','get'].includes(o.method)) throw new Error('需要 --method get/form/json');
  const params=o.params?readJson(o.params):{};
  const timeout=o.timeout===undefined?60000:Number(o.timeout);
  if(!Number.isFinite(timeout)||timeout<1000||timeout>300000) throw new Error('timeout 范围为1000～300000毫秒。');
  if(o.out && [PRIVATE,path.join(__dirname,'.private')].some(dir=>path.resolve(o.out).toLowerCase().startsWith(path.resolve(dir).toLowerCase()+path.sep))) throw new Error('输出文件不能写入凭证目录。');
  if(o.out && fs.existsSync(o.out)) throw new Error('输出文件已存在，请使用新文件名（未发送请求）。');
  if(o.out && !fs.existsSync(path.dirname(path.resolve(o.out)))) throw new Error('输出目录不存在（未发送请求）。');
  let s=loadSession(selector);
  if(!s){
    if(Object.keys(selector).length)throw Error('没有匹配会话，请先用 login 和相同的身份参数登录。');
    if(sessionStore.list().length)throw Error('尚未选择当前会话，请用 sessions 查看后执行 use --sh-id。');
    s=await login();
  }
  console.error('使用身份：'+JSON.stringify(identity(s)));
  const result=await apiRequest(s,o.method,o.path,params,{timeout});
  const output=JSON.stringify(result,null,2);
  if(o.out) {fs.writeFileSync(o.out,output,{flag:'wx',mode:0o600});console.error('响应已保存到 '+path.resolve(o.out));}
  else console.log(output);
}
if(require.main===module) main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={scopeParams,encodeParams,buildRequest,apiRequest,redact,capturePage,protect,saveSession,loadSession,identity,parseArgs,runLoginBrowser,parseJson};
