#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnostic, fail } from '../../packages/protocol/errors.js';
import { discover, inspect, listOperations, operationSchema } from '../../packages/registry/index.js';
import { freezeLocalExtension, inspectLocalExtension, verifyLocalExtension } from '../../packages/registry/local-extensions.js';
import { compileProfile, readProfile } from '../../packages/composition/profile.js';
import { compositionDemo } from '../../packages/testkit/demo.js';
import { createPlatformHost } from '../../packages/composition/host.js';
import { protocolDemo } from '../../packages/testkit/protocol-demo.js';
import { submitTask, submissionStatus, submissionForError, taskStatus, cancelTask } from '../../packages/supervisor/tasks.js';
import { waitForStore } from '../../packages/registry/storage.js';
import { reconcileTask } from '../../packages/supervisor/reconcile.js';
import { initializeSimulation } from '../../packages/testkit/fake-write.js';
import { startSimulation, simulationStatus, stopSimulation } from '../../packages/testkit/fake-transport.js';
import { prepareWorkflow, launchWorkflow, workflowStatus, cancelWorkflow } from '../../packages/workflow/index.js';
import { configureIdentities, serviceProvider } from '../../packages/testkit/scoped-authority.js';
export async function main(argv) {
    const [group, action, ...rest] = argv;
    if (!group || group === 'help')
        return { stage: 'F4-local-workflow', commands: [
                'module inspect --directory <模块包目录>', 'module list --directory <模块集合目录>',
                'store init --store <仓库目录> [--if-missing true]', 'store status --store <仓库目录>', 'store recover-lock --store <仓库目录> --token <已退出进程的锁token>',
                'module install --store <仓库目录> --directory <模块包> [--runtime <解释器>] [--package-digest <包摘要>]',
                'module list --store <仓库目录> [--id <模块ID> --version <精确版本>]', 'module resolve|enable|disable|remove --store <仓库目录> --id <模块ID> --version <精确版本> --digest <安装记录摘要>',
                'module ops (--directory <模块包> | --store <仓库> --id <模块ID> [--version <版本>]) [--effect read|write|externalRead|externalWrite] [--group <分组>]',
                'module op-schema (--directory <模块包> | --store <仓库> --id <模块ID> [--version <版本>]) --operation <操作ID>',
                'extension inspect --directory <local.* 模块包> [--endpoints <额外端点清单>]',
                'extension freeze --directory <local.* 模块包> --trust <宿主信任清单> --out <新评审目录> [--endpoints <额外端点清单>]',
                'extension verify --directory <原评审目录> --trust <宿主信任清单>',
                'profile explain --profile <配置.json> (--modules <模块集合目录> | --store <仓库目录>) [--override <覆盖.json>]',
                'profile pin --store <仓库目录> --profile <配置.json> --owner <引用ID> --kind task|pending [--override <覆盖.json>]',
                'reference show --store <仓库目录> --owner <引用ID>', 'reference release --store <仓库目录> --owner <引用ID> --digest <引用摘要>',
                'composition-demo', 'protocol demo --python <已验证的 Python 解释器路径>',
                'task submit --store <仓库> --profile <配置.json> --module <模块ID> --operation <操作> --input <输入.json> --run-dir <新目录> [--submission-id <幂等键>] [--simulation <本地假服务配置.json>] [--identity <合成身份.json>；legacy-* 不接受] [--extension-review <local.* 评审快照>]',
                'task status|cancel|reconcile --run-dir <原目录>', 'task submission-status --store <仓库> --submission-id <幂等键> --run-dir <原目录>',
                'simulation init --directory <全新本地假服务目录>', 'simulation start|status|stop --directory <本地假服务目录>',
                'simulation identities --directory <本地假服务目录> --input <合成身份数据.json>',
                'simulation provider --directory <已启动的假服务目录> --id <提供者ID>',
                'workflow prepare --store <仓库> --profile <配置.json> --workflow <定义.json> --input <输入.json> --run-dir <新目录> [--identity <合成身份.json>] [--simulation <工作流合成写绑定.json>]',
                'workflow start|status|cancel|resume --run-dir <原目录>',
            ], workflowStage: 'F4-synthetic-write-workflow', execution: '本地任务、合成身份服务、动态扩展 DAG、显式假写绑定与 legacy-* 兼容包装；未知写入保持待核验，resume 只回查原任务，不重发。legacy-isolated 的凭据/读取与 legacy-write-isolated 的凭据/写入/回查由原执行器持有；无生产服务或身份' };
    if (group === 'composition-demo') {
        if (action)
            fail('inputInvalid', 'composition-demo 不接受参数');
        return compositionDemo();
    }
    const commands = {
        'module inspect': ['directory'], 'module list': ['directory', 'store', 'id', 'version'],
        'module ops': ['directory', 'store', 'id', 'version', 'effect', 'group'],
        'module op-schema': ['directory', 'store', 'id', 'version', 'operation'],
        'module install': ['store', 'directory', 'runtime', 'package-digest'],
        'extension inspect': ['directory', 'endpoints'], 'extension freeze': ['directory', 'endpoints', 'trust', 'out'],
        'extension verify': ['directory', 'trust'],
        ...Object.fromEntries(['resolve', 'enable', 'disable', 'remove'].map(name => ['module ' + name, ['store', 'id', 'version', 'digest']])),
        'store init': ['store', 'if-missing'], 'store status': ['store'], 'store recover-lock': ['store', 'token'],
        'profile explain': ['profile', 'modules', 'store', 'override'], 'profile pin': ['profile', 'store', 'override', 'owner', 'kind'],
        'reference show': ['store', 'owner'], 'reference release': ['store', 'owner', 'digest'],
        'protocol demo': ['python'],
        'task submit': ['store', 'profile', 'module', 'operation', 'input', 'run-dir', 'submission-id', 'simulation', 'identity', 'extension-review'],
        'task status': ['run-dir'], 'task cancel': ['run-dir'], 'task reconcile': ['run-dir'],
        'task submission-status': ['store', 'submission-id', 'run-dir'],
        ...Object.fromEntries(['init', 'start', 'status', 'stop'].map(name => ['simulation ' + name, ['directory']])),
        'simulation identities': ['directory', 'input'], 'simulation provider': ['directory', 'id'],
        'workflow prepare': ['store', 'profile', 'workflow', 'input', 'run-dir', 'identity', 'simulation'],
        ...Object.fromEntries(['start', 'status', 'cancel', 'resume'].map(name => ['workflow ' + name, ['run-dir']])),
    };
    const allowed = commands[group + ' ' + action];
    if (!allowed)
        fail('inputInvalid', '未知命令；使用 help 查看已实现入口');
    const options = Object.create(null);
    while (rest.length) {
        const key = rest.shift();
        const value = rest.shift();
        if (!key.startsWith('--') || !allowed.includes(key.slice(2)) || !value || value.startsWith('--') || Object.hasOwn(options, key.slice(2)))
            fail('inputInvalid', '参数无效或重复');
        options[key.slice(2)] = value;
    }
    const required = (...names) => { for (const name of names)
        if (!options[name])
            fail('inputInvalid', '需要 --' + name); };
    if (group === 'extension') {
        required('directory');
        if (action === 'inspect')
            return inspectLocalExtension(options.directory, options.endpoints);
        required('trust');
        if (action === 'verify')
            return verifyLocalExtension(options.directory, options.trust);
        required('out');
        return freezeLocalExtension({ directory: options.directory, endpointsFile: options.endpoints, trustFile: options.trust, out: options.out });
    }
    if (group === 'workflow') {
        required('run-dir');
        if (action === 'status')
            return workflowStatus(options['run-dir']);
        if (action === 'cancel')
            return cancelWorkflow(options['run-dir']);
        if (action === 'start' || action === 'resume')
            return launchWorkflow(options['run-dir'], action);
        required('store', 'profile', 'workflow', 'input');
        return prepareWorkflow({ store: options.store, profile: options.profile, workflow: options.workflow, input: options.input, runDir: options['run-dir'], identity: options.identity, simulation: options.simulation });
    }
    if (group === 'protocol') {
        required('python');
        return protocolDemo(options.python);
    }
    if (group === 'simulation') {
        required('directory');
        if (action === 'identities') {
            required('input');
            return configureIdentities(options.directory, options.input);
        }
        if (action === 'provider') {
            required('id');
            return serviceProvider(options.directory, options.id);
        }
        if (action === 'init')
            return initializeSimulation(options.directory);
        if (action === 'start')
            return startSimulation(options.directory);
        if (action === 'stop')
            return stopSimulation(options.directory);
        return simulationStatus(options.directory);
    }
    if (group === 'task') {
        required('run-dir');
        if (action === 'status')
            return taskStatus(options['run-dir']);
        if (action === 'cancel')
            return cancelTask(options['run-dir']);
        if (action === 'reconcile')
            return reconcileTask(options['run-dir']);
        if (action === 'submission-status') {
            required('store', 'submission-id');
            return submissionStatus(options.store, options['submission-id'], options['run-dir']);
        }
        required('store', 'profile', 'module', 'operation', 'input');
        return submitTask({ store: options.store, profile: options.profile, module: options.module, operation: options.operation, input: options.input, runDir: options['run-dir'],
            submissionId: options['submission-id'], simulation: options.simulation, identity: options.identity, extensionReview: options['extension-review'] });
    }
    if (group === 'module' && (action === 'inspect' || ((action === 'list' || action === 'ops' || action === 'op-schema') && options.directory))) {
        if (options.store)
            fail('inputInvalid', '--store 与 --directory 只能选择一个');
        if (!options.directory)
            fail('inputInvalid', '需要 --directory');
        if (action === 'inspect')
            return inspect(options.directory);
        if (action === 'list') {
            if (options.id || options.version)
                fail('inputInvalid', '模块精确筛选仅支持 --store');
            return discover(options.directory);
        }
        const checked = inspect(options.directory);
        if (action === 'ops')
            return listOperations(checked, { effect: options.effect, group: options.group });
        required('operation');
        return operationSchema(checked, options.operation);
    }
    if (group === 'profile')
        required('profile');
    const input = options.profile ? readProfile(options.profile) : undefined;
    const override = options.override ? readProfile(options.override) : undefined;
    if (override?.bundles.length)
        fail('inputInvalid', '任务覆盖不能增加 Bundle');
    if (group === 'profile' && action === 'explain' && options.modules) {
        if (options.store)
            fail('inputInvalid', '--modules 与 --store 只能选择一个');
        return compileProfile(input.profile, discover(options.modules), input.bundles, override?.profile);
    }
    required('store');
    const host = await createPlatformHost([{ id: 'local-registry', url: new URL('../../packages/registry/provider.js', import.meta.url).href }]);
    try {
        await host.load('local-registry', { store: options.store });
        const registry = host.ctx.get('moduleRegistry');
        if (group === 'store') {
            if (action === 'init') {
                if (options['if-missing'] && options['if-missing'] !== 'true')
                    fail('inputInvalid', '--if-missing 仅接受 true');
                return registry.initialize(options['if-missing'] === 'true');
            }
            if (action === 'status')
                return registry.status();
            required('token');
            return registry.recoverLock(options.token);
        }
        if (group === 'module') {
            if (action === 'list') {
                if (!!options.id !== !!options.version)
                    fail('inputInvalid', '--id 和 --version 必须同时指定');
                return registry.list({ id: options.id, version: options.version });
            }
            if (action === 'ops' || action === 'op-schema') {
                required('id');
                const matches = registry.list({ id: options.id, version: options.version }).filter(m => m.status === 'available');
                if (!matches.length)
                    fail('dependencyUnavailable', '仓库中没有可用的目标模块：' + options.id);
                if (matches.length > 1)
                    fail('dependencyConflict', '存在多个版本，请用 --version 指定：' + options.id);
                const checked = inspect(path.join(registry.root, 'packages', matches[0].recordDigest, 'package'));
                if (action === 'ops')
                    return listOperations(checked, { effect: options.effect, group: options.group });
                required('operation');
                return operationSchema(checked, options.operation);
            }
            if (action === 'install') {
                required('directory');
                return await registry.installWhenAvailable(options.directory, { executable: options.runtime, packageDigest: options['package-digest'] });
            }
            required('id', 'version', 'digest');
            const pin = { id: options.id, version: options.version, recordDigest: options.digest };
            if (action === 'resolve')
                return await waitForStore(() => registry.resolve(pin));
            if (action === 'remove')
                return registry.remove(pin);
            return await registry.setEnabledWhenAvailable(pin, action === 'enable');
        }
        if (group === 'profile') {
            if (action === 'explain')
                return await waitForStore(() => registry.explain(input.profile, input.bundles, override?.profile));
            required('owner', 'kind');
            if (!['task', 'pending'].includes(options.kind))
                fail('inputInvalid', '--kind 必须是 task 或 pending');
            const prepared = await waitForStore(() => registry.prepareProfile(input.profile, input.bundles, override?.profile));
            return await waitForStore(() => prepared.pin(options.owner, options.kind));
        }
        required('owner');
        if (action === 'show')
            return await waitForStore(() => registry.resolveReference(options.owner));
        required('digest');
        return registry.releaseReference(options.owner, options.digest);
    }
    finally {
        await host.close();
    }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
    }
    catch (error) {
        const submission = submissionForError(error);
        console.error(JSON.stringify({ ...diagnostic(error), ...(submission ? { submission } : {}) }));
        process.exitCode = 1;
    }
}
