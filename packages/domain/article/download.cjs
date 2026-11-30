'use strict';
const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
const {fs,path,sha,error,ensure,fileHash}=require('./common.cjs');
const {decodeData}=require('./resources.cjs');
const IMAGE={'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp','image/svg+xml':'.svg','image/bmp':'.bmp','image/tiff':'.tif','image/avif':'.avif'};
function mimeOf(prefix,claimed='',kind='attachment',name=''){
 const s=prefix.toString('utf8').trimStart();
 if(/^(?:<!doctype\s+html|<html|<head|<body|\{\s*")/i.test(s))throw error('RESOURCE_TYPE_MISMATCH','资源返回HTML/JSON，未上传');
 let mime=prefix.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':prefix[0]===255&&prefix[1]===216?'image/jpeg':/^GIF8[79]a/.test(s)?'image/gif':prefix.toString('ascii',0,4)==='RIFF'&&prefix.toString('ascii',8,12)==='WEBP'?'image/webp':/^(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(s)?'image/svg+xml':prefix.toString('ascii',4,8)==='ftyp'&&/avif|avis/.test(prefix.toString('ascii',8,24))?'image/avif':prefix.toString('ascii',0,2)==='BM'?'image/bmp':['49492a00','4d4d002a'].includes(prefix.subarray(0,4).toString('hex'))?'image/tiff':null;
 if(kind==='image'&&!mime)throw error('RESOURCE_TYPE_MISMATCH','不是可识别的图片文件');
 if(mime)return mime;
 if(s.startsWith('%PDF-'))return 'application/pdf';
 if(prefix.toString('hex',0,4)==='504b0304')return 'application/zip';
 if(prefix.toString('hex',0,8)==='d0cf11e0a1b11ae1')return 'application/msword';
 if(/^(?:Rar!|7z)/.test(s))return 'application/octet-stream';
 if(/\.(txt|csv|rtf)$/i.test(name)&&!prefix.includes(0))return 'text/plain; charset=utf-8';
 throw error('RESOURCE_TYPE_MISMATCH','不能确认附件类型');
}
async function download(spec,{directory,baseUrl,baseDir,fetcher=fetch,maxBytes,sourceHeaders={}}={}){
 ensure(directory);const kind=spec.kind||'attachment',limit=maxBytes||(kind==='image'?20:512)*1024*1024;
 let bytes,file,mime,name=spec.name||'',url=spec.url;
 const temp=path.join(directory,require('node:crypto').randomUUID()+'.partial');
 try{
  const inline=url?.startsWith('data:')?decodeData(url):null;
  if(url?.startsWith('data:')&&!inline)throw error('RESOURCE_TYPE_MISMATCH','不支持的data资源');
  if(inline){bytes=inline.bytes;mime=inline.mime;name='image'+(IMAGE[mime]||'');}
  else if(spec.file){file=path.resolve(baseDir||'.',spec.file);name||=path.basename(file);}
  else {
   if(!url||/^(?:#|javascript:|mailto:|tel:|file:)/i.test(url))throw error('RESOURCE_MISSING','资源地址不可解析');
   if(!/^https?:\/\//i.test(url)&&!baseUrl){file=path.resolve(baseDir||'.',url);name||=path.basename(file);}
   else{
    let current=new URL(url,baseUrl),response;
    const original=current.origin;
    for(let i=0;i<6;i++){
     if(!['http:','https:'].includes(current.protocol))throw error('RESOURCE_MISSING','不允许的资源协议');
     const headers=current.origin===original?{...sourceHeaders}:{};
     if(['console.shanghuiyidisk.com','pcweb.shanghuiyidisk.com','cdn.xiehuiyi.com'].includes(current.hostname))headers.Referer='https://www.shanghuiyi.com/console/';
     response=await fetcher(current.toString(),{redirect:'manual',headers,signal:AbortSignal.timeout(60000)});
     if([301,302,303,307,308].includes(response.status)){await response.body?.cancel();current=new URL(response.headers.get('location'),current);continue;}
     break;
    }
    if(!response?.ok||response.status>=300)throw error('RESOURCE_MISSING','资源下载失败或重定向过多');
    mime=(response.headers.get('content-type')||'').split(';')[0];
    const disposition=response.headers.get('content-disposition')||'';
    const dispositionName=/filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)?.[1]||/filename\s*=\s*"?([^";]+)/i.exec(disposition)?.[1];
    try{name||=dispositionName?decodeURIComponent(dispositionName.trim()):path.basename(decodeURIComponent(current.pathname))||'download';}catch{name||='download';}
    if(Number(response.headers.get('content-length'))>limit)throw error('RESOURCE_MISSING','资源超过本地大小预算');
    await pipeline(Readable.fromWeb(response.body),new Transform({transform(chunk,_enc,done){this.total=(this.total||0)+chunk.length;done(this.total>limit?error('RESOURCE_MISSING','资源超过大小预算'):null,chunk);}}),fs.createWriteStream(temp,{flags:'wx'}));file=temp;url=current.toString();
   }
  }
  if(bytes){if(bytes.length>limit)throw error('RESOURCE_MISSING','图片超过大小预算');fs.writeFileSync(temp,bytes,{flag:'wx'});file=temp;}
  if(!file||!fs.existsSync(file)||!fs.statSync(file).isFile()||fs.statSync(file).size>limit)throw error('RESOURCE_MISSING','本地资源缺失或大小超限');
  const fd=fs.openSync(file,'r'),prefix=Buffer.alloc(Math.min(65536,fs.statSync(file).size));try{fs.readSync(fd,prefix,0,prefix.length,0);}finally{fs.closeSync(fd);}
  mime=mimeOf(prefix,mime,kind,name);const digest=fileHash(file),out=path.join(directory,digest);
  if(!fs.existsSync(out))fs.copyFileSync(file,out,fs.constants.COPYFILE_EXCL);
  name=path.basename(name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(-120)||'download';
  if(kind==='image')name='image-'+digest.slice(0,20)+IMAGE[mime];
  else if(!/\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|rtf|wps)$/i.test(name))name+='.'+({'application/pdf':'pdf','application/zip':'zip','application/msword':'doc'}[mime]||'txt');
  return {assetId:digest,sha256:digest,bytes:fs.statSync(out).size,mime,name,file:out,kind};
 }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
}
module.exports={download,mimeOf};
