'use strict';
const {id,error,parseJson,hash}=require('./common.cjs');
function tree(nodes,{input=false}={}){
  let count=0;const seen=new Set();
  function walk(rows,depth){
    if(!Array.isArray(rows)||depth>20)throw error('INVALID_INPUT','导航树结构或深度未支持');
    return rows.map(row=>{
      if(!row||typeof row!=='object'||Array.isArray(row)||++count>2000)throw error('INVALID_INPUT','导航节点结构或预算无效');
      if(input&&Object.keys(row).some(k=>!['categorySn','children'].includes(k)))throw error('INVALID_INPUT','导航保存只接受categorySn/children');
      const sn=id(row.categorySn);if(sn==='0'||seen.has(sn))throw error('INVALID_INPUT','导航编号重复或未解析');seen.add(sn);
      return {categorySn:sn,children:walk(row.children===undefined?[]:row.children,depth+1)};
    });
  }
  return walk(nodes,0);
}
function wire(nodes){return nodes.map(n=>({categorySn:BigInt(n.categorySn)<=BigInt(Number.MAX_SAFE_INTEGER)?Number(n.categorySn):n.categorySn,children:wire(n.children)}));}
function headValue(value){
  if(typeof value!=='string')return value;
  try{return JSON.stringify(tree(parseJson(value),{input:true}));}catch{return value;}
}
function rows(nodes){const result=new Map();function visit(list,parent){for(const n of list){const sn=id(n.categorySn),{children,...metadata}=n;result.set(sn,{metadata,parent});visit(children||[],sn);}}tree(nodes);visit(nodes,'0');return result;}
function build(snapshot,desired){
  const normalized=tree(desired,{input:true}),existing=rows(snapshot.publicSettings.navigation),categories=new Map(snapshot.categories.map(c=>[id(c.categorySn),c])),expectations=[];
  function visit(list,parent){for(const n of list){
    const prior=existing.get(n.categorySn),category=categories.get(n.categorySn);
    if(!prior&&!category)throw error('SCOPE_MISMATCH','导航栏目不在目标快照中');
    const expectedParent=prior?prior.parent:id(category.parentSn);
    if(parent!==expectedParent)throw error('CONTRACT_UNRESOLVED','跨父级导航编排尚未验证，不能隐式移动栏目');
    if(prior)expectations.push({categorySn:n.categorySn,kind:'existing',metadata:prior.metadata});
    else {
      const required=['id','categorySn','categoryName','parentSn'];
      if(required.some(k=>!Object.hasOwn(category,k)))throw error('CONTRACT_UNRESOLVED','新导航栏目缺少可回查身份或名称');
      expectations.push({categorySn:n.categorySn,kind:'category',metadata:Object.fromEntries(required.map(k=>[k,category[k]]))});
    }
    visit(n.children,n.categorySn);
  }}visit(normalized,'0');
  const head=snapshot.publicSettings.head;
  if(!head||!Object.hasOwn(head,'navBars'))return {tree:normalized,reason:'导航保存需已有可回查navBars的页头；不猜测初始化行为'};
  return {tree:normalized,expectations,request:{method:'form',path:'/infoApp/web/saveNavBars',params:{...snapshot.target,navBars:JSON.stringify(wire(normalized))}}};
}
function verify(current,desired,expectations){
  if(hash(tree(current))!==hash(desired))return false;
  const actual=rows(current);
  return expectations.every(e=>{
    const found=actual.get(e.categorySn)?.metadata;if(!found)return false;
    if(e.kind==='existing')return hash(found)===hash(e.metadata);
    return Object.entries(e.metadata).every(([key,value])=>Object.hasOwn(found,key)&&
      (['id','categorySn','parentSn'].includes(key)?id(found[key])===id(value):hash(found[key])===hash(value)));
  });
}
module.exports={tree,wire,headValue,build,verify};
