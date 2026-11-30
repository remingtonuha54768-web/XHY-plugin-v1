'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const LOCK_SLEEP=new Int32Array(new SharedArrayBuffer(4));
function isDeadLock(file){try{const raw=fs.readFileSync(file,'utf8').trim();if(!raw)return null;const o=JSON.parse(raw);if(!o||o.host!==os.hostname()||!Number.isSafeInteger(o.pid)||o.pid<1||!o.token)return null;try{process.kill(o.pid,0);return null;}catch(e){return e.code==='ESRCH'?o:null;}}catch{return null;}}
function validateMobile(mobile) {
  if(typeof mobile!=='string'||!/^1\d{10}$/.test(mobile))throw Error('登录手机号必须为11位数字。');
  return mobile;
}
function createMobileStore({directory,protect}) {
  const file=path.join(directory,'login-mobile.dpapi'),lock=path.join(directory,'login-mobile.lock');
  function fileError(error) {
    const code=/^[A-Z0-9_]+$/.test(error?.code||'')?error.code:'UNKNOWN';
    return Error(`登录手机号存储访问失败（${code}）；请检查权限及受限运行环境，不能据此判断未保存。`);
  }
  function load() {
    let cipher,plain;
    try {cipher=fs.readFileSync(file,'utf8');}
    catch(error) {if(error.code==='ENOENT')return null;throw fileError(error);}
    try {plain=protect('unprotect',cipher);}
    catch {throw Error('登录手机号 DPAPI 解密失败；请核对 Windows 用户及运行环境。');}
    try {
      const data=JSON.parse(Buffer.from(plain,'base64').toString('utf8'));
      if(data.schema!==1)throw Error();
      return validateMobile(data.mobile);
    } catch {throw Error('已保存的登录手机号内容无效，请重新运行 import-mobile.ps1。');}
  }
  let aclDone=false;
  function locked(action) {
    let fd;
    const owner={pid:process.pid,host:os.hostname(),token:randomUUID(),createdAt:new Date().toISOString()};
    try {
      fs.mkdirSync(directory,{recursive:true});if(!aclDone){protect('acl','',directory);aclDone=true;}
      for(let attempt=0;attempt<4;attempt++){
        try {fd=fs.openSync(lock,'wx',0o600);break;}
        catch(error){
          if(error.code==='EEXIST'){const dead=isDeadLock(lock);if(dead){try{const again=isDeadLock(lock);if(again&&again.token===dead.token)fs.unlinkSync(lock);continue;}catch{}}}
          if((error.code==='EEXIST'||error.code==='EPERM')&&attempt<3){Atomics.wait(LOCK_SLEEP,0,0,20*(attempt+1));continue;}
          throw error;
        }
      }
    } catch(error) {
      if(error.code==='EEXIST')throw Error('登录手机号正在更新，请稍后重试。');
      throw fileError(error);
    }
    try {fs.writeFileSync(fd,JSON.stringify(owner));return action();}
    finally {try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}}
  }
  function save(mobile) {
    validateMobile(mobile);
    // 先加密再写入；失败时保留此前配置，不产生明文临时文件。
    let cipher;
    try {cipher=protect('protect',Buffer.from(JSON.stringify({schema:1,mobile})).toString('base64'));}
    catch {throw Error('登录手机号 DPAPI 加密失败，原配置未更改。');}
    locked(()=>{
      const temp=file+'.'+randomUUID()+'.tmp';
      try {fs.writeFileSync(temp,cipher,{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
      catch(error) {throw fileError(error);}
      finally {try {fs.unlinkSync(temp);}catch(error){if(error.code!=='ENOENT')throw fileError(error);}}
    });
  }
  function forget() {
    return locked(()=>{try {fs.unlinkSync(file);return true;}
      catch(error){if(error.code==='ENOENT')return false;throw fileError(error);}});
  }
  return {load,save,forget};
}
function sharedMobileStore(protect) {
  const base=process.env.LOCALAPPDATA||(os.homedir()?path.join(os.homedir(),'AppData','Local'):'');
  if(!base)throw Error('缺少 LOCALAPPDATA，无法定位登录手机号存储目录。');
  return createMobileStore({directory:path.join(base,'XiehuiyiAdminTools'),protect});
}
function resolveLoginMobile({mobile,chamber},load) {
  // 不带手机号和协会时仍使用原有手动登录，不读取默认号码。
  if(mobile===undefined&&chamber===undefined)return undefined;
  if(typeof chamber!=='string'||!chamber.trim())throw Error('自动验证码登录需要 --chamber 协会全称。');
  if(mobile!==undefined)return validateMobile(mobile);
  const saved=load();
  if(saved===null)throw Error('未保存登录手机号，请先运行 import-mobile.ps1，或本次指定 --mobile。');
  return validateMobile(saved);
}
function maskedMobile(mobile) {return validateMobile(mobile).slice(0,3)+'****'+mobile.slice(-4);}
module.exports={createMobileStore,sharedMobileStore,resolveLoginMobile,maskedMobile};
