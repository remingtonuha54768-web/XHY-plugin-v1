/** Unknown exceptions are never copied onto the wire. Caller-supplied FrameworkError text must be public. */
export function publicError(error) {
    if (!(error instanceof FrameworkError) && error && typeof error === 'object' && 'code' in error &&
        ['EIO', 'ENOSPC', 'EROFS', 'EACCES', 'EPERM'].includes(String(error.code))) {
        return { code: 'storageUnavailable', phase: 'runtime', message: '本地存储读写失败；恢复存储后检查原任务，未自动重跑。' };
    }
    return error instanceof FrameworkError
        ? { code: error.code, phase: error.phase, message: [...error.message].slice(0, 256).join('') || '操作失败' }
        : { code: 'workerCrashed', phase: 'invoke', message: '模块执行失败；详细诊断保留在本地。' };
}
export class FrameworkError extends Error {
    code;
    phase;
    constructor(code, message, phase = 'prepare') {
        super(message);
        this.code = code;
        this.phase = phase;
        this.name = 'FrameworkError';
    }
}
export function fail(code, message, phase = 'prepare') {
    throw new FrameworkError(code, message, phase);
}
export function diagnostic(error) {
    if (error instanceof FrameworkError)
        return { code: error.code, phase: error.phase, message: error.message };
    // Do not echo arbitrary plugin exceptions, file contents or credentials.
    return { code: 'inputInvalid', phase: 'prepare', message: '读取或处理失败；请检查本地输入及文件权限。' };
}
