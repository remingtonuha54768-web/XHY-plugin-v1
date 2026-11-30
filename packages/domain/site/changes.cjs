'use strict';
const {canonical}=require('../../core/values.cjs');
const equal=(a,b)=>canonical(a)===canonical(b);
const cell=(value,key)=>Object.hasOwn(value,key)?{present:true,value:value[key]}:{present:false};
function diff(before,after){return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().flatMap(key=>equal(cell(before,key),cell(after,key))?[]:[{field:key,before:cell(before,key),after:cell(after,key)}]);}
// Pure decision helper; does not restore or send requests. Arrays are atomic values.
function restoreFields(before,written,current,fields=[...new Set([...Object.keys(before),...Object.keys(written)])]){
  return fields.map(field=>{
    const b=cell(before,field),w=cell(written,field),c=cell(current,field);
    return {field,before:b,written:w,current:c,decision:equal(c,b)?'skip':equal(c,w)?'restore':'conflict'};
  });
}
module.exports={equal,cell,diff,restoreFields};
