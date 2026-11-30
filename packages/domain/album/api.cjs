'use strict';
const apiRequest = () => { throw Error('必须注入相册请求通道'); };

function id(value) {
  if (!(typeof value === 'string' && /^\d+$/.test(value)) &&
      !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) throw Error('ID 缺失或精度不安全');
  return BigInt(value).toString();
}
function images(value) {
  if (!Array.isArray(value) || !value.length) throw Error('images 必须为非空 URL 数组');
  return value.map(v => {
    if (typeof v !== 'string') throw Error('图片必须为 URL 字符串');
    let u; try { u = new URL(v); } catch { throw Error('图片 URL 无效'); }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw Error('图片必须为无凭证的 HTTP(S) URL');
    return v; // 保留查询参数、重复图片和输入顺序。
  });
}
function dateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/.test(value)) throw Error('publishTime 格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss');
  const full = value.length === 10 ? value + ' 00:00:00' : value;
  const parsed = new Date(full.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,19).replace('T',' ') !== full) throw Error('publishTime 日期无效');
  return full;
}
function normalize(input, session) {
  const rows = Array.isArray(input) ? input : [input];
  if (!rows.length) throw Error('输入为空');
  const titles = new Set();
  return rows.map(r => {
    if (!r || typeof r !== 'object' || r.error) throw Error('输入记录无效或含 error');
    if (r.shId !== undefined && id(r.shId) !== id(session.shId)) throw Error('输入 shId 与会话不符');
    if (r.branchId !== undefined && id(r.branchId) !== id(session.branchId ?? '0')) throw Error('输入 branchId 与会话不符');
    if (typeof r.title !== 'string' || !r.title.trim()) throw Error('title 不能为空');
    if (titles.has(r.title)) throw Error('输入包含重复标题');
    titles.add(r.title);
    return {title:r.title, shootingTime:dateTime(r.publishTime), images:images(r.images), photoIds:[], stage:'planned'};
  });
}
async function detail(session, albumId, request = apiRequest) {
  albumId = id(albumId);
  const {data} = await request(session, 'get', '/album/' + albumId + '/detail', {});
  const a = data?.album;
  if (!a || id(a.id) !== albumId || id(a.shId) !== id(session.shId) ||
      (id(session.branchId ?? '0') !== '0' && id(a.branchId) !== id(session.branchId))) throw Error('相册详情归属不符');
  if (!Array.isArray(data.photoList)) throw Error('详情缺少 photoList');
  for (const p of data.photoList) if (id(p.albumId) !== albumId || id(p.shId) !== id(session.shId)) throw Error('图片归属不符');
  return data;
}
async function list(session, {page = 1, limit = 20, keyword = ''} = {}, request = apiRequest) {
  if (![page,limit].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('page/limit 必须为正整数');
  const {data} = await request(session, 'get', '/album/list', {page,limit,keyword});
  if (!Array.isArray(data?.list) || !/^\d+$/.test(String(data.count))) throw Error('相册列表响应无效');
  return data;
}
async function checkTitle(session, title, request) {
  // keyword 模糊命中也停止，留给调用者核对，避免静默重建或复用。
  const found = await list(session, {keyword:title, limit:100}, request);
  if (Number(found.count) || found.list.length) throw Error('发现匹配标题，请先核对已有相册：' + title);
}
async function prepare(session, input, request = apiRequest) {
  const records = normalize(input, session);
  for (const row of records) await checkTitle(session, row.title, request);
  return records;
}
async function addPhoto(session, photo, albumId, request) {
  const p = {photo,type:1,online:1};
  if (albumId !== undefined) p.albumId = id(albumId);
  const {data} = await request(session, 'form', '/album_photo/add', p);
  return id(data);
}
function verifyCreated(data, row, target) {
  const a = data.album, sorted = [...data.photoList].sort((x,y) => x.sortOrder-y.sortOrder);
  if (target && (id(a.shId) !== id(target.shId) || id(a.branchId) !== id(target.branchId ?? '0'))) throw Error('相册创建目标归属不符');
  if (a.title !== row.title || a.shootingTime !== row.shootingTime || a.publishStatus !== 0 || a.type !== 1 ||
      a.thumbImg !== row.images[0] || Number(a.photoCount) !== row.images.length || sorted.length !== row.images.length ||
      sorted.some((p,i) => id(p.id) !== row.photoIds[i] || p.photo !== row.images[i] || p.online !== 1)) throw Error('相册创建回查不一致');
}
async function create(session, records, {request = apiRequest, checkpoint = () => {}} = {}) {
  if (records.some(r => r.stage !== 'planned' || r.photoIds.length || r.albumId)) throw Error('禁止重放已有执行记录');
  for (const row of records) {
    await checkTitle(session, row.title, request);
    for (let i = 0; i < row.images.length; i++) {
      row.stage = 'adding-photo'; row.pendingIndex = i; checkpoint();
      row.photoIds.push(await addPhoto(session,row.images[i],undefined,request));
      row.stage = 'photo-added'; delete row.pendingIndex; checkpoint();
    }
    row.stage = 'creating'; checkpoint();
    const {data} = await request(session,'form','/album/addV2',{
      title:row.title,shootingTime:row.shootingTime,thumbImg:row.images[0],type:1,tagId:'',source:'',
      publishStatus:0,photoCount:row.images.length,addPhotoList:row.photoIds.join(',')
    });
    row.albumId = id(data?.id); row.stage = 'created'; checkpoint();
    verifyCreated(await detail(session,row.albumId,request),row,session);
    row.stage = 'verified'; checkpoint();
  }
}
async function append(session, row, {request = apiRequest, checkpoint = () => {}} = {}) {
  if (row.stage !== 'planned') throw Error('禁止重放已有执行记录');
  const before = await detail(session,row.albumId,request);
  if (before.album.type !== 1) throw Error('仅支持图片相册');
  row.beforePhotoIds = before.photoList.map(p => id(p.id));
  row.beforeCount = Number(before.album.photoCount);
  row.publishStatus = before.album.publishStatus; checkpoint();
  for (let i = 0; i < row.images.length; i++) {
    row.stage = 'adding-photo'; row.pendingIndex = i; checkpoint();
    row.photoIds.push(await addPhoto(session,row.images[i],row.albumId,request));
    row.stage = 'photo-added'; delete row.pendingIndex; checkpoint();
    const after = await detail(session,row.albumId,request);
    const p = after.photoList.find(p => id(p.id) === row.photoIds[i]);
    if (!p || p.photo !== row.images[i] || p.online !== 1) throw Error('添加图片回查不一致');
  }
  const after = await detail(session,row.albumId,request);
  const expected = [...row.beforePhotoIds,...row.photoIds].sort();
  if (JSON.stringify(after.photoList.map(p=>id(p.id)).sort()) !== JSON.stringify(expected) ||
      Number(after.album.photoCount) !== row.beforeCount + row.images.length || after.album.publishStatus !== row.publishStatus) throw Error('相册数量或状态回查不一致');
  row.stage = 'verified'; checkpoint();
}
async function publish(session, row, {request = apiRequest, checkpoint = () => {}} = {}) {
  if (row.stage !== 'planned') throw Error('禁止重放已有执行记录');
  const before = await detail(session,row.albumId,request);
  if (before.album.type !== 1) throw Error('仅支持图片相册');
  if (before.album.publishStatus !== 1) {
    row.stage = 'publishing'; checkpoint();
    await request(session,'form','/album/publish',{id:row.albumId,publishStatus:1,type:1});
  }
  const after = await detail(session,row.albumId,request);
  if (after.album.publishStatus !== 1 || after.album.shootingTime !== before.album.shootingTime ||
      after.album.title !== before.album.title || after.album.photoCount !== before.album.photoCount) throw Error('上线回查不一致');
  row.stage = 'verified'; checkpoint();
}
async function unpublish(session, row, {request = apiRequest, checkpoint = () => {}} = {}) {
  if (row.stage !== 'planned') throw Error('禁止重放已有执行记录');
  const before = await detail(session,row.albumId,request);
  if (before.album.type !== 1) throw Error('仅支持图片相册');
  if (before.album.publishStatus !== 0) {
    row.stage = 'unpublishing'; checkpoint();
    await request(session,'form','/album/publish',{id:row.albumId,publishStatus:0,type:1});
  }
  const after = await detail(session,row.albumId,request);
  if (after.album.publishStatus !== 0 || after.album.shootingTime !== before.album.shootingTime ||
      after.album.title !== before.album.title || after.album.photoCount !== before.album.photoCount) throw Error('下线回查不一致');
  row.stage = 'verified'; checkpoint();
}
module.exports = {id,images,dateTime,normalize,detail,list,prepare,create,append,publish,unpublish,verifyCreated};
