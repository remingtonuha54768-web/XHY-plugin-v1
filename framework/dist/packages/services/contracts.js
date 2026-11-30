import path from 'node:path';
import { contract, compileSchema, validate } from '../protocol/schema.js';
import { digest, freezeJson } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
const idField = { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,100}$' };
const digitsField = { type: 'string', pattern: '^[0-9]{1,20}$' };
const positiveDigitsField = { type: 'string', pattern: '^[1-9][0-9]{0,19}$' };
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const principal = { tenantId: idField, subjectId: idField };
const adminIdentityOutput = object({ shId: digitsField, branchId: digitsField, adminId: digitsField, chamberName: { type: 'string', maxLength: 200 }, version: { type: 'string', maxLength: 80 } }, ['shId', 'branchId', 'adminId']);
const adminRequestInput = object({
    method: { enum: ['get', 'form', 'json'] },
    path: { type: 'string', pattern: '^/[A-Za-z0-9_/-]+$', maxLength: 240 },
    params: { anyOf: [{ type: 'object' }, { type: 'array' }] },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
    invoiceSelection: {
        type: 'array', minItems: 1, maxItems: 100,
        items: object({
            notifyId: positiveDigitsField,
            outTradeNo: { type: 'string', minLength: 1, maxLength: 100 },
            invoiceStatus: { enum: [-1, 0] },
        }),
    },
}, ['method', 'path', 'params']);
const adminReadInput = object({
    method: { enum: ['get', 'form', 'json'] },
    path: { type: 'string', pattern: '^/[A-Za-z0-9_/-]+$', maxLength: 240 },
    params: { anyOf: [{ type: 'object' }, { type: 'array' }] },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
    allowedErrnos: {
        type: 'array',
        items: { type: 'integer', minimum: 1, maximum: 999999 },
        minItems: 1,
        maxItems: 8,
        uniqueItems: true,
    },
}, ['method', 'path', 'params']);
const adminWriteOutput = {
    oneOf: [object({
            errno: { const: 0 },
            errmsg: { type: 'string' },
            data: {},
            identity: object({ shId: digitsField, branchId: digitsField, adminId: digitsField }),
            invoiceVerification: {
                type: 'array', minItems: 1, maxItems: 100,
                items: object({ notifyId: positiveDigitsField, outTradeNo: { type: 'string', minLength: 1, maxLength: 100 },
                    invoiceStatus: { type: ['integer', 'null'] }, verified: { type: 'boolean' } }),
            },
        }, ['errno', 'data', 'identity']), object({ status: { const: 'blocked' }, reason: { type: 'string' } })],
};
const adminReadOutput = object({
    errno: { type: 'integer' },
    errmsg: { type: 'string' },
    data: {},
    identity: object({ shId: digitsField, branchId: digitsField, adminId: digitsField }),
}, ['errno', 'data', 'identity']);
const sha256Field = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const adminUploadInput = {
    oneOf: [
        object({
            kind: { const: 'cos' },
            filePath: { type: 'string', minLength: 1, maxLength: 1024 },
            typeName: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' },
            contentType: { type: 'string', pattern: '^[a-zA-Z0-9.+/-]{3,128}$' },
            fileName: { type: 'string', minLength: 1, maxLength: 255 },
            registerCosInfo: { type: 'boolean' },
            timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
        }, ['kind', 'filePath', 'typeName', 'contentType']),
        object({
            kind: { const: 'multipart' },
            path: { type: 'string', pattern: '^/[A-Za-z0-9_/-]+$', maxLength: 240 },
            fieldName: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' },
            filePath: { type: 'string', minLength: 1, maxLength: 1024 },
            contentType: { type: 'string', pattern: '^[a-zA-Z0-9.+/-]{3,128}$' },
            fileName: { type: 'string', minLength: 1, maxLength: 255 },
            params: { type: 'object' },
            timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
        }, ['kind', 'path', 'fieldName', 'filePath', 'contentType']),
    ],
};
const adminUploadOutput = {
    oneOf: [
        object({
            kind: { const: 'cos' },
            url: { type: 'string', pattern: '^https://' },
            key: { type: 'string', minLength: 1, maxLength: 1024 },
            fileName: { type: 'string', minLength: 1, maxLength: 255 },
            bytes: { type: 'integer', minimum: 1 },
            sha256: sha256Field,
            etag: { type: 'string', maxLength: 128 },
            registered: { type: 'boolean' },
            identity: object({ shId: digitsField, branchId: digitsField, adminId: digitsField }),
        }, ['kind', 'url', 'key', 'fileName', 'bytes', 'sha256', 'registered', 'identity']),
        object({
            kind: { const: 'multipart' },
            errno: { const: 0 },
            errmsg: { type: 'string' },
            data: {},
            fileName: { type: 'string', minLength: 1, maxLength: 255 },
            bytes: { type: 'integer', minimum: 1 },
            sha256: sha256Field,
            identity: object({ shId: digitsField, branchId: digitsField, adminId: digitsField }),
        }, ['kind', 'errno', 'data', 'fileName', 'bytes', 'sha256', 'identity']),
    ],
};
const superIdentityOutput = object({
    kind: { const: 'super' },
    scope: { enum: ['website', 'field-pool', 'all'] },
    shId: digitsField,
}, ['kind', 'scope']);
const superRequestInput = object({
    apiGroup: { enum: ['superAdmin', 'admin'] },
    method: { enum: ['get', 'form', 'json'] },
    path: { type: 'string', pattern: '^/[A-Za-z0-9_/-]+$', maxLength: 240 },
    params: { anyOf: [{ type: 'object' }, { type: 'array' }] },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
}, ['apiGroup', 'method', 'path', 'params']);
const superSslDeployInput = object({
    apiGroup: { const: 'sslDeploy' },
    siteId: positiveDigitsField,
    domain: { type: 'string', minLength: 3, maxLength: 253 },
    yunType: { type: 'string', minLength: 1, maxLength: 80 },
    certFile: { type: 'string', minLength: 1, maxLength: 1024 },
    keyFile: { type: 'string', minLength: 1, maxLength: 1024 },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
}, ['apiGroup', 'siteId', 'domain', 'yunType', 'certFile', 'keyFile']);
const superWriteInput = {
    oneOf: [superRequestInput, superSslDeployInput],
};
const superRequestOutput = object({
    errno: { const: 0 },
    errmsg: { type: 'string' },
    data: {},
    identity: superIdentityOutput,
}, ['errno', 'data', 'identity']);
const adminLedgerInput = {
    oneOf: [
        object({
            action: { const: 'acquire' },
            namespace: { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,64}$' },
            key: { type: 'string', minLength: 1, maxLength: 512 },
        }, ['action', 'namespace', 'key']),
        object({
            action: { const: 'put' },
            lockToken: { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,128}$' },
            entry: { type: 'object' },
        }, ['action', 'lockToken', 'entry']),
        object({
            action: { const: 'release' },
            lockToken: { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,128}$' },
        }, ['action', 'lockToken']),
    ],
};
const adminLedgerOutput = {
    oneOf: [
        object({
            action: { const: 'acquire' },
            lockToken: { type: 'string', pattern: '^[a-zA-Z0-9._-]{1,128}$' },
            existing: { anyOf: [{ type: 'object' }, { type: 'null' }] },
        }, ['action', 'lockToken', 'existing']),
        object({ action: { const: 'put' }, stored: { const: true } }, ['action', 'stored']),
        object({ action: { const: 'release' }, released: { const: true } }, ['action', 'released']),
    ],
};
export const serviceContracts = {
    'synthetic.identity/v1': { providerKind: 'synthetic-read', operation: 'identify', effect: 'none', input: object({}), output: object(principal) },
    'synthetic.request/v1': { providerKind: 'synthetic-read', operation: 'read', effect: 'externalRead', input: object({ key: idField }), output: object({ ...principal, key: idField, value: { type: 'string', maxLength: 4096 } }) },
    'xhy.identity/v1': { providerKind: 'xhy-admin', operation: 'identify', effect: 'none', input: object({}), output: adminIdentityOutput },
    'xhy.admin.read/v1': { providerKind: 'xhy-admin', operation: 'read', effect: 'externalRead', input: adminReadInput, output: adminReadOutput },
    'xhy.admin.write/v1': { providerKind: 'xhy-admin', operation: 'write', effect: 'externalWrite', input: adminRequestInput, output: adminWriteOutput },
    'xhy.admin.upload/v1': { providerKind: 'xhy-admin', operation: 'upload', effect: 'externalWrite', input: adminUploadInput, output: adminUploadOutput },
    'xhy.admin.ledger/v1': { providerKind: 'xhy-admin', operation: 'ledger', effect: 'none', input: adminLedgerInput, output: adminLedgerOutput },
    'xhy.super.read/v1': { providerKind: 'xhy-super', operation: 'read', effect: 'externalRead', input: superRequestInput, output: superRequestOutput },
    'xhy.super.write/v1': { providerKind: 'xhy-super', operation: 'write', effect: 'externalWrite', input: superWriteInput, output: superRequestOutput },
};
export function checkIdentity(value) {
    validate(contract('synthetic-identity'), value, '身份选择');
    return freezeJson(structuredClone(value));
}
export function checkProvider(value) {
    validate(contract('service-provider'), value, '平台服务提供者');
    const provider = value;
    if (provider.kind === 'synthetic-read') {
        if (!path.isAbsolute(provider.directory))
            fail('inputInvalid', '服务目录必须为绝对路径');
        return freezeJson({ ...provider, directory: path.resolve(provider.directory) });
    }
    if (provider.kind === 'xhy-super') {
        if (!path.isAbsolute(provider.credentialFile))
            fail('inputInvalid', '超管凭证文件路径必须为绝对路径');
        if (!path.isAbsolute(provider.protectScript))
            fail('inputInvalid', 'DPAPI 保护脚本必须为绝对路径');
        if (provider.chamberSessionDir !== undefined && !path.isAbsolute(provider.chamberSessionDir)) {
            fail('inputInvalid', '协会会话参考目录必须为绝对路径');
        }
        if (provider.deployPasswordFile !== undefined && !path.isAbsolute(provider.deployPasswordFile)) {
            fail('inputInvalid', 'SSL 部署口令凭据文件路径必须为绝对路径');
        }
        if (provider.allowedUploadDirs !== undefined) {
            for (const dir of provider.allowedUploadDirs) {
                if (!path.isAbsolute(dir))
                    fail('inputInvalid', 'allowedUploadDirs 每项必须为绝对路径');
            }
        }
        return freezeJson({
            ...provider,
            credentialFile: path.resolve(provider.credentialFile),
            protectScript: path.resolve(provider.protectScript),
            ...(provider.chamberSessionDir !== undefined ? { chamberSessionDir: path.resolve(provider.chamberSessionDir) } : {}),
            ...(provider.deployPasswordFile !== undefined ? { deployPasswordFile: path.resolve(provider.deployPasswordFile) } : {}),
            ...(provider.allowedUploadDirs !== undefined ? { allowedUploadDirs: provider.allowedUploadDirs.map(d => path.resolve(d)) } : {}),
        });
    }
    if (!path.isAbsolute(provider.sessionDir))
        fail('inputInvalid', '会话目录必须为绝对路径');
    if (!path.isAbsolute(provider.protectScript))
        fail('inputInvalid', 'DPAPI 保护脚本必须为绝对路径');
    if (provider.allowedUploadDirs !== undefined) {
        for (const dir of provider.allowedUploadDirs) {
            if (!path.isAbsolute(dir))
                fail('inputInvalid', 'allowedUploadDirs 每项必须为绝对路径');
        }
    }
    return freezeJson({
        ...provider,
        sessionDir: path.resolve(provider.sessionDir),
        protectScript: path.resolve(provider.protectScript),
        ...(provider.allowedUploadDirs !== undefined ? { allowedUploadDirs: provider.allowedUploadDirs.map(d => path.resolve(d)) } : {}),
    });
}
export function validateServiceValue(key, direction, value) {
    if (!Object.hasOwn(serviceContracts, key))
        fail('dependencyUnavailable', '未登记的受控服务接口');
    validate(compileSchema(serviceContracts[key][direction]), value, '服务 ' + direction);
}
export function checkBinding(binding) {
    checkProvider(binding.provider);
    const spec = Object.hasOwn(serviceContracts, binding.interface) ? serviceContracts[binding.interface] : undefined;
    if (!spec || spec.providerKind !== binding.provider.kind || spec.operation !== binding.operation || spec.effect !== binding.effect || binding.serviceVersion !== '1.0.0') {
        fail('versionMismatch', '平台服务绑定与受控接口契约不一致');
    }
}
export function executionServices(manifest, operation, platforms, identity, businessInterfaces = {}) {
    // Legacy-isolated operations keep credentials and remote I/O in the original executor. The
    // framework still supervises the wrapper and its artifacts but does not issue service grants,
    // so it cannot claim service-port or credential isolation for this operation.
    if ((operation.executor ?? 'isolated') === 'legacy-write-isolated') {
        if (operation.effect !== 'externalWrite')
            fail('dependencyUnavailable', 'legacy-write-isolated 只支持外部写入');
        if (!operation.resourceScopes.length)
            fail('dependencyUnavailable', 'legacy-write-isolated 需要资源作用域');
        if (manifest.requires.length)
            fail('dependencyUnavailable', 'legacy-write-isolated 不接受服务依赖');
        if (identity)
            fail('identityDenied', 'legacy-write-isolated 操作不接受框架合成身份');
        return freezeJson([]);
    }
    if ((operation.executor ?? 'isolated') === 'legacy-isolated') {
        if (operation.effect === 'externalWrite')
            fail('dependencyUnavailable', 'legacy-isolated 不支持外部写入');
        if (operation.resourceScopes.length)
            fail('dependencyUnavailable', 'legacy-isolated 不支持资源作用域');
        if (manifest.requires.length)
            fail('dependencyUnavailable', 'legacy-isolated 不接受服务依赖');
        if (identity)
            fail('identityDenied', 'legacy-isolated 操作不接受框架合成身份');
        return freezeJson([]);
    }
    const isProdIdentity = operation.identityType === 'association' || operation.identityType === 'super';
    const allowedEffects = isProdIdentity ? ['externalRead', 'externalWrite'] : ['none', 'local', 'externalRead'];
    if (!allowedEffects.includes(operation.effect) || !['none', 'synthetic', 'association', 'super'].includes(operation.identityType)) {
        fail('dependencyUnavailable', '只支持本地操作、合成只读身份及已登记的协会/超管生产身份；其他操作尚未接入');
    }
    if (!isProdIdentity && operation.resourceScopes.length) {
        fail('dependencyUnavailable', '非生产写操作不支持资源作用域');
    }
    if (operation.identityType === 'association') {
        if (operation.effect === 'externalWrite' && (!operation.resourceScopes.length || operation.retryPolicy !== 'never')) {
            fail('inputInvalid', '原生生产写操作必须声明 resourceScopes 且 retryPolicy=never');
        }
        const hasPlatform = manifest.requires.some(r => platforms[r.interface]?.provider.kind === 'xhy-admin');
        if (!hasPlatform)
            fail('dependencyUnavailable', '生产操作需要 Profile 绑定 xhy-admin 平台服务提供者');
        if (!identity || identity.kind !== 'association')
            fail('identityDenied', '协会生产操作必须显式提供 association 身份选择');
    }
    else if (operation.identityType === 'super') {
        if (operation.effect === 'externalWrite' && (!operation.resourceScopes.length || operation.retryPolicy !== 'never')) {
            fail('inputInvalid', '原生超管写操作必须声明 resourceScopes 且 retryPolicy=never');
        }
        const hasPlatform = manifest.requires.some(r => platforms[r.interface]?.provider.kind === 'xhy-super');
        if (!hasPlatform)
            fail('dependencyUnavailable', '超管操作需要 Profile 绑定 xhy-super 平台服务提供者');
        if (!identity || identity.kind !== 'super')
            fail('identityDenied', '超管操作必须显式提供 super 身份选择');
    }
    else {
        if ((operation.identityType === 'synthetic') !== (identity?.kind === 'synthetic')) {
            fail('identityDenied', '操作与显式合成身份选择不匹配');
        }
        if (identity && identity.kind !== 'synthetic')
            fail('identityDenied', '该操作不接受生产身份');
    }
    if (identity)
        checkIdentity(identity);
    const services = [];
    const moduleHasAssocOps = manifest.operations.some(op => op.identityType === 'association');
    const moduleHasSuperOps = manifest.operations.some(op => op.identityType === 'super');
    const moduleHasWriteOpsForIdentity = manifest.operations.some(op => op.identityType === operation.identityType && op.effect === 'externalWrite');
    for (const requirement of manifest.requires) {
        const bound = platforms[requirement.interface];
        if (!bound) {
            if (Object.hasOwn(businessInterfaces, requirement.interface))
                fail('dependencyUnavailable', '业务模块作为运行时服务提供者尚未适配');
            if (requirement.optional)
                continue;
            fail('dependencyUnavailable', '执行器只代理已登记的平台服务');
        }
        checkBinding(bound);
        if (!identity)
            fail('identityDenied', '此服务需要显式身份，不能继承默认身份');
        if (bound.provider.kind === 'synthetic-read' && identity.kind !== 'synthetic')
            fail('identityDenied', '合成服务只接受 synthetic 身份');
        if (bound.provider.kind === 'xhy-admin' && identity.kind !== 'association') {
            // Mixed association+super domain: omit xhy-admin grants during super operations.
            if (identity.kind === 'super' && moduleHasAssocOps)
                continue;
            fail('identityDenied', '协会生产服务只接受 association 身份');
        }
        if (bound.provider.kind === 'xhy-super' && identity.kind !== 'super') {
            // Mixed association+super domain: omit xhy-super grants during association operations (no privilege escalation).
            if (identity.kind === 'association' && moduleHasSuperOps)
                continue;
            fail('identityDenied', '超管服务只接受 super 身份');
        }
        if (bound.interface === 'xhy.admin.ledger/v1' && operation.effect !== 'externalWrite') {
            if (operation.effect === 'externalRead' && moduleHasWriteOpsForIdentity)
                continue;
            fail('inputInvalid', '操作必须声明 externalWrite 才能使用宿主持久化账本服务');
        }
        if (bound.effect === 'externalWrite' && operation.effect !== 'externalWrite') {
            if (operation.effect === 'externalRead' && moduleHasWriteOpsForIdentity)
                continue;
            fail('inputInvalid', '操作必须声明 externalWrite 才能使用写服务');
        }
        if (bound.effect === 'externalRead' && !['externalRead', 'externalWrite'].includes(operation.effect)) {
            fail('inputInvalid', '操作必须声明外部读取或写入效果才能使用读取服务');
        }
        services.push({ ...bound, scope: requirement.scope });
    }
    if (operation.effect === 'externalRead' && !services.some(s => s.effect === 'externalRead')) {
        fail('dependencyUnavailable', '外部读取声明没有已支持的受控读取服务');
    }
    if (operation.effect === 'externalWrite' && !services.some(s => s.effect === 'externalWrite')) {
        fail('dependencyUnavailable', '外部写入声明没有已支持的受控写入服务');
    }
    return freezeJson(services);
}
export const identityKey = (identity) => identity.kind === 'synthetic'
    ? digest({ kind: identity.kind, tenantId: identity.tenantId, subjectId: identity.subjectId })
    : identity.kind === 'super'
        ? digest({ kind: 'super', shId: identity.shId ?? null, scope: identity.scope ?? 'all' })
        : digest({ kind: 'association', shId: identity.shId, branchId: identity.branchId ?? null, adminId: identity.adminId ?? null });
