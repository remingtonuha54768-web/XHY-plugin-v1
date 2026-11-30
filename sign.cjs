// Derived from public frontend version 5.8.0.0914.1137. No HTTP requests are made.
const fs = require('node:fs');
const crypto = require('node:crypto');
function emojiEncode(e) { return e.replace(/(?:\uD83D[\uDE00-\uDE4F])|(?:\uD83C[\uDF00-\uDFFF]|\uD83D[\uDC00-\uDDFF])|(?:\uD83D[\uDE80-\uDEFF])|(?:\uD83C[\uDDE0-\uDDFF])|[\u2600-\u26FF]|[\u2700-\u27BF]|(?:\uD83E[\uDD00-\uDDFF])|(?:\uD83E[\uDE70-\uDEFF])|[\uFE00-\uFE0F]|(?:[\uD840-\uD868][\uDC00-\uDFFF]|\uD869[\uDC00-\uDEDF])|(?:\uD869[\uDF00-\uDFFF]|[\uD86A-\uD86C][\uDC00-\uDFFF]|\uD86D[\uDC00-\uDF3F])|(?:\uD86D[\uDF40-\uDFFF]|\uD86E[\uDC00-\uDC1F])|(?:\uD86E[\uDC20-\uDFFF]|[\uD86F-\uD872][\uDC00-\uDFFF]|\uD873[\uDC00-\uDEAF])|(?:\uD873[\uDEB0-\uDFFF]|[\uD874-\uD879][\uDC00-\uDFFF]|\uD87A[\uDC00-\uDFEF])|(?:[\uD880-\uD883][\uDC00-\uDFFF]|\uD884[\uDC00-\uDF4F])|(?:\uD884[\uDF50-\uDFFF]|[\uD885-\uD887][\uDC00-\uDFFF]|\uD888[\uDC00-\uDFAF])/g,(function(e){return encodeURIComponent(e)})); }
function genSignStr(params) {
  if (typeof params === 'string') params = JSON.parse(params);
  const obj = {...(params || {})};
  const parts = [];
  for (const key of Object.keys(obj).sort()) {
    const value = obj[key];
    if (Number.isNaN(value) || value == null || value === '' || String(value).length === 0 || /^\s*$/.test(value)) continue;
    parts.push(key + '=' + (typeof value === 'object' ? JSON.stringify(value) : value));
  }
  return emojiEncode(parts.join('&'));
}
function sign(params, timestamp = Date.now(), secret = process.env.SHY_SIGN_SECRET || 'KKFSn7jU') {
  return {sign: crypto.createHash('md5').update(genSignStr(params) + timestamp + secret, 'utf8').digest('hex'), signTimeStamp: String(timestamp)};
}
if (require.main === module) {
  if (process.argv[2] === '--self-test') {
    const input = {shId:'216',page:1,size:100,keyword:'',memberType:2,searchCondition:[]};
    if (sign(input,1789881252901,'KKFSn7jU').sign !== '80716e67124acf6d9aec7710b7967194') throw Error('Reference signature mismatch');
    if (genSignStr({empty:[],zero:0,no:false,text:'  ',obj:{},none:null}) !== 'no=false&obj={}&zero=0') throw Error('Empty-value mismatch');
    if (genSignStr({x:'😀'}) !== 'x=%F0%9F%98%80') throw Error('Emoji mismatch');
    console.log('PASS: reference signature, empty values, emoji');
  } else {
    if (!process.argv[2]) throw Error('Usage: node sign.cjs payload.json | --self-test');
    const params = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/,''));
    console.log(JSON.stringify(sign(params), null, 2));
  }
}
module.exports = {sign,genSignStr};
