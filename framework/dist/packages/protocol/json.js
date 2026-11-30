import { createHash } from 'node:crypto';
import { fail } from './errors.js';
export function freezeJson(value) {
    if (value && typeof value === 'object') {
        Object.values(value).forEach(freezeJson);
        Object.freeze(value);
    }
    return value;
}
export function assertJson(value) {
    const ancestors = new Set();
    let count = 0;
    function visit(item, depth) {
        if (++count > 100_000 || depth > 64)
            fail('inputInvalid', 'JSON 结构超过预算');
        if (typeof item === 'string') {
            if (/[\uD800-\uDFFF]/u.test(item))
                fail('inputInvalid', 'JSON 字符串必须是完整 Unicode');
            return;
        }
        if (item === null || typeof item === 'boolean')
            return;
        if (typeof item === 'number') {
            if (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item))) {
                fail('inputInvalid', '非有限数或不安全整数；长 ID 请使用字符串');
            }
            return;
        }
        if (typeof item !== 'object' || ancestors.has(item))
            fail('inputInvalid', '仅接受无循环的 JSON 数据');
        if (!Array.isArray(item) && ![Object.prototype, null].includes(Object.getPrototypeOf(item))) {
            fail('inputInvalid', 'JSON 不接受自定义对象');
        }
        if (Object.getOwnPropertySymbols(item).length)
            fail('inputInvalid', 'JSON 不接受 Symbol 属性');
        ancestors.add(item);
        if (Array.isArray(item)) {
            for (let i = 0; i < item.length; i++) {
                const descriptor = Object.getOwnPropertyDescriptor(item, String(i));
                if (!descriptor || !('value' in descriptor) || !descriptor.enumerable)
                    fail('inputInvalid', 'JSON 数组不接受空洞或访问器');
                visit(descriptor.value, depth + 1);
            }
            if (Object.keys(item).length !== item.length)
                fail('inputInvalid', 'JSON 数组含额外属性');
        }
        else {
            if (Object.keys(item).some(key => /[\uD800-\uDFFF]/u.test(key)))
                fail('inputInvalid', 'JSON 字段名必须是完整 Unicode');
            for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(item))) {
                if (!('value' in descriptor) || !descriptor.enumerable)
                    fail('inputInvalid', 'JSON 不接受访问器或隐藏属性');
                visit(descriptor.value, depth + 1);
            }
        }
        ancestors.delete(item);
    }
    visit(value, 0);
}
export function canonicalJson(value) {
    assertJson(value);
    const encode = (item) => {
        if (item === null || typeof item !== 'object')
            return JSON.stringify(item);
        if (Array.isArray(item))
            return '[' + item.map(encode).join(',') + ']';
        return '{' + Object.keys(item).sort().map(key => JSON.stringify(key) + ':' + encode(item[key])).join(',') + '}';
    };
    return encode(value);
}
export function digest(value) {
    return createHash('sha256').update(canonicalJson(value)).digest('hex');
}
export function parseJson(text) {
    let value;
    try {
        value = JSON.parse(text);
    }
    catch {
        fail('inputInvalid', 'JSON 格式无效');
    }
    // JSON.parse discards duplicate keys. Scan valid JSON before trusting its decoded meaning.
    const objects = [];
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (char === '{' || char === '[')
            objects.push(char === '{' ? new Set() : null);
        else if (char === '}' || char === ']')
            objects.pop();
        else if (char === '"') {
            const start = i++;
            while (text[i] !== '"') {
                if (text[i] === '\\')
                    i++;
                i++;
            }
            let next = i + 1;
            while (/[\t\n\r ]/.test(text[next] ?? 'x'))
                next++;
            if (text[next] === ':') {
                const key = JSON.parse(text.slice(start, i + 1));
                const keys = objects.at(-1);
                if (keys.has(key))
                    fail('inputInvalid', 'JSON 不接受重复字段');
                keys.add(key);
            }
        }
    }
    assertJson(value);
    return value;
}
