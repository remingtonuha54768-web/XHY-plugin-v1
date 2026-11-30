import { fail } from './errors.js';

/** Wire-level lexical boundary only. ArtifactStore must also verify real paths and file ownership. */
export function assertArtifactPath(value: string): void {
  if (value.includes('\\') || value.includes(':') || value.startsWith('/') ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[\x00-\x1f<>"|?*]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    fail('protocolViolation', '产物必须使用安全的暂存目录相对路径', 'protocol');
  }
}
