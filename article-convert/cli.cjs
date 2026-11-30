'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{pathToFileURL}=require('node:url');
const ID='article.wechat-input', VERSION='1.0.0', MAX=512*1024;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const help=`公众号文章离线转换试迁移（无登录、网络请求或发布）
prepare --input 文章数组.json --sh-id 协会ID --category-id 栏目ID [可重复] --out-dir 新请求目录 [--branch-id ID] [--admin-id ID] [--publication draft|published] [--accept-partial]
install --framework 精确框架目录 --store 模块仓库 --python Python解释器
submit --framework 精确框架目录 --store 模块仓库 --request 请求目录 --run-dir 新任务目录 --submission-id 唯一标识
status|reconcile|cancel --framework 精确框架目录 --run-dir 任务目录
export --framework 精确框架目录 --run-dir 已完成任务 --out-dir 新产物目录
prepare 只冻结输入；submit 执行本地转换；export 只交付已验证的完成产物。最多 15 篇、请求 512 KiB；超限请拆批。partial 须显式接受；本入口为离线转换，不登录、不下载、不发布。`;
function fail(message){throw Object.assign(Error(message),{code:'INPUT_INVALID'});}
function safe(file){
  const full=path.resolve(file);let current=path.parse(full).root;
  for(const part of full.slice(current.length).split(path.sep).filter(Boolean)){
    if(/[. ]$/.test(part)||/[<>:"|?*\x00-\x1f]/.test(part)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))fail('路径含 Windows 别名或非法段');
    current=path.join(current,part);try{if(fs.lstatSync(current).isSymbolicLink())fail('路径不能经过链接或目录联接')}catch(e){if(e.code!=='ENOENT')throw e}
  }
  return full;
}
function bytes(file,max=MAX){
  file=safe(file);const fd=fs.openSync(file,'r');try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>max)fail('输入须为预算内的独立普通文件');
    const buffer=Buffer.alloc(max+1);let size=0,n;while(size<buffer.length&&(n=fs.readSync(fd,buffer,size,buffer.length-size,null)))size+=n;
    if(size>max)fail('输入超过预算');return buffer.subarray(0,size);
  }finally{fs.closeSync(fd)}
}
function parseJson(file,max){return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes(file,max)).replace(/^\uFEFF/,''));}
function write(file,value){const content=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value,null,2)+'\n');const fd=fs.openSync(safe(file),'wx',0o600);try{fs.writeFileSync(fd,content);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}return sha(content);}
function newDirectory(file){const full=safe(file);if(!fs.statSync(path.dirname(full)).isDirectory())fail('输出父目录须已存在');fs.mkdirSync(full);return full;}
function numeric(value){if(typeof value!=='string'||!/^\d{1,100}$/.test(value))fail('ID 须为十进制字符串');return value;}
function parse(args){
  const command=args.shift()||'help';if(['help','--help'].includes(command)){if(args.length)fail('help 不接受其他参数');return{command:'help',options:{}}}
  const common=['framework','run-dir'];
  const allowed={prepare:['input','sh-id','category-id','branch-id','admin-id','publication','accept-partial','out-dir'],install:['framework','store','python'],submit:['framework','store','request','run-dir','submission-id'],status:common,reconcile:common,cancel:common,export:[...common,'out-dir']}[command];
  if(!allowed)fail('未知命令；使用 help');const options={};
  while(args.length){const raw=args.shift();if(!raw.startsWith('--')||!allowed.includes(raw.slice(2)))fail('未知参数：'+raw);const key=raw.slice(2);
    if(key==='category-id'){const value=args.shift();if(!value||value.startsWith('--'))fail('category-id 缺少值');(options[key]||=[]).push(numeric(value));continue}
    if(Object.hasOwn(options,key))fail('重复参数：'+raw);
    if(key==='accept-partial'){options[key]=true;continue}const value=args.shift();if(!value||value.startsWith('--'))fail('参数缺少值：'+raw);options[key]=value;
  }
  const required={prepare:['input','sh-id','category-id','out-dir'],install:['framework','store','python'],submit:['framework','store','request','run-dir','submission-id'],status:common,reconcile:common,cancel:common,export:[...common,'out-dir']}[command];
  for(const key of required)if(!options[key])fail('需要 --'+key);return{command,options};
}
function prepare(options){
  const input=safe(options.input),records=parseJson(input);
  if(!Array.isArray(records)||!records.length||records.length>15)fail('每批需要 1—15 篇文章');
  const errorFile=path.join(path.dirname(input),path.basename(input,path.extname(input))+'.errors.json');
  let partial=false;if(fs.existsSync(errorFile)){const errors=parseJson(errorFile);if(!Array.isArray(errors))fail('errors 清单须为数组');partial=errors.length>0}
  if(partial&&!options['accept-partial'])fail('存在抓取失败记录，需要先核对并显式 --accept-partial');
  const publication=options.publication||'draft';if(!['draft','published'].includes(publication))fail('publication 无效');
  const identity={};for(const [option,key]of[['branch-id','branchId'],['admin-id','adminId']])if(options[option])identity[key]=numeric(options[option]);
  const value={records,shId:numeric(options['sh-id']),categoryIds:[...new Set(options['category-id'])],identity,publication,partial,acceptPartial:!!options['accept-partial']};
  const encoded=Buffer.from(JSON.stringify(value,null,2)+'\n');if(encoded.length>MAX)fail('转换请求超过 512 KiB，请拆批');
  const dir=newDirectory(options['out-dir']);
  const files={'input.json':write(path.join(dir,'input.json'),encoded),'profile.json':write(path.join(dir,'profile.json'),{schemaVersion:1,id:'article-input-pilot',modules:[{id:ID,version:VERSION,config:{}}],bindings:{}})};
  write(path.join(dir,'request.json'),{schemaVersion:1,kind:'xhy-article-conversion',files});
  return {status:'prepared',request:dir,count:records.length,partial,executionStarted:false};
}
function request(directory){
  const dir=safe(directory),record=parseJson(path.join(dir,'request.json'));
  if(record.schemaVersion!==1||record.kind!=='xhy-article-conversion'||JSON.stringify(Object.keys(record.files||{}).sort())!==JSON.stringify(['input.json','profile.json']))fail('请求清单不合法');
  for(const name of ['input.json','profile.json'])if(sha(bytes(path.join(dir,name)))!==record.files[name])fail('冻结请求内容已改变');
  const profile=parseJson(path.join(dir,'profile.json'));
  if(JSON.stringify(profile)!==JSON.stringify({schemaVersion:1,id:'article-input-pilot',modules:[{id:ID,version:VERSION,config:{}}],bindings:{}}))fail('请求不是本转换模块');
  return{input:path.join(dir,'input.json'),profile:path.join(dir,'profile.json')};
}
async function runtime(directory){
  const root=safe(directory),pkg=parseJson(path.join(root,'package.json'));
  if(pkg.name!=='@xhy/framework'||pkg.version!=='0.10.0')fail('本试迁移需要显式保留的 framework 0.10.0');
  const load=p=>import(pathToFileURL(safe(path.join(root,p))).href);
  const [registry,tasks,recovery,binding]=await Promise.all([load('dist/packages/registry/store.js'),load('dist/packages/supervisor/tasks.js'),load('dist/packages/supervisor/reconcile.js'),load('dist/packages/runtime/framework.js')]);
  return{...registry,...tasks,...recovery,...binding};
}
function ownTask(api,directory){const plan=api.loadPlan(directory);if(plan.module!==ID||plan.version!==VERSION||plan.operation!=='convert'||plan.identity||plan.simulation)fail('任务不是本地文章转换或属于其他版本');if(plan.frameworkDigest!==api.frameworkDigest())fail('框架摘要与原任务不匹配；请使用原精确执行器');return plan;}
function exportTask(api,directory,target){
  const plan=ownTask(api,directory),state=api.taskStatus(directory);
  if(state.status!=='completed'||state.cleanupStatus!=='verified'||state.unresolvedEffects)fail('仅可导出执行与清理均已确认的完成任务');
  const result=state.output;if(result?.schemaVersion!==1||!Number.isInteger(result.count)||result.count<1||result.count>15||!Array.isArray(result.files)||result.files.length!==result.count+1||state.artifacts.length!==result.files.length)fail('转换输出不完整');
  const paths=new Set(),refs=new Set(),files=[];
  for(const file of result.files){
    if(!/^(articles\.json|html\/[a-f0-9]{64}\.html)$/.test(file.path)||paths.has(file.path)||!/^artifact-[1-9]\d*$/.test(file.artifact?.artifactId)||refs.has(file.artifact.artifactId))fail('产物路径或引用重复/越界');
    const ref=state.artifacts.find(a=>a.artifactId===file.artifact.artifactId);
    if(!ref||['artifactId','sha256','bytes','mediaType'].some(k=>ref[k]!==file.artifact[k]))fail('输出引用未绑定已提交产物');
    const content=bytes(path.join(directory,'artifacts',ref.artifactId),1024*1024);
    if(content.length!==ref.bytes||sha(content)!==ref.sha256)fail('产物摘要变化');
    paths.add(file.path);refs.add(ref.artifactId);files.push({path:file.path,content});
  }
  const manifest=files.find(f=>f.path==='articles.json');if(!manifest)fail('缺少 articles.json');
  const articles=JSON.parse(manifest.content.toString('utf8'));
  if(articles.schemaVersion!==1||!Array.isArray(articles.articles)||articles.articles.length!==result.count||new Set(articles.articles.map(a=>a.htmlFile)).size!==result.count||articles.articles.some(a=>!paths.has(a.htmlFile)||a.htmlFile==='articles.json'))fail('文章与 HTML 产物集合不一致');
  // Validate every byte before claiming the destination. Publish the manifest
  // last: an interrupted export without articles.json is not a usable input.
  const out=newDirectory(target);fs.mkdirSync(path.join(out,'html'));
  for(const f of files.filter(f=>f.path!=='articles.json'))write(path.join(out,...f.path.split('/')),f.content);
  const stage=path.join(out,'.articles-'+crypto.randomUUID()+'.tmp');
  write(stage,manifest.content);
  // Publish fully flushed bytes with a no-replace operation. Both names are in
  // this new directory; failed publication leaves only inspectable local files.
  fs.linkSync(stage,safe(path.join(out,'articles.json')));fs.unlinkSync(stage);
  return{status:'exported',taskId:plan.taskId,input:path.join(out,'articles.json'),count:result.count,publication:articles.publication,acceptedPartialCrawl:articles.articles.some(a=>a.provenance.acceptedPartialCrawl),onlineVerified:false};
}
async function main(argv){
  const{command,options:o}=parse([...argv]);if(command==='help')return{help};if(command==='prepare')return prepare(o);
  const api=await runtime(o.framework);
  if(command==='install'){
    const store=new api.ModuleStore(safe(o.store));if(!fs.existsSync(store.root))store.initialize();
    return{status:'installed',installation:store.install(path.join(__dirname,'module'),{executable:safe(o.python)})};
  }
  if(command==='submit')return api.submitTask({store:safe(o.store),...request(o.request),module:ID,operation:'convert',runDir:safe(o['run-dir']),submissionId:o['submission-id']});
  const directory=safe(o['run-dir']);ownTask(api,directory);
  if(command==='export')return exportTask(api,directory,o['out-dir']);
  return command==='status'?api.taskStatus(directory):command==='reconcile'?api.reconcileTask(directory):api.cancelTask(directory);
}
module.exports={main,parse,prepare,request,exportTask};
