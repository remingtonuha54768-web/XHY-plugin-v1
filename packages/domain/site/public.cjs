'use strict';
const {error}=require('./common.cjs');
// Fields witnessed in saved requests and returned configuration; metadata is never sent back.
const FIELDS={
  global:{appletCodeSwitch:'number',articleShowType:'number',floatImage:'string',floatLink:'string',menuAside:'number',menuStyleType:'number',themeColor:'string',openGrayStyle:'boolean',viewDisplay:'boolean',showForeword:'boolean',toppingColor:'boolean',titleBackImg:'string',titleStyle:'number',globalBgImg:'string',floatType:'number',flipSpeed:'number',themeWidth:'number',moduleStyle:'string'},
  head:{logo:'string',showWeather:'boolean',navType:'number',bgImg:'string',headHeight:'number',navFont:'string',navFontSize:'number',navSingleWidth:'number',navWidth:'number',pcWebShowLogin:'boolean',canUserApply:'boolean',bgColor:'string',fontColor:'string',pcWebShowSearch:'boolean',showMemberCount:'boolean'},
  foot:{showContact:'boolean',recordNo:'string',copyright:'string',zhCopyright:'string',qrCode:'string',qrCodeTitle:'string',minaCode:'string',minaCodeTitle:'string',videoQrCode:'string',videoQrCodeTitle:'string',tikTokQrCode:'string',tikTokQrCodeTitle:'string',showTechnicalSupport:'string',showSuggest:'boolean',botType:'number',policeNo:'string',mobile:'string',fax:'string',address:'string',email:'string',bgColor:'string',customerContent:'string'}
};
const NUMERIC_STRINGS={global:['appletCodeSwitch'],head:['navFontSize','navSingleWidth']};
FIELDS.global.allowCopy='boolean';
// Current frontend defaults, with flipSpeed expressed in seconds (UI says default 2s).
// 990/1137 readback confirmed these values and server-supplied showMemberCount/showContact.
const DEFAULTS={
  global:{appletCodeSwitch:3,articleShowType:1,floatImage:'',floatLink:'',menuAside:1,menuStyleType:1,themeColor:'#38809F',openGrayStyle:false,allowCopy:true,viewDisplay:true,showForeword:true,toppingColor:false,titleBackImg:'',titleStyle:1,globalBgImg:'',floatType:1,flipSpeed:2,themeWidth:1200,moduleStyle:'{"verticalSpacing":10}'},
  head:{logo:'',showWeather:false,showMemberCount:false,navType:1,bgImg:'',headHeight:50,navFont:'Microsoft YaHei',navFontSize:14,navSingleWidth:'',navWidth:1,pcWebShowLogin:false,canUserApply:false,bgColor:'',fontColor:'',pcWebShowSearch:false},
  foot:{botType:1,minaCode:'',minaCodeTitle:'',qrCode:'',qrCodeTitle:'',tikTokQrCode:'',tikTokQrCodeTitle:'',videoQrCode:'',videoQrCodeTitle:'',mobile:'',fax:'',email:'',address:'',zhCopyright:'',copyright:'',recordNo:'',policeNo:'',showTechnicalSupport:'1',showSuggest:false,showContact:true,customerContent:'',bgColor:''}
};
function valid(section,key,value){return section==='head'&&key==='navSingleWidth'&&value===''||typeof value===FIELDS[section][key]&&(typeof value!=='number'||Number.isFinite(value));}
function expected(section,current,patch){const out={...current,...patch};if(section==='head'&&out.navSingleWidth===''){if(Object.hasOwn(current||{},'navSingleWidth'))out.navSingleWidth=current.navSingleWidth;else delete out.navSingleWidth;}return out;}
function normalize(section,patch){
  const out=structuredClone(patch);
  for(const key of NUMERIC_STRINGS[section]||[])if(typeof out[key]==='string'&&/^\d+$/.test(out[key])&&Number.isSafeInteger(Number(out[key])))out[key]=Number(out[key]);
  return out;
}
function htmlUrl(value,shId){
  return typeof value==='string'&&value.startsWith('https://console.shanghuiyidisk.com/shy/'+shId+'/fullInput/')&&/^https:\/\/console\.shanghuiyidisk\.com\/shy\/[0-9]+\/fullInput\/[A-Za-z0-9_./-]+\.txt$/.test(value)&&!value.split('/').some(v=>v==='.'||v==='..');
}
function build(section,current,patch,target,{htmlBound=false,initialize=false}={}){
  if(!Object.hasOwn(FIELDS,section))return {reason:'此公共配置保存契约尚未开放'};
  if(initialize){if(current!==null)return {reason:'初始化只适用于明确返回null的配置'};current=structuredClone(DEFAULTS[section]);}
  if(!current||typeof current!=='object'||Array.isArray(current))return {reason:'仅支持已有完整公共配置；不猜测新配置默认值'};
  const fields=FIELDS[section],normalized=normalize(section,patch);
  if(Object.keys(normalized).some(k=>!Object.hasOwn(fields,k)))return {reason:'patch包含尚无可回查保存契约的字段'};
  if(section==='head'&&normalized.navSingleWidth===''&&typeof current.navSingleWidth==='number')return {reason:'服务端空字符串保留已有导航宽度，不能据此清除；请保留旧值或指定明确数字'};
  const merged={...current,...normalized},params={...target};
  if(section==='foot'){
    const changed=Object.hasOwn(normalized,'customerContent')&&normalized.customerContent!==current.customerContent;
    if((merged.botType===5||changed)&&!htmlBound&&!(merged.botType!==5&&normalized.customerContent===''))return {reason:'自定义页尾及内容修改需要显式绑定kind=html资源；普通页尾可清空旧自定义内容'};
  }
  for(const [key,type]of Object.entries(fields)){
    if(section==='head'&&key==='navSingleWidth'&&!Object.hasOwn(merged,key))merged[key]='';
    if(section==='global'&&key==='allowCopy'&&!Object.hasOwn(merged,key))continue;
    if(section==='head'&&key==='navSingleWidth'){
      if(!valid(section,key,merged[key]))return {reason:'导航单项宽度需要数字或空字符串'};
      params[key]=merged[key];continue;
    }
    if(!Object.hasOwn(current,key))return {reason:'已有配置缺少已知可写字段，须先补齐读取契约：'+key};
    if(typeof merged[key]!==type||(type==='number'&&!Number.isFinite(merged[key])))return {reason:'字段编码或null归一化尚未证实：'+key};
    params[key]=merged[key];
  }
  return {patch:initialize?Object.fromEntries(Object.entries(params).filter(([k])=>!['shId','siteId'].includes(k))):normalized,params,request:{method:'json',path:'/infoApp/web/update'+({global:'Global',head:'Head',foot:'Foot'}[section])+'Setting',params}};
}
function view(value){
  if(value===null)return null;
  const {updateTime,...rest}=value;return rest;
}
function validateParams(section,params){
  const fields=FIELDS[section];if(!fields||Object.keys(params).some(k=>!['shId','siteId',...Object.keys(fields)].includes(k)))throw error('CONTRACT_UNRESOLVED','公共保存参数未被已知契约覆盖');
  for(const k of Object.keys(fields))if(!(section==='global'&&k==='allowCopy'&&!Object.hasOwn(params,k))&&!valid(section,k,params[k]))throw error('INVALID_INPUT','公共保存需要完整且编码明确的字段');
  if(section==='foot'&&params.botType===5&&!htmlUrl(params.customerContent,params.shId))throw error('CONTRACT_UNRESOLVED','自定义页尾需要目标协会fullInput资源地址');
}
module.exports={FIELDS,DEFAULTS,expected,normalize,build,view,validateParams,htmlUrl};
