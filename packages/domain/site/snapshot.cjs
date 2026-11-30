'use strict';
const {id,hash,error,checkScope}=require('./common.cjs');
function digest(snapshot) {
  const {target,identity,site,publicSettings,modules,categories,slides,content,coverage}=snapshot;
  return hash({target,identity,site,publicSettings,modules,categories,slides,content,coverage});
}
function validate(snapshot,target,identity,needs=null) {
  if(snapshot.schemaVersion!=='site-inspect/v1'||!['verified','partial'].includes(snapshot.status)||(!needs&&(snapshot.status!=='verified'||snapshot.complete!==true))||
    !snapshot.coverage?.modules||((!needs||needs.categories)&&!snapshot.coverage?.categories)||((!needs||needs.slides)&&!snapshot.coverage?.slides)) throw error('SNAPSHOT_INCOMPLETE','受管对象及真实依赖需要完整快照');
  if(snapshot.snapshotDigest!==digest(snapshot))throw error('SNAPSHOT_CHANGED','快照内容与摘要不符');
  if(id(snapshot.target.shId)!==target.shId||id(snapshot.target.siteId)!==target.siteId||
    id(snapshot.identity.shId)!==target.shId||id(snapshot.identity.branchId)!==identity.branchId||id(snapshot.identity.adminId)!==identity.adminId)throw error('SCOPE_MISMATCH','方案与快照的目标或身份不一致');
  if(id(snapshot.site.id)!==target.siteId)throw error('SCOPE_MISMATCH','快照站点ID不一致');
  checkScope(snapshot.site,target);
  const modules=new Map(),categories=new Set();
  for(const row of snapshot.modules) {
    checkScope(row,target);const key=id(row.id);
    if(modules.has(key)||!Number.isInteger(row.showType)||!row.settings||typeof row.settings!=='object'||Array.isArray(row.settings))throw error('SNAPSHOT_INVALID','快照模块重复或结构错误');
    modules.set(key,row);
  }
  for(const row of modules.values()){
    const seen=new Set([id(row.id)]);let parent=id(row.parentId);
    while(parent!=='0'){
      const p=modules.get(parent);
      if(!p||p.showType!==0||seen.has(parent))throw error('SNAPSHOT_INVALID','快照父级缺失、非容器或有环');
      seen.add(parent);parent=id(p.parentId);
    }
  }
  for(const row of snapshot.categories){checkScope(row,target);const key=id(row.categorySn);if(categories.has(key))throw error('SNAPSHOT_INVALID','栏目编码重复');categories.add(key);}
  return {modules,categories};
}
module.exports={digest,validate};
