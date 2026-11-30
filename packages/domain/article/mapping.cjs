'use strict';
const os=require('node:os');
const {fs,path,hash,ensure,read,replace,error}=require('./common.cjs');
const {acquire}=require('../../core/runs/locks.cjs');
function rootFor(deps){return ensure(deps.mappingRoot||path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local'),'XiehuiyiAdminTools','article-migrations','v1'));}
function mapping(plan,row,deps={}){
 const root=rootFor(deps);
 const key=hash({environment:'https://www.shanghuiyi.com/admin',shId:plan.identity.shId,branchId:plan.identity.branchId,sourceKey:row.sourceKey});
 const file=path.join(root,key+'.json');
 return {lock:()=>acquire(path.join(root,key+'.lock')),read:()=>fs.existsSync(file)?read(file):null,write:value=>replace(file,{schemaVersion:1,sourceKey:row.sourceKey,fingerprint:row.fingerprint,runDir:null,...value}),file};
}
function assetMapping(plan,asset,deps={}){
 const root=ensure(path.join(rootFor(deps),'assets')),key=hash({shId:plan.identity.shId,configVersion:1,sha256:asset.sha256}),file=path.join(root,key+'.json');
 return {lock:()=>acquire(path.join(root,key+'.lock')),read:()=>fs.existsSync(file)?read(file):null,write:v=>replace(file,{schemaVersion:1,sha256:asset.sha256,...v})};
}
module.exports={mapping,assetMapping};
