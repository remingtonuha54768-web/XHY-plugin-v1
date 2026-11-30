'use strict';
const {fs,path,read,newJson,error,ensure}=require('./common.cjs');
const {normalize}=require('./input.cjs');
const {importAudit}=require('./resources.cjs');
function publicationDate(item){
 const values=[item.publishTime,item.publish_date].filter(v=>v!=null&&v!=='');
 const complete=values.find(v=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v));
 if(complete)return {value:complete,defaulted:false};
 const date=values.find(v=>/^\d{4}-\d{2}-\d{2}$/.test(v));
 if(date)return {value:date+' 00:00:00',defaulted:true};
 throw error('MANIFEST_UNSUPPORTED','文章缺少合法发布时间');
}
function importManifest(file,out,{target,identity={},publication='draft',runDir,acceptPartial=false,selectManifest}={}){
 if(!target)throw error('INVALID_INPUT','导入必须明确目标协会');
 let source=read(file);const origin=path.dirname(path.resolve(file));
 if(source.publishableManifests){if(!selectManifest||!source.publishableManifests.includes(selectManifest))throw error('MANIFEST_UNSUPPORTED','视频bundle需显式选择publishableManifests中的一份');file=path.resolve(runDir||origin,selectManifest);source=read(file);}
 if(!['1.0','1.0.0','2.0','2.0.0'].includes(String(source.schemaVersion||''))||!['content','cos','video'].includes(source.stage))throw error('MANIFEST_UNSUPPORTED','未支持的清单版本或stage');
 if(source.status!=='success'&&!(source.status==='partial'&&acceptPartial))throw error('MANIFEST_UNSUPPORTED','清单未成功；partial须显式接受');
 if(!Array.isArray(source.categories))throw error('MANIFEST_UNSUPPORTED','清单缺少categories');
 const base=runDir?path.resolve(runDir):origin,articles=[],bodies=[],dir=path.dirname(path.resolve(out));ensure(dir);const contentDir=path.join(dir,path.basename(out,'.json')+'-content');
 if(fs.existsSync(out)||fs.existsSync(contentDir))throw error('INVALID_INPUT','导入输出必须是新文件/目录');
 function resolve(p){const full=path.resolve(base,p);if(!fs.existsSync(full))throw error('MANIFEST_UNSUPPORTED','清单引用文件缺失，请显式提供--run-dir');return full;}
 for(const category of source.categories){
  if(category.status!=='success'&&!(acceptPartial&&category.status==='partial'))throw error('MANIFEST_UNSUPPORTED','栏目清单包含未接受的状态');
  const ids=(Array.isArray(category.categoryIds)?category.categoryIds:[category.categoryIds]).map(String);
  for(const [fields,kind,countField]of [[source.stage==='content'?['contentOutput','contentPath']:['contentPath'],'body','contentCount'],[source.stage==='content'?['outerLinkOutput','outerLinkPath']:['outerLinkPath'],'external','outerLinkCount']]){
   const paths=fields.map(f=>category[f]).filter(Boolean);
   if(new Set(paths.map(p=>path.resolve(base,p))).size>1)throw error('MANIFEST_UNSUPPORTED','清单路径字段冲突');
   const expected=category[countField];
   if(expected!=null&&(!Number.isSafeInteger(Number(expected))||Number(expected)<0))throw error('MANIFEST_UNSUPPORTED','清单文章数量无效');
   if(!paths.length){if(Number(expected)>0)throw error('MANIFEST_UNSUPPORTED','清单声明有文章但缺少文件路径');continue;}
   const data=read(resolve(paths[0]));if(!Array.isArray(data))throw error('MANIFEST_UNSUPPORTED','文章文件必须是数组');
   if(expected!=null&&Number(expected)!==data.length)throw error('MANIFEST_UNSUPPORTED','清单文章数量与文件不一致');
   for(const item of data){
    const url=item.sourceUrl||item.url||item.remoteUrl;
    if((item.id==null||String(item.id).trim()==='')&&!url)throw error('SOURCE_IDENTITY_REQUIRED','文章缺少稳定来源id或URL，请补充后重新导入');
    const sourceIdentity={namespace:url?new URL(url).origin:'local-import',...(item.id!=null?{id:String(item.id)}:{url}),...(url?{url}:{})};
    const date=publicationDate(item);
    const a={source:sourceIdentity,kind,categoryIds:ids,title:item.title,publishTime:date.value,provenance:{manifest:path.basename(file),partial:source.status==='partial'||category.status==='partial',timeDefaulted:date.defaulted,...(item._resourceAudit?{resourceAudit:importAudit(item._resourceAudit)}:{})}};
    if(item.thumbImg)a.cover={url:item.thumbImg};
    if(kind==='body'){if(typeof item.content!=='string'||!item.content.trim())throw error('MANIFEST_UNSUPPORTED','正文为空或非文本');const html=path.join(contentDir,articles.length+'.html');bodies.push({html,content:item.content});a.htmlFile=path.relative(dir,html).split(path.sep).join('/');}else a.remoteUrl=item.remoteUrl||item.url;
    articles.push(a);
   }
  }
 }
 const value=normalize({schemaVersion:1,target,identity,publication,articles});ensure(contentDir);for(const b of bodies)fs.writeFileSync(b.html,b.content,{flag:'wx'});newJson(out,value);return {status:'completed',out:path.resolve(out),count:articles.length,partialAccepted:acceptPartial,timeDefaulted:articles.filter(a=>a.provenance.timeDefaulted).length};
}
module.exports={importManifest,publicationDate};
