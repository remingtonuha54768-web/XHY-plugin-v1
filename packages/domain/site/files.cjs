'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {error}=require('./common.cjs');
const sha256=b=>crypto.createHash('sha256').update(b).digest('hex');
function readBoundFile(baseDir,reference,limit=20*1024*1024) {
  if(!reference||typeof reference.path!=='string'||!/^[a-f0-9]{64}$/.test(reference.sha256))throw error('INVALID_INPUT','文件需要相对path和SHA-256');
  const name=reference.path;
  if(path.isAbsolute(name)||name.includes('\\')||name.includes(':')||name.split('/').some(x=>!x||['..','.','.git','.private','.codex','.agents'].includes(x)))throw error('INVALID_INPUT','文件路径必须位于方案根目录内');
  const root=fs.realpathSync(baseDir),full=path.resolve(root,name);
  if(!full.startsWith(root+path.sep))throw error('INVALID_INPUT','文件路径越界');
  let cursor=root;
  for(const part of name.split('/')){cursor=path.join(cursor,part);if(fs.lstatSync(cursor).isSymbolicLink())throw error('INVALID_INPUT','文件路径不能含符号链接或junction');}
  const actual=fs.realpathSync(full);
  if(!actual.startsWith(root+path.sep))throw error('INVALID_INPUT','文件实际路径越界');
  const fd=fs.openSync(actual,'r');let bytes;
  try {
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>limit)throw error('INVALID_INPUT','文件不是普通文件或超出大小上限');
    bytes=Buffer.alloc(stat.size);let offset=0;
    while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,null);if(!n)throw error('SOURCE_CHANGED','文件读取期间变化');offset+=n;}
    if(fs.fstatSync(fd).size!==stat.size)throw error('SOURCE_CHANGED','文件读取期间变化');
  } finally {fs.closeSync(fd);}
  if(sha256(bytes)!==reference.sha256)throw error('SOURCE_CHANGED','文件与方案声明哈希不符：'+name);
  return {path:name,sha256:reference.sha256,bytes:bytes.length,buffer:bytes};
}
module.exports={readBoundFile,sha256};
