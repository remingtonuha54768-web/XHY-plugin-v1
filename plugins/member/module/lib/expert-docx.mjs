// Zero-dependency pure-JS ZIP + OOXML Word table marker patcher.
import fs from 'node:fs';
import zlib from 'node:zlib';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function readZipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('无效 ZIP/DOCX 文件：未找到 EOCD');
  const cdCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('无效 ZIP 中央目录头');
    const method = buf.readUInt16LE(pos + 10);
    const modTime = buf.readUInt16LE(pos + 12);
    const modDate = buf.readUInt16LE(pos + 14);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('无效 ZIP 本地文件头：' + name);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const rawComp = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? Buffer.from(rawComp) : method === 8 ? zlib.inflateRawSync(rawComp) : null;
    if (!data) throw new Error('不支持的 ZIP 压缩方式：' + method);
    entries.push({ name, method, modTime, modDate, data });
  }
  return entries;
}

export function writeZipEntries(entries) {
  const localChunks = [];
  const cdChunks = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const useDeflate = e.method === 8 || e.method === undefined;
    const comp = useDeflate ? zlib.deflateRawSync(data) : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const modTime = e.modTime ?? 0;
    const modDate = e.modDate ?? 0x5421;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(modTime, 10);
    lfh.writeUInt16LE(modDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(comp.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localChunks.push(lfh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(modTime, 12);
    cd.writeUInt16LE(modDate, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    cdChunks.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + comp.length;
  }
  const cdBuf = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localChunks, cdBuf, eocd]);
}

function escapeXml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function findBalancedTags(xml, tagName) {
  const openRe = new RegExp(`<${tagName}(?:\\s[^>]*)?>|<\\/${tagName}>`, 'g');
  const spans = [];
  let depth = 0;
  let start = -1;
  let m;
  while ((m = openRe.exec(xml)) !== null) {
    const tok = m[0];
    if (tok.startsWith('</')) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        spans.push({ start, end: openRe.lastIndex, xml: xml.slice(start, openRe.lastIndex) });
        start = -1;
      }
    } else if (tok.endsWith('/>')) {
      if (depth === 0) spans.push({ start: m.index, end: openRe.lastIndex, xml: tok });
    } else {
      if (depth === 0) start = m.index;
      depth += 1;
    }
  }
  return spans;
}

function extractText(fragment) {
  let out = '';
  for (const m of fragment.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) out += m[1];
  return out;
}

function gridCells(trXml) {
  let col = 0;
  const gb = /<w:gridBefore\b[^>]*\bw:val="(\d+)"/.exec(trXml);
  if (gb) col += Number(gb[1]);
  const cells = [];
  for (const tc of findBalancedTags(trXml, 'w:tc')) {
    const gs = /<w:gridSpan\b[^>]*\bw:val="(\d+)"/.exec(tc.xml);
    const span = gs ? Number(gs[1]) : 1;
    cells.push({ start: col, span, tc });
    col += span;
  }
  return cells;
}

function patchCellXml(tcXml, mode, text, paragraphIdx = -1) {
  const escaped = escapeXml(text);
  const runXml = `<w:r><w:t xml:space="preserve">${escaped}</w:t></w:r>`;
  const paragraphs = findBalancedTags(tcXml, 'w:p');
  if (mode === 'replace' || paragraphs.length === 0) {
    const tcPr = findBalancedTags(tcXml, 'w:tcPr')[0];
    const pPr = paragraphs[0] ? findBalancedTags(paragraphs[0].xml, 'w:pPr')[0] : null;
    const openEnd = tcXml.indexOf('>') + 1;
    const openTag = tcXml.slice(0, openEnd);
    return `${openTag}${tcPr ? tcPr.xml : ''}<w:p>${pPr ? pPr.xml : ''}${runXml}</w:p></w:tc>`;
  }
  const idx = paragraphIdx < 0 ? paragraphs.length + paragraphIdx : paragraphIdx;
  if (idx < 0 || idx >= paragraphs.length) throw new Error(`paragraph index ${paragraphIdx} out of range in cell`);
  const targetP = paragraphs[idx];
  const closeIdx = targetP.xml.lastIndexOf('</w:p>');
  const patchedP = closeIdx >= 0
    ? targetP.xml.slice(0, closeIdx) + runXml + '</w:p>'
    : `<w:p>${runXml}</w:p>`;
  return tcXml.slice(0, targetP.start) + patchedP + tcXml.slice(targetP.end);
}

function applyStripBefore(xml, marker) {
  const body = findBalancedTags(xml, 'w:body')[0];
  if (!body) throw new Error('document body missing');
  const innerStart = body.xml.indexOf('>') + 1;
  const innerEnd = body.xml.lastIndexOf('</w:body>');
  const inner = body.xml.slice(innerStart, innerEnd);
  const ps = findBalancedTags(inner, 'w:p');
  for (const p of ps) {
    if (extractText(p.xml).trim() === marker) {
      const nextBody = body.xml.slice(0, innerStart) + inner.slice(p.start) + '</w:body>';
      return xml.slice(0, body.start) + nextBody + xml.slice(body.end);
    }
  }
  throw new Error('strip marker not found: ' + marker);
}

export function patchDocxTemplate(sourcePath, outPath, spec, { validateOnly = false } = {}) {
  const buf = fs.readFileSync(sourcePath);
  const entries = readZipEntries(buf);
  const docEntry = entries.find(e => e.name === 'word/document.xml');
  if (!docEntry) throw new Error('DOCX 缺少 word/document.xml');
  let xml = docEntry.data.toString('utf8');
  if (spec.stripBefore) xml = applyStripBefore(xml, String(spec.stripBefore));

  const placements = spec.placements;
  if (!Array.isArray(placements) || !placements.length) throw new Error('spec.placements 不能为空');
  const applied = [];

  for (const item of placements) {
    const mode = item.mode || 'replace';
    if (!['replace', 'append'].includes(mode)) throw new Error('placement.mode 只能是 replace 或 append');
    const text = String(item.text ?? '');
    if (!text) throw new Error('empty marker text');
    const tables = findBalancedTags(xml, 'w:tbl');
    const table = tables[item.table];
    if (!table) throw new Error(`table ${item.table} out of range`);
    const rows = findBalancedTags(table.xml, 'w:tr');
    const tr = rows[item.row];
    if (!tr) throw new Error(`row ${item.row} out of range in table ${item.table}`);
    const cell = gridCells(tr.xml).find(c => c.start <= item.col && item.col < c.start + c.span);
    if (!cell) throw new Error(`no cell at table ${item.table} row ${item.row} col ${item.col}`);
    const patchedTc = patchCellXml(cell.tc.xml, mode, text, item.paragraph ?? -1);
    const patchedTr = tr.xml.slice(0, cell.tc.start) + patchedTc + tr.xml.slice(cell.tc.end);
    const patchedTbl = table.xml.slice(0, tr.start) + patchedTr + table.xml.slice(tr.end);
    xml = xml.slice(0, table.start) + patchedTbl + xml.slice(table.end);
    applied.push({ table: item.table, row: item.row, col: item.col, mode, text });
  }

  if (validateOnly) return { source: sourcePath, validated: true, placements: applied.length };
  docEntry.data = Buffer.from(xml, 'utf8');
  fs.writeFileSync(outPath, writeZipEntries(entries), { flag: 'wx', mode: 0o600 });
  return { source: sourcePath, output: outPath, applied };
}
