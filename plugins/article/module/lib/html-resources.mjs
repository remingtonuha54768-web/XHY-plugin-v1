// Zero-dependency HTML resource scanner, rewriter and media sniffer for isolated article@2.0.0 workers.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FILE_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv|rtf|wps)(?:[?#]|$)/i;
const IMAGE_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'image/tiff': '.tif',
  'image/avif': '.avif',
};
const IMAGE_ATTRS = new Set(['src', 'data-src', 'data-original', 'data-lazy-src', 'srcset', 'data-srcset']);
const UNSUPPORTED_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'video', 'audio']);

export function escHtml(s) {
  return String(s).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function parseSrcset(value) {
  const out = [];
  let pos = 0;
  while (pos < value.length) {
    while (/[\s,]/.test(value[pos] || '') && pos < value.length) pos++;
    const start = pos;
    while (pos < value.length && !/\s/.test(value[pos])) pos++;
    let url = value.slice(start, pos);
    const trailing = /,+$/.test(url);
    url = url.replace(/,+$/, '');
    let descriptor = '';
    if (!trailing) {
      const d = pos;
      while (pos < value.length && value[pos] !== ',') pos++;
      descriptor = value.slice(d, pos).trim();
    }
    if (value[pos] === ',') pos++;
    if (url) out.push({ url, descriptor });
  }
  return out;
}

export function decodeDataUri(url) {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(url);
  if (!m) return null;
  const encoded = m[2].replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length > 28 * 1024 * 1024) {
    throw new Error('base64 图片编码或大小无效');
  }
  const bytes = Buffer.from(encoded, 'base64');
  return { bytes, mime: m[1].toLowerCase(), sha256: sha256Buffer(bytes) };
}

export function sniffMime(prefix, kind = 'attachment', name = '') {
  const s = prefix.toString('utf8').trimStart();
  if (/^(?:<!doctype\s+html|<html|<head|<body|\{\s*")/i.test(s)) {
    throw new Error('资源返回 HTML/JSON，未上传');
  }
  let mime = null;
  if (prefix.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) mime = 'image/png';
  else if (prefix[0] === 255 && prefix[1] === 216) mime = 'image/jpeg';
  else if (/^GIF8[79]a/.test(s)) mime = 'image/gif';
  else if (prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  else if (/^(?:<\?xml[\s\S]*?\?>\s*)?<svg[\s>]/i.test(s)) mime = 'image/svg+xml';
  else if (prefix.toString('ascii', 4, 8) === 'ftyp' && /avif|avis/.test(prefix.toString('ascii', 8, 24))) mime = 'image/avif';
  else if (prefix.toString('ascii', 0, 2) === 'BM') mime = 'image/bmp';
  else if (['49492a00', '4d4d002a'].includes(prefix.subarray(0, 4).toString('hex'))) mime = 'image/tiff';

  if (kind === 'image' && !mime) throw new Error('不是可识别的图片文件');
  if (mime) return mime;
  if (s.startsWith('%PDF-')) return 'application/pdf';
  if (prefix.toString('hex', 0, 4) === '504b0304') return 'application/zip';
  if (prefix.toString('hex', 0, 8) === 'd0cf11e0a1b11ae1') return 'application/msword';
  if (/^(?:Rar!|7z)/.test(s)) return 'application/octet-stream';
  if (/\.(txt|csv|rtf)$/i.test(name) && !prefix.includes(0)) return 'text/plain';
  throw new Error('不能确认附件类型');
}

function unescapeBasicEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function parseTagAttributes(html, attrStart, attrEnd) {
  const attrs = [];
  let i = attrStart;
  while (i < attrEnd) {
    while (i < attrEnd && /[\s/]/.test(html[i])) i++;
    if (i >= attrEnd) break;
    const nameStart = i;
    while (i < attrEnd && !/[\s=/>]/.test(html[i])) i++;
    const name = html.slice(nameStart, i).toLowerCase();
    if (!name) { i++; continue; }
    while (i < attrEnd && /\s/.test(html[i])) i++;
    let value = '';
    if (i < attrEnd && html[i] === '=') {
      i++;
      while (i < attrEnd && /\s/.test(html[i])) i++;
      if (i < attrEnd && (html[i] === '"' || html[i] === "'")) {
        const quote = html[i++];
        const valStart = i;
        while (i < attrEnd && html[i] !== quote) i++;
        value = html.slice(valStart, i);
        if (i < attrEnd && html[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < attrEnd && !/[\s>]/.test(html[i])) i++;
        value = html.slice(valStart, i);
      }
    }
    attrs.push({ name, value, start: nameStart, end: i });
  }
  return attrs;
}

export function discoverHtmlResources(html, { baseUrl } = {}) {
  const refs = [];
  const unsupported = new Set();
  let text = '';
  let i = 0;
  let skipRawTag = null;

  while (i < html.length) {
    if (skipRawTag) {
      const closeRe = new RegExp(`</${skipRawTag}\\s*>`, 'ig');
      closeRe.lastIndex = i;
      const m = closeRe.exec(html);
      if (!m) break;
      i = m.index + m[0].length;
      skipRawTag = null;
      continue;
    }

    const lt = html.indexOf('<', i);
    if (lt === -1) {
      text += html.slice(i);
      break;
    }
    if (lt > i) text += html.slice(i, lt);

    // Comment
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      i = endComment === -1 ? html.length : endComment + 3;
      continue;
    }

    // Find end of tag (respecting quoted attribute values)
    let j = lt + 1;
    let quote = null;
    while (j < html.length) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }
    if (j >= html.length) break;

    const rawInside = html.slice(lt + 1, j);
    const trimmed = rawInside.trimStart();
    if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('?')) {
      i = j + 1;
      continue;
    }
    if (trimmed.startsWith('/')) {
      i = j + 1;
      continue;
    }

    const nameMatch = /^([A-Za-z][A-Za-z0-9:-]*)/.exec(trimmed);
    if (!nameMatch) {
      i = j + 1;
      continue;
    }
    const tagName = nameMatch[1].toLowerCase();
    const attrStart = lt + 1 + (rawInside.length - trimmed.length) + nameMatch[1].length;
    const attrs = parseTagAttributes(html, attrStart, j);

    if (UNSUPPORTED_TAGS.has(tagName)) {
      unsupported.add(tagName);
      if (tagName === 'script' || tagName === 'style') {
        if (!trimmed.endsWith('/')) skipRawTag = tagName;
        i = j + 1;
        continue;
      }
    }

    const hasDownload = attrs.some(a => a.name === 'download');
    for (const a of attrs) {
      if (a.name === 'style' && /url\s*\(/i.test(a.value)) {
        unsupported.add('css-url');
      }
      const isImage = tagName === 'img' && IMAGE_ATTRS.has(a.name);
      const isPoster = a.name === 'poster';
      const isAttachment = tagName === 'a' && a.name === 'href' && (FILE_EXT_RE.test(a.value) || hasDownload);
      if (!isImage && !isPoster && !isAttachment) continue;
      const values = a.name.includes('srcset') ? parseSrcset(a.value) : [{ url: a.value, descriptor: '' }];
      refs.push({
        occurrenceId: 'ref-' + refs.length,
        kind: isAttachment ? 'attachment' : 'image',
        attr: a.name,
        start: a.start,
        end: a.end,
        values: values.map(v => ({
          url: v.url,
          descriptor: v.descriptor,
          resolvedUrl: (() => {
            if (!baseUrl || v.url.startsWith('data:')) return v.url;
            try { return new URL(v.url, baseUrl).href; } catch { return v.url; }
          })(),
        })),
      });
    }
    i = j + 1;
  }

  return {
    refs,
    text: unescapeBasicEntities(text).replace(/\s+/gu, ''),
    unsupported: [...unsupported],
  };
}

export function rewriteHtmlResources(html, refs, resolveUrl) {
  const patches = refs.map(ref => ({
    start: ref.start,
    end: ref.end,
    value: ref.attr + '="' + escHtml(ref.values.map(v => (resolveUrl(v) + ' ' + v.descriptor).trim()).join(', ')) + '"',
  }));
  let out = html;
  for (const p of patches.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, p.start) + p.value + out.slice(p.end);
  }
  return out;
}

export function prepareLocalAsset(spec, { stageDir, baseDir, shId }) {
  const kind = spec.kind || 'attachment';
  const maxBytes = (kind === 'image' ? 20 : 50) * 1024 * 1024;
  fs.mkdirSync(stageDir, { recursive: true });

  // Existing COS URL belonging to the same chamber can be reused directly.
  if (spec.url && /^https:\/\//i.test(spec.url)) {
    const u = new URL(spec.url);
    if (
      ['console.shanghuiyidisk.com', 'pcweb.shanghuiyidisk.com', 'cdn.xiehuiyi.com'].includes(u.hostname) &&
      u.pathname.startsWith(`/shy/${shId}/`)
    ) {
      return { reuseUrl: u.toString(), kind };
    }
    throw new Error('隔离工作进程不支持直接抓取外网资源，请先本地化或预传至同协会 COS：' + spec.url);
  }

  let filePath;
  let rawName = spec.name || '';
  if (spec.url && spec.url.startsWith('data:')) {
    const decoded = decodeDataUri(spec.url);
    if (!decoded) throw new Error('不支持的 data 资源');
    if (decoded.bytes.length > maxBytes) throw new Error('内联图片超过大小上限');
    const ext = IMAGE_EXT[decoded.mime] || '.bin';
    filePath = path.join(stageDir, 'data-' + decoded.sha256.slice(0, 20) + ext);
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, decoded.bytes, { flag: 'wx', mode: 0o600 });
    rawName = 'image-' + decoded.sha256.slice(0, 20) + ext;
  } else {
    const relOrAbs = spec.file || spec.url;
    if (!relOrAbs || /^(?:#|javascript:|mailto:|tel:|file:)/i.test(relOrAbs)) {
      throw new Error('资源地址不可解析：' + String(relOrAbs ?? ''));
    }
    filePath = path.resolve(baseDir || '.', relOrAbs);
    rawName ||= path.basename(filePath);
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new Error('本地资源不存在：' + filePath);
  }
  const size = fs.statSync(filePath).size;
  if (size < 1 || size > maxBytes) throw new Error('本地资源为空或超过大小上限：' + filePath);

  const buf = fs.readFileSync(filePath);
  const mime = sniffMime(buf.subarray(0, Math.min(65536, buf.length)), kind, rawName);
  const sha256 = sha256Buffer(buf);
  let fileName = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(-120) || 'download';
  if (kind === 'image') {
    fileName = 'image-' + sha256.slice(0, 20) + (IMAGE_EXT[mime] || '.png');
  } else if (!FILE_EXT_RE.test(fileName)) {
    fileName += '.' + ({ 'application/pdf': 'pdf', 'application/zip': 'zip', 'application/msword': 'doc' }[mime] || 'txt');
  }
  const staged = path.join(stageDir, sha256 + '-' + fileName);
  if (!fs.existsSync(staged)) fs.copyFileSync(filePath, staged, fs.constants.COPYFILE_EXCL);
  return { filePath: staged, sha256, bytes: size, mime, fileName, kind };
}
