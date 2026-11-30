import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from '../protocol/errors.js';
import { parseJson } from '../protocol/json.js';
export const MAX_JSON_BYTES = 1024 * 1024;
export function packagePath(root, relative) {
    if (!relative || relative.includes('\\') || relative.includes(':') || relative.startsWith('/') ||
        relative.split('/').some(part => !part || part === '.' || part === '..' || /[\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
        fail('manifestInvalid', '模块文件路径必须是包内相对路径');
    }
    const base = path.resolve(root);
    let current = base;
    // Checking each segment also rejects directory junctions, not just final-file symlinks.
    if (fs.lstatSync(base).isSymbolicLink())
        fail('manifestInvalid', '模块包根不能是链接');
    for (const part of relative.split('/')) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink())
            fail('manifestInvalid', '模块文件不能经过链接');
    }
    return current;
}
export function readJson(file) {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_JSON_BYTES)
        fail('inputInvalid', 'JSON 文件超过预算或不是普通文件');
    const bytes = fs.readFileSync(file);
    if (bytes.length > MAX_JSON_BYTES)
        fail('inputInvalid', 'JSON 文件超过预算');
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    }
    catch {
        fail('inputInvalid', 'JSON 文件不是有效 UTF-8');
    }
    return parseJson(text);
}
export function packageFiles(root) {
    const files = Object.create(null);
    let bytes = 0;
    let entries = 0;
    function walk(relative) {
        if (relative.split('/').length > 32)
            fail('manifestInvalid', '模块目录层级超过预算');
        const dir = relative ? packagePath(root, relative) : path.resolve(root);
        if (fs.lstatSync(dir).isSymbolicLink())
            fail('manifestInvalid', '模块包不能包含链接');
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
            if (++entries > 4096)
                fail('manifestInvalid', '模块目录项超过预算');
            const name = relative ? relative + '/' + entry.name : entry.name;
            const full = packagePath(root, name);
            if (entry.isDirectory()) {
                walk(name);
                continue;
            }
            if (!entry.isFile())
                fail('manifestInvalid', '模块包只接受普通文件');
            const stat = fs.statSync(full);
            bytes += stat.size;
            if (Object.keys(files).length >= 1024 || bytes > 32 * 1024 * 1024)
                fail('manifestInvalid', 'F1 模块包超过检查预算');
            const content = fs.readFileSync(full);
            if (content.length !== stat.size)
                fail('versionMismatch', '检查期间模块文件发生变化');
            files[name] = createHash('sha256').update(content).digest('hex');
        }
    }
    walk('');
    return files;
}
