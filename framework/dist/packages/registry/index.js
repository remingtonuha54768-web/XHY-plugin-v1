import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import { diagnostic, fail, FrameworkError } from '../protocol/errors.js';
import { canonicalJson, digest, freezeJson } from '../protocol/json.js';
import { packageFiles, packagePath, readJson } from './files.js';
import { compileSchema, contract, validate } from '../protocol/schema.js';
export const HOST_API = '1.0.0';
const manifestValidator = contract('module');
export function inspect(root) {
    try {
        const resolved = path.resolve(root);
        const files = packageFiles(resolved);
        const manifest = readJson(packagePath(resolved, 'module.json'));
        validate(manifestValidator, manifest, '模块清单');
        if (!semver.valid(manifest.version) || !semver.validRange(manifest.hostApi))
            fail('manifestInvalid', '模块或宿主版本声明无效');
        if (!semver.satisfies(HOST_API, manifest.hostApi))
            fail('dependencyUnavailable', '宿主 API 版本不兼容');
        if (manifest.runtime.version && !semver.validRange(manifest.runtime.version))
            fail('manifestInvalid', '解释器版本范围无效');
        for (const name of [manifest.runtime.entry, manifest.tests.entry]) {
            if (!fs.statSync(packagePath(resolved, name)).isFile())
                fail('manifestInvalid', '模块入口不是普通文件');
        }
        const operations = new Set(manifest.operations.map(operation => operation.id));
        if (operations.size !== manifest.operations.length)
            fail('manifestInvalid', '操作 ID 重复');
        for (const operation of manifest.operations) {
            if (operation.retryPolicy === 'safe-read' && !['none', 'externalRead'].includes(operation.effect))
                fail('manifestInvalid', '写操作不能声明自动读取重试策略');
            if (operation.effect === 'externalWrite' && !operation.resourceScopes.length)
                fail('manifestInvalid', '外部写操作必须声明资源作用域');
            if ((operation.executor ?? 'isolated') === 'legacy-isolated') {
                if (!['none', 'externalRead'].includes(operation.effect))
                    fail('manifestInvalid', 'legacy-isolated 只支持无副作用或外部读取操作');
                if (operation.identityType === 'synthetic')
                    fail('manifestInvalid', 'legacy-isolated 操作不能声明合成身份');
                if (operation.resourceScopes.length)
                    fail('manifestInvalid', 'legacy-isolated 操作不能声明资源作用域');
                if (operation.retryPolicy !== 'never')
                    fail('manifestInvalid', 'legacy-isolated 操作不能自动重试');
                if (manifest.requires.length)
                    fail('manifestInvalid', 'legacy-isolated 模块不能声明服务依赖');
            }
            if ((operation.executor ?? 'isolated') === 'legacy-write-isolated') {
                if (operation.effect !== 'externalWrite')
                    fail('manifestInvalid', 'legacy-write-isolated 必须声明外部写入');
                if (['none', 'synthetic'].includes(operation.identityType))
                    fail('manifestInvalid', 'legacy-write-isolated 必须声明真实身份类型');
                if (!operation.resourceScopes.length)
                    fail('manifestInvalid', 'legacy-write-isolated 必须声明资源作用域');
                if (operation.retryPolicy !== 'never')
                    fail('manifestInvalid', 'legacy-write-isolated 操作不能自动重试');
                if (manifest.requires.length)
                    fail('manifestInvalid', 'legacy-write-isolated 模块不能声明服务依赖');
            }
            for (const file of [operation.inputSchema, operation.outputSchema])
                compileSchema(readJson(packagePath(resolved, file)));
        }
        if (manifest.configSchema)
            compileSchema(readJson(packagePath(resolved, manifest.configSchema)));
        const provisions = new Set();
        for (const provision of manifest.provides) {
            if (!operations.has(provision.operation) || !semver.valid(provision.version ?? '1.0.0'))
                fail('manifestInvalid', '提供的接口或操作声明无效');
            if (provisions.has(provision.interface))
                fail('manifestInvalid', '同一模块重复提供接口');
            provisions.add(provision.interface);
        }
        const requirements = new Set();
        for (const requirement of manifest.requires) {
            if (!semver.validRange(requirement.version) || requirements.has(requirement.interface))
                fail('manifestInvalid', '依赖版本无效或接口重复');
            requirements.add(requirement.interface);
        }
        for (const contribution of manifest.contributes) {
            if (!operations.has(contribution.operation))
                fail('manifestInvalid', '扩展点引用不存在的操作');
        }
        // Re-read after parsing so the returned contract belongs to the same file snapshot.
        if (canonicalJson(packageFiles(resolved)) !== canonicalJson(files))
            fail('versionMismatch', '检查期间模块包发生变化');
        return freezeJson({ root: resolved, status: 'available', manifest, digest: digest(files), files });
    }
    catch (error) {
        if (error instanceof FrameworkError)
            throw error;
        fail('manifestInvalid', '模块包缺文件或无法读取');
    }
}
/** Static discovery only: neither imports entry points nor resolves arbitrary executable hooks. */
export function discover(root) {
    const entries = fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => {
        const directory = path.resolve(root, entry.name);
        try {
            return inspect(directory);
        }
        catch (error) {
            return { root: directory, status: 'unavailable', error: diagnostic(error) };
        }
    }).sort((a, b) => a.root < b.root ? -1 : a.root > b.root ? 1 : 0);
    const counts = new Map();
    for (const item of entries)
        if (item.status === 'available') {
            const key = item.manifest.id + '@' + item.manifest.version;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
    return entries.map(item => item.status === 'available' && counts.get(item.manifest.id + '@' + item.manifest.version) > 1
        ? { root: item.root, status: 'unavailable', error: { code: 'dependencyConflict', phase: 'prepare', message: '相同模块及版本出现多个包，必须明确消歧' } }
        : item);
}
export function assertPinned(module) {
    if (digest(packageFiles(module.root)) !== module.digest)
        fail('versionMismatch', '模块内容与固定摘要不一致');
}
export function validateOperation(module, operationId, direction, value) {
    assertPinned(module);
    const operation = module.manifest.operations.find(item => item.id === operationId);
    if (!operation)
        fail('inputInvalid', '模块没有该操作');
    const schema = direction === 'input' ? operation.inputSchema : operation.outputSchema;
    validate(compileSchema(readJson(packagePath(module.root, schema))), value, '操作 ' + direction);
}
export function validateConfig(module, value) {
    if (!module.manifest.configSchema) {
        if (canonicalJson(value) !== '{}')
            fail('inputInvalid', '未声明配置 schema 的模块只能使用空配置');
        return;
    }
    validate(compileSchema(readJson(packagePath(module.root, module.manifest.configSchema))), value, '模块配置');
}
export function effectiveLimits(manifest, operation) {
    return {
        timeoutMs: operation.limits?.timeoutMs ?? manifest.limits.timeoutMs,
        memoryMiB: operation.limits?.memoryMiB ?? manifest.limits.memoryMiB,
        maxProcesses: operation.limits?.maxProcesses ?? manifest.limits.maxProcesses,
        maxParallel: operation.limits?.maxParallel ?? manifest.limits.maxParallel,
    };
}
export function listOperations(module, filter = {}) {
    assertPinned(module);
    const effectFilter = filter.effect === 'read' ? new Set(['none', 'local', 'externalRead'])
        : filter.effect === 'write' ? new Set(['externalWrite'])
            : filter.effect ? new Set([filter.effect]) : null;
    const items = module.manifest.operations
        .filter(op => (!effectFilter || effectFilter.has(op.effect)) && (!filter.group || op.group === filter.group))
        .map(op => ({
        id: op.id,
        effect: op.effect,
        executor: op.executor ?? 'isolated',
        ...(op.group ? { group: op.group } : {}),
        ...(op.summary ? { summary: op.summary } : {}),
        limits: effectiveLimits(module.manifest, op),
        resourceScopes: op.resourceScopes,
    }));
    return {
        module: module.manifest.id,
        version: module.manifest.version,
        totalOperations: module.manifest.operations.length,
        matched: items.length,
        operations: items,
    };
}
export function operationSchema(module, operationId) {
    assertPinned(module);
    const op = module.manifest.operations.find(item => item.id === operationId);
    if (!op)
        fail('inputInvalid', '模块没有该操作：' + operationId);
    return {
        module: module.manifest.id,
        version: module.manifest.version,
        operation: {
            id: op.id,
            effect: op.effect,
            identityType: op.identityType,
            executor: op.executor ?? 'isolated',
            retryPolicy: op.retryPolicy,
            resourceScopes: op.resourceScopes,
            ...(op.group ? { group: op.group } : {}),
            ...(op.summary ? { summary: op.summary } : {}),
            limits: effectiveLimits(module.manifest, op),
        },
        inputSchema: readJson(packagePath(module.root, op.inputSchema)),
        outputSchema: readJson(packagePath(module.root, op.outputSchema)),
    };
}
