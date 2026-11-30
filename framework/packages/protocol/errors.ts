export type ErrorCode =
  | 'inputInvalid' | 'manifestInvalid' | 'dependencyUnavailable' | 'dependencyConflict'
  | 'protocolMismatch' | 'protocolViolation' | 'artifactInvalid' | 'versionMismatch'
  | 'storeBusy' | 'storeCorrupt' | 'storageUnavailable' | 'moduleInUse' | 'referenceReleased' | 'effectUnknown'
  | 'workerCrashed' | 'deadlineExceeded' | 'resourceExceeded' | 'isolationUnavailable' | 'identityDenied' | 'journalCorrupt';

export interface WireError { code: ErrorCode; phase: string; message: string }

/** Unknown exceptions are never copied onto the wire. Caller-supplied FrameworkError text must be public. */
export function publicError(error: unknown): WireError {
  if (!(error instanceof FrameworkError) && error && typeof error === 'object' && 'code' in error &&
    ['EIO', 'ENOSPC', 'EROFS', 'EACCES', 'EPERM'].includes(String(error.code))) {
    return { code: 'storageUnavailable', phase: 'runtime', message: '本地存储读写失败；恢复存储后检查原任务，未自动重跑。' };
  }
  return error instanceof FrameworkError
    ? { code: error.code, phase: error.phase, message: [...error.message].slice(0, 256).join('') || '操作失败' }
    : { code: 'workerCrashed', phase: 'invoke', message: '模块执行失败；详细诊断保留在本地。' };
}

export class FrameworkError extends Error {
  constructor(public readonly code: ErrorCode, message: string, public readonly phase = 'prepare') {
    super(message);
    this.name = 'FrameworkError';
  }
}

export function fail(code: ErrorCode, message: string, phase = 'prepare'): never {
  throw new FrameworkError(code, message, phase);
}

export function diagnostic(error: unknown) {
  if (error instanceof FrameworkError) return { code: error.code, phase: error.phase, message: error.message };
  // Do not echo arbitrary plugin exceptions, file contents or credentials.
  return { code: 'inputInvalid', phase: 'prepare', message: '读取或处理失败；请检查本地输入及文件权限。' };
}
