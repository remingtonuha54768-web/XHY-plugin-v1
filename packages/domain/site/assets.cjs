'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {error,keys,integer}=require('./common.cjs');
function metadata(b) {
  if(b.length>=24 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) && b.toString('ascii',12,16)==='IHDR') return {format:'png',width:b.readUInt32BE(16),height:b.readUInt32BE(20)};
  if(b.length>=10 && ['GIF87a','GIF89a'].includes(b.toString('ascii',0,6))) return {format:'gif',width:b.readUInt16LE(6),height:b.readUInt16LE(8)};
  if(b.length>=4 && b[0]===255 && b[1]===216) {
    let i=2;
    while(i+3<b.length) {
      if(b[i++]!==255) break;
      while(b[i]===255)i++;
      const marker=b[i++];
      if(marker===217||marker===218) break;
      if(marker===1 || (marker>=208&&marker<=215))continue;
      if(i+2>b.length)break;
      const n=b.readUInt16BE(i);if(n<2||i+n>b.length)break;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&n>=8) return {format:'jpeg',width:b.readUInt16BE(i+5),height:b.readUInt16BE(i+3)};
      i+=n;
    }
    throw error('INVALID_ASSET','JPEG 缺少可读取尺寸');
  }
  const text=b.toString('utf8');
  if(/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)?<svg\b/i.test(text)) {
    const tag=text.match(/<svg\b[^>]*>/i)[0],attrs={};
    for(const m of tag.matchAll(/\b(width|height|viewBox)\s*=\s*(["'])(.*?)\2/g))attrs[m[1]]=m[3];
    const dimension=x=>/^\d+(?:\.\d+)?(?:px)?$/.test(x||'')?Number(x.replace(/px$/,'')):null;
    const viewBox=attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
    return {format:'svg',width:dimension(attrs.width),height:dimension(attrs.height),viewBox:viewBox?.length===4&&viewBox.every(Number.isFinite)?viewBox:null,renderVerified:false};
  }
  throw error('UNSUPPORTED_ASSET','目前只读取 PNG/JPEG/GIF/SVG 元数据；不按扩展名猜测格式');
}
async function inspectAsset(input,deps={}) {
  keys(input,['file','url','role','maxBytes'],'asset');
  if(Boolean(input.file)===Boolean(input.url))throw error('INVALID_INPUT','file/url 必须且只能选一个');
  if(input.role!==undefined&&!['official-logo','photo','generated-decoration','design-mark','other'].includes(input.role))throw error('INVALID_INPUT','资源角色无效');
  const limit=integer(input.maxBytes,20*1024*1024,50*1024*1024,'maxBytes');let b,source;
  if(input.file) {
    if(typeof input.file!=='string')throw error('INVALID_INPUT','file 必须为路径字符串');
    source=path.resolve(input.file);const fd=fs.openSync(source,'r');
    try {const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>limit)throw error('INVALID_ASSET','资源不是普通文件或超过大小上限');b=Buffer.alloc(stat.size);let read=0;while(read<b.length){const n=fs.readSync(fd,b,read,b.length-read,null);if(!n)throw error('SOURCE_CHANGED','资源读取期间变化');read+=n;}if(fs.fstatSync(fd).size!==stat.size)throw error('SOURCE_CHANGED','资源读取期间变化');}
    finally{fs.closeSync(fd);}
  } else {
    const u=new URL(input.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw error('INVALID_INPUT','URL 仅支持无凭证 HTTP(S)');source=u.href;
    const r=await(deps.fetcher||fetch)(source,{redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!r.ok||!r.body)throw error('RESOURCE_UNAVAILABLE','资源下载失败');
    const chunks=[];let bytes=0;
    for await(const part of r.body){bytes+=part.length;if(bytes>limit)throw error('INVALID_ASSET','资源超过大小上限');chunks.push(Buffer.from(part));}
    b=Buffer.concat(chunks);
  }
  const meta=metadata(b);
  if(meta.width!==null&&(!Number.isFinite(meta.width)||meta.width<=0)||meta.height!==null&&(!Number.isFinite(meta.height)||meta.height<=0))throw error('INVALID_ASSET','图像尺寸无效');
  return {schemaVersion:'site-asset/v1',source,role:input.role||'other',bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex'),...meta,aspectRatio:meta.width&&meta.height?meta.width/meta.height:null,decoded:false,uploaded:false,warnings:['仅元数据与字节核验，不证明完整图像可解码、SVG安全或浏览器动画可运行。资源角色由输入声明，不代表正式Logo归属已核验。']};
}
module.exports={inspectAsset,metadata};
