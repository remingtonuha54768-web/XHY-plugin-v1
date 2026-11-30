import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, parseJson } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { durableWrite, readSealed, regularPath } from '../registry/storage.js';
import { secureDirectory } from '../windows-process/index.js';

export const writeApprovalEnv = 'XHY_DSH_WRITE_APPROVAL';
const ttlMs = 300_000;
const sha256 = /^[a-f0-9]{64}$/;
const approvalIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface WriteApprovalContext {
  submissionId: string;
  taskInputDigest: string;
  identityDigest: string;
  contractId: string;
  contractVersion: string;
  contractDigest: string;
  method: string;
  path: string;
}

export interface WriteApprovalTarget {
  canonicalParamsDigest: string;
  targetDigest: string;
}

export interface WriteApprovalRef { directory: string; approvalId: string; recordDigest: string }

/** The trusted host calls this after receiving a human decision. The reference stays in host metadata. */
export function issueWriteApproval(directory: string, binding: WriteApprovalContext & WriteApprovalTarget, now = Date.now()): WriteApprovalRef {
  directory = regularPath(directory);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  secureDirectory(directory);
  const approvalId = randomUUID();
  const record = { schemaVersion: 1, approvalId, approvedBy: 'dsh-approval', approvedAt: now, expiresAt: now + ttlMs, ...binding };
  durableWrite(path.join(directory, approvalId + '.json'), record);
  return { directory, approvalId, recordDigest: digest(record) };
}

export function parseWriteApprovalRef(raw: string): WriteApprovalRef {
  const ref = parseJson(raw) as unknown as WriteApprovalRef;
  if (!ref || typeof ref.directory !== 'string' || !path.isAbsolute(ref.directory) || path.basename(ref.directory) !== 'approvals' ||
      typeof ref.approvalId !== 'string' || !approvalIdPattern.test(ref.approvalId) ||
      typeof ref.recordDigest !== 'string' || !sha256.test(ref.recordDigest) || Object.keys(ref).length !== 3) {
    fail('identityDenied', '写入授权引用无效。');
  }
  return ref;
}

export function verifyWriteApproval(ref: WriteApprovalRef, expected: WriteApprovalContext & Partial<WriteApprovalTarget>, now = Date.now()) {
  const file = path.join(ref.directory, ref.approvalId + '.json');
  const usedFile = regularPath(path.join(ref.directory, ref.approvalId + '.used.json'));
  if (fs.existsSync(usedFile)) fail('identityDenied', '本次写入授权已消费。');
  const record = readSealed(file);
  const { approvedAt, expiresAt } = record;
  if (digest(record) !== ref.recordDigest || record.schemaVersion !== 1 || record.approvalId !== ref.approvalId ||
      record.approvedBy !== 'dsh-approval' || typeof approvedAt !== 'number' || typeof expiresAt !== 'number' ||
      !Number.isSafeInteger(approvedAt) || !Number.isSafeInteger(expiresAt) ||
      expiresAt - approvedAt !== ttlMs || approvedAt > now || expiresAt <= now ||
      typeof record.canonicalParamsDigest !== 'string' || !sha256.test(record.canonicalParamsDigest) ||
      typeof record.targetDigest !== 'string' || !sha256.test(record.targetDigest) ||
      Object.entries(expected).some(([key, value]) => record[key] !== value)) {
    fail('identityDenied', '写入授权已失效或绑定的身份、目标、契约或参数不匹配。');
  }
  return usedFile;
}

export function consumeWriteApproval(ref: WriteApprovalRef, binding: WriteApprovalContext & WriteApprovalTarget, taskId: string) {
  const usedAt = Date.now();
  const usedFile = verifyWriteApproval(ref, binding, usedAt);
  // Exclusive creation reserves consumption across hosts. An interrupted marker still prevents reuse.
  try { durableWrite(usedFile, { approvalId: ref.approvalId, recordDigest: ref.recordDigest, taskId, usedAt }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    fail('identityDenied', '本次写入授权已消费。');
  }
}
