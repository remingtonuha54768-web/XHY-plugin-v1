'use strict';
const {newJson}=require('./common.cjs');
function report(directory,out){const value=require('./run.cjs').status(directory);newJson(out,value);return {...value,out:require('node:path').resolve(out)};}
module.exports={report};
