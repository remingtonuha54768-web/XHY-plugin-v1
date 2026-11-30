'use strict';
const path=require('node:path'),{spawnSync}=require('node:child_process');
const failure=()=>Error('Windows 凭证加密/解密或目录权限设置失败；未降级为明文。');
function createProtector({legacyScript=path.join(__dirname,'protect.ps1'),run=spawnSync}={}) {
  function batch(operations) {
    if(process.platform!=='win32')throw Error('本工具使用 Windows DPAPI，请在 Windows 下运行。');
    if(!Array.isArray(operations)||!operations.length||operations.length>32||
      operations.some(o=>!['protect','unprotect','acl'].includes(o?.action)))throw failure();
    const powershell=process.env.SystemRoot?path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'):'powershell.exe';
    const result=run(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',legacyScript,'-Action','batch'],
      {input:JSON.stringify({schema:1,operations}),encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024,timeout:30000});
    if(result.error||result.status!==0)throw failure();
    let value;try{value=JSON.parse(result.stdout);}catch{throw failure();}
    if(value.schema!==1||!Array.isArray(value.results)||value.results.length!==operations.length||value.results.some(v=>typeof v!=='string'))throw failure();
    return value.results;
  }
  const protect=(action,input='',directory)=>batch([{action,input,directory}])[0];
  protect.batch=batch;return protect;
}
function protectionBatch(protect,operations) {
  return typeof protect.batch==='function'?protect.batch(operations):operations.map(o=>protect(o.action,o.input||'',o.directory));
}
module.exports={createProtector,protectionBatch,protect:createProtector()};
