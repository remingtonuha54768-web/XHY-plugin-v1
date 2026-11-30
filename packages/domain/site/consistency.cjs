'use strict';
const {equal}=require('./changes.cjs');
function derive(plan,snapshot){
 const work=plan.modules.filter(m=>m.operation!=='retain'),byId=new Map(snapshot.modules.map(m=>[m.id,m]));
 const local=plan.consistency?.mode!=='site'&&work.length>0&&!plan.initializePublicSettings?.length&&!Object.keys(plan.publicSettings||{}).length&&work.every(m=>['update','status'].includes(m.operation)&&[3,4,5,19].includes(byId.get(m.id)?.showType));
 if(!local)return {mode:'site',modules:[],categories:[],reason:'structural/public operations or explicit whole-site consistency'};
 const ids=new Set(plan.modules.map(m=>m.id).filter(Boolean)),categories=new Set();
 for(const m of work){const row=byId.get(m.id);const text=String(row.settings.customerContent||'')+String(m.settings?.customerContent||'');if(/<style\b|<link\b|<script\b/i.test(text)||m.contentFile)return {mode:'site',modules:[],categories:[],reason:'HTML file or global style/script dependencies require whole-site validation'};
  const sn=m.settings?.categorySn??row.settings.categorySn;if([3,4,5].includes(row.showType)&&sn)categories.add(String(sn));
 }
 for(const style of plan.styles||[])if(style.scope!=='module')return {mode:'site',modules:[],categories:[],reason:'cross-module styles'};
 // Existing CSS providers and declared retained consumers are real read dependencies.
 for(const m of snapshot.modules)if(/<style\b|<link\b|<script\b/i.test(String(m.settings.customerContent||'')))ids.add(m.id);
 for(const id of [...ids]){let row=byId.get(id);const seen=new Set();while(row&&row.parentId!=='0'&&!seen.has(row.id)){seen.add(row.id);ids.add(row.parentId);row=byId.get(row.parentId);}}
 return {mode:'scoped',modules:[...ids].sort(),categories:[...categories].sort(),writeModules:work.map(m=>m.id).sort(),reason:'complete target settings, ancestors, declared consumers, CSS providers and public configuration'};
}
function project(world,scope){if(scope?.mode!=='scoped')return world;return {target:world.target,site:world.site,publicSettings:world.publicSettings,modules:world.modules.filter(m=>scope.modules.includes(m.id)||/<style\b|<link\b|<script\b/i.test(String(m.settings.customerContent||''))),categories:world.categories.filter(c=>scope.categories.includes(String(c.categorySn)))};}
function matches(a,b,scope){return equal(project(a,scope),project(b,scope));}
function needs(scope){return scope?.mode==='scoped'?{modules:true,categories:scope.categories.length>0,slides:false}:null;}
module.exports={derive,project,matches,needs};
