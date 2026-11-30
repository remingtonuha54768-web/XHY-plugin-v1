'use strict';
const path=require('node:path');
const {read,openRun,error}=require('./storage.cjs');
function capability(directory){
 const id=read(path.join(path.resolve(directory),'plan.json')).capabilityId;
 if(!['album.create','article.migrate','site.build'].includes(id))throw error('CONTRACT_UNRESOLVED','任务能力未注册');return id;
}
function open(directory){const name=capability(directory);return name==='site.build'?require('../../domain/site/run-storage.cjs').openRun(directory):openRun(directory,name);}
function runner(directory){const name=capability(directory);return name==='site.build'?require('../../domain/site/run.cjs'):name==='article.migrate'?require('../../domain/article/run.cjs'):require('../../domain/album/run.cjs');}
module.exports={capability,open,runner};
