import { fail } from '../protocol/errors.js';
let activeDriver = {};
export function registerSimulationDriver(partial) {
    activeDriver = { ...activeDriver, ...partial };
}
export function requireSimulationDriver(method) {
    const fn = activeDriver[method];
    if (typeof fn !== 'function') {
        fail('dependencyUnavailable', '未注册本地仿真驱动（需在入口或测试层注入 testkit）');
    }
    return fn;
}
