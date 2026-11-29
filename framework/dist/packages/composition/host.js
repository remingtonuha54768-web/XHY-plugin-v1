import { Context } from '@deepseek-ai/cordis';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import { fail } from '../protocol/errors.js';
/** Only the host's reviewed platform catalog belongs here; business manifests never enter Loader. */
export async function createPlatformHost(catalog, setup) {
    const allowed = new Map(catalog.map(item => [item.id, item.url]));
    if (allowed.size !== catalog.length)
        fail('dependencyConflict', '平台插件目录 ID 重复');
    const ctx = new Context();
    let loaderFiber;
    try {
        setup?.(ctx);
        loaderFiber = ctx.plugin(Loader, { baseUrl: import.meta.url });
        await loaderFiber;
        if (!ctx.get('loader'))
            fail('dependencyUnavailable', 'Loader 未能初始化');
    }
    catch (error) {
        await ctx.fiber.dispose();
        throw error;
    }
    const loader = ctx.get('loader');
    const entries = new Map();
    const failedStates = new Map();
    let closed = false;
    return {
        ctx,
        async load(id, config = {}) {
            if (closed || !allowed.has(id) || entries.has(id))
                fail('inputInvalid', '平台插件未登记、已加载或宿主已关闭');
            failedStates.delete(id);
            let entry;
            try {
                entry = await loader.create({ name: allowed.get(id), config });
                entries.set(id, entry);
                await loader.await();
                const fiber = loader.resolve(entry).fiber;
                await fiber;
                return { id, state: fiber?.state };
            }
            catch {
                const failedState = entry ? loader.resolve(entry)?.fiber?.state : undefined;
                if (failedState !== undefined)
                    failedStates.set(id, failedState);
                if (entry) {
                    try {
                        loader.remove(entry);
                    }
                    catch { }
                    entries.delete(id);
                }
                fail('dependencyUnavailable', '平台插件加载或初始化失败：' + id, 'initialize');
            }
        },
        async unload(id) {
            failedStates.delete(id);
            const entry = entries.get(id);
            if (entry) {
                loader.remove(entry);
                entries.delete(id);
                await loader.await();
            }
        },
        async settle() { await loader.await(); },
        state(id) { const entry = entries.get(id); return entry ? loader.resolve(entry).fiber?.state : failedStates.get(id); },
        async close() { if (!closed) {
            closed = true;
            await ctx.fiber.dispose();
            entries.clear();
            failedStates.clear();
        } },
    };
}
