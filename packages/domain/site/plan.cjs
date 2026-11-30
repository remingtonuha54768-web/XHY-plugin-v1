'use strict';
const fs=require('node:fs'),path=require('node:path');
const Ajv=require('ajv/dist/2020').default;
const {id,hash,error}=require('./common.cjs');
const snapshotTools=require('./snapshot.cjs');
const {readBoundFile,sha256}=require('./files.cjs');
const {diff,equal,cell}=require('./changes.cjs');
const publicConfig=require('./public.cjs');
const navigation=require('./navigation.cjs');
const upload=require('./upload.cjs');
const ROOT=path.resolve(__dirname,'../../..');
const SCHEMAS=['contracts/schemas/site-plan.input.json','contracts/schemas/site-snapshot.input.json'];
const ajv=new Ajv({allErrors:true});
const validators=SCHEMAS.map(p=>ajv.compile(JSON.parse(fs.readFileSync(path.join(ROOT,p),'utf8'))));
const SUPPORTED=new Set([0,3,4,5,19]);
const UPDATE_TYPES=new Set(require('../../../contracts/protocols/site-module-save.v1.json').supportedShowTypes);
const CREATE_TYPES=new Set(require('../../../contracts/protocols/site-module-create.v1.json').supportedShowTypes);
function fail(code,message){throw error(code,message);}
function validateJSON(value,validator,label){if(!validator(value))fail('INVALID_INPUT',label+'不符合schema：'+ajv.errorsText(validator.errors));}
function utf8(file){try{return new TextDecoder('utf-8',{fatal:true}).decode(file.buffer);}catch{fail('INVALID_INPUT','文本文件必须为UTF-8：'+file.path);}}
function online(value){if(value===true||value===1)return true;if(value===false||value===0)return false;fail('SNAPSHOT_INVALID','模块上线状态不是已知布尔值');}
function forbidReserved(value){
  if(!value||typeof value!=='object')return;
  for(const [k,v]of Object.entries(value)){if(['__proto__','constructor','prototype'].includes(k))fail('INVALID_INPUT','不支持保留键');forbidReserved(v);}
}
function orderSteps(steps){
  const map=new Map(steps.map(s=>[s.key,s])),result=[],done=new Set(),active=new Set();
  function visit(key){if(done.has(key))return;if(active.has(key))fail('DEPENDENCY_CYCLE','操作依赖存在环');const step=map.get(key);if(!step)fail('DEPENDENCY_MISSING','依赖步骤不存在');active.add(key);for(const dep of step.dependsOn)visit(dep);active.delete(key);done.add(key);result.push(step);}
  for(const step of steps)visit(step.key);return result;
}
function binding(){
  const files=['packages/domain/site/consistency.cjs','packages/domain/site/plan.cjs','packages/domain/site/public.cjs','packages/domain/site/snapshot.cjs','packages/domain/site/files.cjs','packages/domain/site/changes.cjs','packages/domain/site/common.cjs','packages/core/values.cjs','packages/core/runs/storage.cjs','contracts/protocols/site-module-save.v1.json','package-lock.json',...SCHEMAS];
  files.push('packages/domain/site/navigation.cjs','contracts/protocols/site-module-create.v1.json','packages/domain/site/upload.cjs','packages/domain/site/assets.cjs');
  return {compiler:'site-plan-compiler/v1',files:Object.fromEntries(files.map(p=>[p,sha256(fs.readFileSync(path.join(ROOT,p)))]))};
}
function compilePlan(input,snapshot,{baseDir=process.cwd()}={}){
  forbidReserved(input);validateJSON(input,validators[0],'方案');validateJSON(snapshot,validators[1],'快照');
  const source=structuredClone(input),{target,identity}=source;
  const consistency=require('./consistency.cjs').derive(source,snapshot);
  const {modules:existing,categories}=snapshotTools.validate(snapshot,target,identity,require('./consistency.cjs').needs(consistency));
  if(source.baseSnapshotDigest!==snapshot.snapshotDigest)fail('SNAPSHOT_CHANGED','方案基于另一个快照');
  const warnings=[],blockers=[],files=[],steps=[],modules=new Map(),usedIds=new Set(),assets=new Map(),styles=[];
  const warn=(code,message,keys=[])=>warnings.push({code,message,keys});
  const block=(code,message,keys=[])=>blockers.push({code,message,keys});
  let totalFileBytes=0;
  function load(reference,kind){const f=readBoundFile(baseDir,reference,kind==='asset'?20*1024*1024:2*1024*1024);totalFileBytes+=f.bytes;if(totalFileBytes>64*1024*1024)fail('INVALID_INPUT','方案绑定文件累计超过64MiB');files.push({kind,path:f.path,sha256:f.sha256,bytes:f.bytes});return f;}
  function assetDependencies(value){
    const found=new Set();
    function visit(v){
      if(typeof v==='string'){
        const rest=v.replace(/\{\{asset:([a-z][a-z0-9-]*)\}\}/g,(_token,key)=>{if(!assets.has(key))fail('DEPENDENCY_MISSING','引用未知资源');found.add('asset:'+key);return '';});
        if(rest.includes('{{asset:'))fail('INVALID_INPUT','资源占位符格式不正确');
      }else if(v&&typeof v==='object')for(const [k,entry]of Object.entries(v)){if(k.includes('{{asset:'))fail('INVALID_INPUT','字段名不能含资源占位符');visit(entry);}
    }visit(value);return [...found];
  }
  for(const a of source.assets||[]){
    if(assets.has(a.key))fail('INVALID_INPUT','资源key重复');const file=load(a.file,'asset');assets.set(a.key,{...a,bytes:file.bytes});
    const asset=upload.describe(file,a.kind);
    if(a.reuseReceipt)upload.validateReceipt(target,a.reuseReceipt,{...asset,...file});
    if(a.kind==='html'&&a.reuseReceipt&&!publicConfig.htmlUrl(a.reuseReceipt.url,target.shId))fail('INVALID_INPUT','复用HTML必须来自目标协会fullInput目录的txt对象');
    steps.push({key:'asset:'+a.key,operation:a.reuseReceipt?'asset-reuse':'asset-upload',dependsOn:[],request:null,file:{path:file.path,sha256:file.sha256,bytes:file.bytes},asset,...(a.reuseReceipt?{receipt:a.reuseReceipt}:{}),verification:{kind:'uploaded-bytes-sha256',expected:file.sha256}});
    warn(a.reuseReceipt?'ASSET_REUSE_READBACK':'ASSET_UPLOAD_PERSISTENT',a.reuseReceipt?'显式引用已有对象；执行/只读核验时重新下载验证字节，不重新授权或上传':'上传生成协会COS对象；无自动删除/跨run去重。仅核验元数据与字节，不证明图像解码、SVG安全或动画效果',[a.key]);
  }
  for(const m of source.modules){
    if(modules.has(m.key))fail('INVALID_INPUT','模块key重复');
    const create=m.operation==='create';let before=null;
    if(create){if(m.id!==undefined||m.showType===undefined)fail('INVALID_INPUT','新增不能带id且必须指定showType');}
    else {
      if(!m.id)fail('INVALID_INPUT','已有模块需要id');before=existing.get(id(m.id));
      if(!before||usedIds.has(id(m.id)))fail('SCOPE_MISMATCH','目标模块不存在或被重复操作');usedIds.add(id(m.id));
      if(m.showType!==undefined&&m.showType!==before.showType)fail('INVALID_INPUT','不能隐式改变已有模块类型');
    }
    if(['retain','status','delete'].includes(m.operation)&&['settings','contentFile','assetBindings'].some(k=>Object.hasOwn(m,k)))fail('INVALID_INPUT','retain/status/delete不能携带内容修改');
    if(m.operation==='status'&&m.online===undefined)fail('INVALID_INPUT','status必须指定目标online');
    if(['retain','delete'].includes(m.operation)&&m.online!==undefined)fail('INVALID_INPUT','retain/delete不能指定online');
    const type=create?m.showType:before.showType;
    if(m.operation!=='retain'&&!SUPPORTED.has(type))block('MODULE_ADAPTER_UNAVAILABLE','此类型仅有知识条目，首期未提供计划适配',[m.key]);
    modules.set(m.key,{...m,showType:type,before,settings:structuredClone(create?(m.settings||{}):{...before.settings,...m.settings}),assetKeys:new Set()});
  }
  const idToKey=new Map([...modules.values()].filter(m=>m.id).map(m=>[id(m.id),m.key]));
  for(const m of modules.values()){
    const parent=m.parentKey==null?null:modules.get(m.parentKey);
    if(m.parentKey!=null&&(!parent||parent.showType!==0||(parent.operation==='delete'&&m.operation!=='delete')))fail('DEPENDENCY_MISSING','父模块必须为有效容器；删除中的父级仅可被子项删除引用');
    m.parent=parent?.operation==='create'?{moduleKey:parent.key}:parent?id(parent.id):Object.hasOwn(m,'parentKey')?'0':m.before?id(m.before.parentId):'0';
    if(m.before&&Object.hasOwn(m,'parentKey')&&(typeof m.parent!=='string'||m.parent!==id(m.before.parentId)))fail('CONTRACT_UNRESOLVED','尚无已证实的模块移动契约');
    if(m.before&&id(m.before.parentId)!=='0'){
      const parentOp=modules.get(idToKey.get(id(m.before.parentId)));
      if(parentOp?.operation==='delete'&&m.operation!=='delete')fail('DEPENDENCY_CONFLICT','不能保留或修改即将删除容器中的子模块');
    }
    if(m.contentFile){if(m.showType!==19)fail('INVALID_INPUT','contentFile只用于富文本');if(Object.hasOwn(source.modules.find(x=>x.key===m.key).settings||{},'customerContent'))fail('INVALID_INPUT','contentFile与内联customerContent不能同时提供');m.settings.customerContent=utf8(load(m.contentFile,'content'));}
    for(const [field,key]of Object.entries(m.assetBindings||{})){
      if(!assets.has(key))fail('DEPENDENCY_MISSING','资源引用不存在');
      if(!/^[A-Za-z][A-Za-z0-9]*$/.test(field)||['shId','siteId','id','parentId','showType','categorySn','customerContent'].includes(field))fail('INVALID_INPUT','资源绑定仅支持普通settings标量字段');
      m.settings[field]='{{asset:'+key+'}}';m.assetKeys.add(key);
    }
  }
  const styleKeys=new Set();
  for(const style of source.styles||[]){
    if(styleKeys.has(style.key))fail('INVALID_INPUT','样式key重复');styleKeys.add(style.key);
    const provider=modules.get(style.providerKey);
    if(!provider||provider.showType!==19||!['create','update'].includes(provider.operation)||!provider.contentFile)fail('DEPENDENCY_MISSING','样式提供者需为带完整contentFile的富文本create/update，避免重复追加旧CSS');
    if(provider.online===false||(provider.before&&!online(provider.before.online)&&provider.online!==true))fail('DEPENDENCY_CONFLICT','下线模块不能作为本轮样式提供者');
    for(const key of style.affects){const consumer=modules.get(key);if(!consumer||consumer.operation==='delete'||consumer.online===false)fail('DEPENDENCY_CONFLICT','样式消费者不存在或将删除/下线');}
    const css=utf8(load(style.file,'style'));
    if(/<\/style\s*>/i.test(css))fail('INVALID_INPUT','独立CSS文件不能含style闭合标签');
    provider.settings.customerContent+='\n<style data-site-style="'+style.key+'">'+css+'</style>';
    styles.push({...style,analysis:'heuristic-only',requiresDomVerification:true});
    if(style.scope==='site')block('SITE_STYLE_SCOPE_UNAVAILABLE','首页富文本不能保证内页加载同一CSS；尚无已验证的全站样式提供者',[style.key]);
    if(style.scope!=='module'||/:has\(|!important|(?:^|[},])\s*(?:body|html|\*)\b/.test(css))warn('STYLE_SCOPE_REVIEW','跨模块或高优先级样式需验证实际匹配集合',[style.key,...style.affects]);
    if(/@keyframes|animation\s*:|transition\s*:/.test(css))warn('MOTION_REVIEW','动画需默认态、交互态、多帧及reduced-motion验收',[style.key]);
  }
  // All input parents must be acyclic, including retain references with no executable step.
  const visiting=new Set(),visited=new Set();
  function parentVisit(key){if(visited.has(key))return;if(visiting.has(key))fail('DEPENDENCY_CYCLE','模块父子关系有环');visiting.add(key);const p=modules.get(key).parentKey;if(p!=null)parentVisit(p);visiting.delete(key);visited.add(key);}
  for(const key of modules.keys())parentVisit(key);
  const stepFor=new Map();
  function addStep(m,step){steps.push(step);const list=stepFor.get(m.key)||[];list.push(step.key);stepFor.set(m.key,list);}
  for(const m of modules.values()){
    if(m.operation==='retain')continue;
    const before=m.before?{id:id(m.before.id),parentId:id(m.before.parentId),showType:m.showType,settings:m.before.settings,online:online(m.before.online)}:null;
    const precondition=before?{kind:'object-match',id:before.id,expected:before,digest:hash(before)}:{kind:'create-readback',parent:m.parent,uniqueCorrelationRequired:true};
    const base={...target,parentId:m.parent,showType:m.showType};
    if(['create','update'].includes(m.operation)){
      if([3,4,5].includes(m.showType)){
        if(m.settings.categorySn===undefined||!categories.has(id(m.settings.categorySn)))fail('SCOPE_MISMATCH','模块栏目未在目标快照中找到');
        const category=id(m.settings.categorySn);
        m.settings.categorySn=m.before&&m.before.settings.categorySn!==undefined&&id(m.before.settings.categorySn)===category?m.before.settings.categorySn:category;
        if(!snapshot.content.some(c=>id(c.categorySn)===category))warn('CONTENT_NOT_INSPECTED','已确认栏目归属，但内容质量尚未查询',[m.key]);
        if(m.showType===4&&m.settings.articleGroupStyle===undefined)warn('STYLE_DEFAULT_UNVERIFIED','历史同栏目对照中缺少articleGroupStyle时为空态；请结合真实渲染验证',[m.key]);
      }
      if(m.showType===19&&typeof m.settings.customerContent!=='string')fail('INVALID_INPUT','富文本需要完整内容');
      if(m.operation==='create'&&[0,3,4,5].includes(m.showType)&&typeof m.settings.title!=='string')fail('INVALID_INPUT','容器/原生列表新增需要明确字符串title，用于唯一标记及恢复正式标题');
      if(m.showType===0)for(const [key,type]of Object.entries({title:'string',widthType:'number',moduleWidth:'string',moduleBgColor:'string'}))if(Object.hasOwn(m.settings,key)&&typeof m.settings[key]!==type)fail('INVALID_INPUT','容器字段编码未证实：'+key);
      // Unresolved asset tokens are explicit bindings, never raw upload URL guesses.
      const dependsOn=assetDependencies(m.settings);
      const changes=m.operation==='create'?diff({},m.settings):diff(m.before.settings,m.settings);
      if(m.operation==='create'||changes.length){
        if(m.operation==='update'&&!UPDATE_TYPES.has(m.showType))block('MODULE_UPDATE_SEMANTICS_UNRESOLVED','此类型的完整settings保存及归一化语义待确认',[m.key]);
        if(m.operation==='update'&&UPDATE_TYPES.has(m.showType))warn('FULL_SETTINGS_UPDATE','使用旧settings与patch合并后的完整对象保存；不依赖服务端部分合并，缺省/删除语义仍未开放',[m.key]);
        addStep(m,{key:'module:'+m.key,operation:m.operation,moduleKey:m.key,dependsOn,precondition,changes,request:{method:'json',path:'/infoApp/web/'+(m.operation==='create'?'addModule':'updateModule'),params:{...base,...(m.id?{id:id(m.id)}:{}),settings:m.settings}},verification:{kind:'module-settings-readback',parent:m.parent,showType:m.showType,settings:m.settings}});
      }
      if(m.operation==='create')warn('CREATE_ONLINE','新增通常立即上线；本计划不提供原子发布，实际状态需回读',[m.key]);
      if(m.operation==='create'&&CREATE_TYPES.has(m.showType)&&m.showType!==19){
        warn('TEMPORARY_TITLE','新增将暂时追加唯一标题标记；关联ID后独立更新恢复正式标题，中断时标记可能仍可见',[m.key]);
        addStep(m,{key:'finalize:'+m.key,operation:'finalize-create',moduleKey:m.key,dependsOn:['module:'+m.key],target:{moduleKey:m.key},showType:m.showType,desiredTitle:m.settings.title,request:null,verification:{kind:'full-settings-title-finalized',title:m.settings.title}});
      }
    }
    if(m.operation==='delete'){
      for(const child of existing.values())if(id(child.parentId)===id(m.id)&&modules.get(idToKey.get(id(child.id)))?.operation!=='delete')fail('DEPENDENCY_CONFLICT','删除容器必须显式列出所有直接子项删除');
      addStep(m,{key:'module:'+m.key,operation:'delete',moduleKey:m.key,dependsOn:[],precondition,changes:[{field:'module',before:{present:true,value:before},after:{present:false}}],request:{method:'form',path:'/infoApp/web/deleteModule',params:{...target,id:id(m.id)}},verification:{kind:'absent-in-parent',parent:id(m.before.parentId),id:id(m.id)}});
      warn('DELETE_IRREVERSIBLE','删除后无法保证原ID恢复；现有富文本样式依赖可能尚未登记',[m.key]);
    }
    if(m.online!==undefined&&(m.operation==='create'||m.online!==online(m.before.online))){
      const previous=stepFor.get(m.key)||[];
      const statePrecondition=m.operation==='create'?{kind:'bound-object-readback'}:previous.length?{kind:'verified-step-readback',stepKey:previous.at(-1)}:precondition;
      addStep(m,{key:'status:'+m.key,operation:'ensure-status',moduleKey:m.key,dependsOn:[...previous],precondition:statePrecondition,changes:[{field:'online',before:m.operation==='create'?{present:false}:cell(before,'online'),after:{present:true,value:m.online}}],request:null,conditionalRequest:{method:'form',path:'/infoApp/web/updateModuleStatus',params:{...target,id:m.id?id(m.id):{moduleKey:m.key}}},desiredOnline:m.online,verification:{kind:'status-readback',online:m.online}});
      if(m.online===false)warn('STYLE_PROVIDER_REVIEW','下线可能影响未登记的跨模块CSS',[m.key]);
    }
    if(m.operation==='update'&&!stepFor.has(m.key))warn('NO_CHANGE','该模块与快照一致，无写步骤',[m.key]);
  }
  for(const m of modules.values()){
    const own=steps.find(s=>s.key==='module:'+m.key);
    if(!own)continue;
    if(m.operation==='delete'){
      for(const child of modules.values())if(child.operation==='delete'&&id(child.before.parentId)===id(m.id))own.dependsOn.push('module:'+child.key);
    }else if(m.parentKey){const parent=modules.get(m.parentKey);if(parent.operation==='create')own.dependsOn.push(...stepFor.get(parent.key));}
  }
  for(const style of styles)for(const key of style.affects){
    if(key===style.providerKey)continue;const consumer=steps.find(s=>s.key===(stepFor.get(key)||[])[0]);
    const providerStep=(stepFor.get(style.providerKey)||[]).at(-1);
    if(consumer&&providerStep)consumer.dependsOn.push(providerStep);
  }
  const initialize=new Set(source.initializePublicSettings||[]);
  const publicPatches={...Object.fromEntries([...initialize].map(k=>[k,{}])),...source.publicSettings};
  for(const [section,patch]of Object.entries(publicPatches)){
    if(section!=='navigation'&&['id','shId','siteId','createTime','updateTime'].some(k=>Object.hasOwn(patch,k)))fail('INVALID_INPUT','公共patch不能修改元数据');
    const current=snapshot.publicSettings[section];
    if(section==='navigation'){
      const built=navigation.build(snapshot,patch),before=navigation.tree(current);
      if(!equal(before,built.tree)){
        if(built.reason)block('NAVIGATION_CONTRACT_UNRESOLVED',built.reason,['navigation']);
        steps.push({key:'public:navigation',operation:'navigation-save',dependsOn:[],precondition:{kind:'navigation-match',expected:before},changes:[{field:'navigation',before:{present:true,value:before},after:{present:true,value:built.tree}}],tree:built.tree,expectations:built.expectations||[],request:built.request||null,verification:{kind:'navigation-tree-and-head-json'}});
      }
      continue;
    }
    let encodedPatch=structuredClone(patch);
    if(section==='global'&&encodedPatch.moduleStyle&&typeof encodedPatch.moduleStyle==='object'){
      if(Array.isArray(encodedPatch.moduleStyle))fail('INVALID_INPUT','moduleStyle需要对象或已编码字符串');
      encodedPatch.moduleStyle=JSON.stringify(encodedPatch.moduleStyle);
    }
    if(section!=='navigation')encodedPatch=publicConfig.normalize(section,encodedPatch);
    const changes=section==='navigation'?(equal(current,encodedPatch)?[]:[{field:'navigation',before:{present:true,value:current},after:{present:true,value:encodedPatch}}]):diff(current||{},{...(current||{}),...encodedPatch});
    if(changes.length||initialize.has(section)){
      const htmlKey=section==='foot'&&/^\{\{asset:([a-z][a-z0-9-]*)\}\}$/.exec(encodedPatch.customerContent||'')?.[1];
      const htmlBound=!!htmlKey&&assets.get(htmlKey)?.kind==='html';
      const built=publicConfig.build(section,current,encodedPatch,target,{htmlBound,initialize:initialize.has(section)});
      if(built.reason)block('PUBLIC_SAVE_SEMANTICS_UNRESOLVED',built.reason,[section]);
      if(initialize.has(section))warn('PUBLIC_INITIALIZATION_PERSISTENT','创建配置记录；没有删除配置/恢复null的已证实契约',[section]);
      const effectivePatch=built.patch||encodedPatch;
      steps.push({key:'public:'+section,operation:'public-patch',section,initialize:initialize.has(section),dependsOn:assetDependencies(effectivePatch),precondition:{kind:'public-match',section,expected:current},changes:initialize.has(section)?diff({},publicConfig.expected(section,{},effectivePatch)):changes,patch:effectivePatch,request:built.request||null,saveSemantics:built.reason?'unknown':initialize.has(section)?'initialize-platform-defaults-v1':'complete-known-writable-fields',verification:{kind:'public-fields-and-preserved-fields',section}});
    }
  }
  for(const motion of source.verification?.motion||[])if(!modules.has(motion.moduleKey)||modules.get(motion.moduleKey).operation==='delete')fail('DEPENDENCY_MISSING','动效验收引用了不存在或删除的模块');
  const ordered=orderSteps(steps.map(s=>({...s,dependsOn:[...new Set(s.dependsOn)]})));
  const result={schemaVersion:'site-compiled-plan/v1',runtimeFormat:'site-run/v2',capabilityId:'site.build',target,identity,consistency,baseSnapshotDigest:source.baseSnapshotDigest,compilerBinding:binding(),sourcePlan:source,files,styles,steps:ordered,blockers,warnings,ready:blockers.length===0,status:blockers.length?'blocked':'planned',executionAvailable:false,authorization:'not-evaluated',verification:source.verification||{},scope:{siteId:target.siteId,associationSharedConfigWrites:false,assetUploadsRequested:[...assets.values()].some(a=>!a.reuseReceipt),assetReuseRequested:[...assets.values()].some(a=>a.reuseReceipt)},snapshotCheckedAt:snapshot.checkedAt};
  return {...result,planHash:hash(result)};
}
module.exports={compilePlan,orderSteps,binding};
