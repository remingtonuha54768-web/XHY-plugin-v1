'use strict';
const {id,hash,error,keys,integer,object,select,checkScope} = require('./common.cjs');
const adapter = require('./adapter.cjs');
function options(v = {}) {
  keys(v,['maxModules','maxCategories','maxDepth','pageSize','maxPages','contentCategories','includeCategories','includeSlides'],'options');
  for(const k of ['includeCategories','includeSlides'])if(v[k]!==undefined&&typeof v[k]!=='boolean')throw error('INVALID_INPUT',k+'需要布尔值');
  if (v.contentCategories !== undefined && (!Array.isArray(v.contentCategories) || v.contentCategories.length > 50)) throw error('INVALID_INPUT','contentCategories 最多50个栏目');
  const categories = (v.contentCategories || []).map(x=>id(x));
  if (new Set(categories).size !== categories.length) throw error('INVALID_INPUT','栏目不可重复');
  if(v.includeCategories===false&&categories.length)throw error('INVALID_INPUT','内容查询需要栏目盘点');
  return {includeCategories:v.includeCategories!==false,includeSlides:v.includeSlides!==false,maxModules:integer(v.maxModules,300,2000,'maxModules'),maxCategories:integer(v.maxCategories,300,2000,'maxCategories'),maxDepth:integer(v.maxDepth,8,20,'maxDepth'),pageSize:integer(v.pageSize,50,100,'pageSize'),maxPages:integer(v.maxPages,10,100,'maxPages'),contentCategories:categories};
}
function array(v) { if (!Array.isArray(v)) throw error('CONTRACT_DRIFT','预期数组响应'); return v; }
async function paginate(fetchPage,{maxPages,pageSize}, target) {
  const rows=[], seen=new Set(); let expected;
  for (let page=1;page<=maxPages;page++) {
    const data=object(await fetchPage(page,pageSize),'分页响应');
    const list=array(data.list);
    const count=Number(data.count);
    if (!/^(0|[1-9]\d*)$/.test(String(data.count)) || !Number.isSafeInteger(count)) throw error('CONTRACT_DRIFT','分页 count 缺失或不安全');
    if (expected !== undefined && count !== expected) throw error('SOURCE_CHANGED','分页期间总数变化');
    expected=count;
    for (const item of list) {
      checkScope(item,target);
      const key=id(item.id);
      if (seen.has(key)) throw error('CONTRACT_DRIFT','分页包含重复ID');
      seen.add(key);rows.push({...item,id:key});
    }
    if (rows.length>expected || (!list.length && rows.length<expected)) throw error('CONTRACT_DRIFT','分页数量矛盾');
    if (rows.length===expected) return {rows,total:expected,complete:true,pages:page};
  }
  return {rows,total:expected,complete:false,pages:maxPages,reason:'page-budget'};
}
async function inspect(input,deps={}) {
  const opt=options(input?.options);const {session,identity,target}=select(input,deps);
  const calls=[];const query=async(action,params)=>{
    let data;
    try { data=await (deps.read || adapter.read)(session,action,params,deps); }
    catch(e) {e.siteReadAction=action;throw e;}
    calls.push({action,params,time:new Date().toISOString()});return data;
  };
  const sites=array(await query('sites',{shId:target.shId}));
  const candidates=sites.filter(s=>id(s.id)===target.siteId);
  if (candidates.length!==1) throw error('SCOPE_MISMATCH','目标站点未在协会站点列表中唯一找到');
  checkScope(candidates[0],target);
  const snapshot={schemaVersion:'site-inspect/v1',target,identity,checkedAt:new Date().toISOString(),platformVersion:session.version||null,site:candidates[0],publicSettings:{},modules:[],categories:[],content:[],warnings:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
  for(const action of ['global','head','foot','navigation']) {
    const data=await query(action,target);
    if(action==='navigation') array(data);
    else if(data!==null) { object(data,action);checkScope(data,target); }
    snapshot.publicSettings[action]=data;
  }
  const moduleSeen=new Set();
  async function modules(parentId,depth) {
    if(depth>opt.maxDepth || snapshot.modules.length>=opt.maxModules) {snapshot.coverage.modules=false;return;}
    for(const row of array(await query('modules',{...target,parentId}))) {
      checkScope(row,target,parentId);const key=id(row.id);
      if(moduleSeen.has(key)) throw error('CONTRACT_DRIFT','模块树重复或循环引用');
      if(snapshot.modules.length>=opt.maxModules) {snapshot.coverage.modules=false;break;}
      moduleSeen.add(key);const type=Number(row.showType);
      if(!/^\d+$/.test(String(row.showType))||!Number.isSafeInteger(type)||type<0) throw error('CONTRACT_DRIFT','模块类型无效');
      snapshot.modules.push({...row,id:key,parentId,showType:type});
      if(type===0) await modules(key,depth+1);
    }
  }
  await modules('0',0);
  const categorySeen=new Set();
  async function categories(rows,parentSn,ancestors,depth) {
    if(depth>opt.maxDepth) {snapshot.coverage.categories=false;return;}
    for(const row of array(rows)) {
      checkScope(row,target);const sn=id(row.categorySn), key=id(row.id);
      if(row.parentSn!==undefined && id(row.parentSn)!==parentSn) throw error('SCOPE_MISMATCH','栏目父级不匹配');
      if(categorySeen.has(sn)) throw error('CONTRACT_DRIFT','栏目编码重复或循环');
      if(snapshot.categories.length>=opt.maxCategories) {snapshot.coverage.categories=false;break;}
      categorySeen.add(sn);const path=[...ancestors,String(row.categoryName||'')];
      snapshot.categories.push({...row,id:key,categorySn:sn,parentSn,path});
      // Query known child endpoint even for leaves; do not infer children from UI flags.
      if(depth===opt.maxDepth) {snapshot.coverage.categories=false;continue;}
      const children=await query('children',{shId:target.shId,parentSn:sn});
      // Observed endpoint uses {count,list,uplineCount}; never silently treat it as [].
      let list=children;
      if(!Array.isArray(children)) {
        object(children,'子栏目响应');list=array(children.list);
        const count=Number(children.count);
        if(!/^(0|[1-9]\d*)$/.test(String(children.count))||!Number.isSafeInteger(count)||count<list.length)throw error('CONTRACT_DRIFT','子栏目数量矛盾');
        if(count!==list.length)snapshot.coverage.categories=false;
      }
      await categories(list,sn,path,depth+1);
    }
  }
  if(opt.includeCategories)await categories(await query('categories',{shId:target.shId}),'0',[],0);else snapshot.coverage.categories=false;
  snapshot.slides=opt.includeSlides?{scope:'association',...await paginate((page,limit)=>query('slides',{shId:target.shId,page,limit,slideType:1}),opt,{shId:target.shId})}:{scope:'association',requested:false,rows:[],complete:false};
  snapshot.coverage.slides=snapshot.slides.complete;
  for(const sn of opt.contentCategories) {
    if(!categorySeen.has(sn)) throw error('SCOPE_MISMATCH','内容栏目不在已读取的协会栏目树中');
    const data=await paginate((page,size)=>query('articles',{shId:target.shId,categorySn:sn,page,size,publishStatus:1}),opt,{shId:target.shId});
    const rows=data.rows.map(row=>({id:row.id,title:String(row.title||''),thumbImg:typeof row.thumbImg==='string'?row.thumbImg:'',publishStatus:row.publishStatus??null}));
    const withCover=rows.filter(r=>/^https?:\/\//i.test(r.thumbImg)).length;
    snapshot.content.push({categorySn:sn,...data,rows,quality:{sampleSize:rows.length,withCover,coverPresenceRatio:rows.length?withCover/rows.length:null,maxTitleLength:rows.length?Math.max(...rows.map(r=>[...r.title].length)):0,imageLoadVerified:false,publicPageVerified:false}});
  }
  if(opt.contentCategories.length) snapshot.coverage.content=snapshot.content.every(c=>c.complete)?'selected-categories-complete':'selected-categories-partial';
  snapshot.complete=snapshot.coverage.modules && (!opt.includeCategories||snapshot.coverage.categories) && (!opt.includeSlides||snapshot.coverage.slides) && snapshot.content.every(c=>c.complete);
  snapshot.status=snapshot.complete?'verified':'partial';
  snapshot.warnings.push('complete 只指本次请求范围；未查询栏目内容不代表空栏目。封面存在不代表图片加载成功，后台已发布查询不代表公众可见性通过。');
  if(!snapshot.complete) snapshot.warnings.push('达到查询预算，未覆盖部分明确标记；不能据此生成完整站点写计划。');
  snapshot.calls=calls;
  // Digest config and sampled data, excluding variable observation times.
  snapshot.snapshotDigest=hash({target,identity,site:snapshot.site,publicSettings:snapshot.publicSettings,modules:snapshot.modules,categories:snapshot.categories,slides:snapshot.slides,content:snapshot.content,coverage:snapshot.coverage});
  return require('../../../shy-api.cjs').redact(snapshot,session);
}
module.exports={inspect,paginate,options};
