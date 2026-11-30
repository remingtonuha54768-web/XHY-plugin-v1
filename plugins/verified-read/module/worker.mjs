import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { preparePilotRequest } from './policy.mjs';

const inlineLimit = 8 * 1024;
const scopeKeys = ['shId', 'branchId', 'adminId'];

export async function query(input, _config, context) {
  const { contractId, identity, request } = preparePilotRequest(input);
  const grant = name => context.services.find(service => service.interface === name)?.serviceHandle;
  const identityHandle = grant('xhy.identity/v1');
  const readHandle = grant('xhy.admin.read/v1');
  if (!identityHandle || !readHandle) throw new Error('缺少只读试点所需的协会服务授权。');

  const sameScope = value => scopeKeys.every(key => value?.[key] === identity[key]);
  const frozen = await context.service(identityHandle, {});
  if (!sameScope(frozen.output)) throw new Error('冻结身份与只读查询目标不一致。');

  const { output } = await context.service(readHandle, request);
  if (!sameScope(output?.identity) || !Number.isSafeInteger(output?.errno) || !Object.hasOwn(output, 'data')) {
    throw new Error('只读响应身份或格式不匹配。');
  }

  const { errno, data } = output;
  const bytes = Buffer.from(JSON.stringify(data), 'utf8');
  const report = {
    contractId, ok: errno === 0, errno, dataBytes: bytes.length,
    ...(typeof output.errmsg === 'string' ? { errmsg: output.errmsg.slice(0, 512) } : {}),
  };
  if (bytes.length <= inlineLimit) return { ...report, data };

  const file = 'verified-read-data.json';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  const { artifactId } = await context.artifact({ path: file, sha256, bytes: bytes.length, mediaType: 'application/json' });
  return { ...report, data: null, artifact: { artifactId, sha256, bytes: bytes.length } };
}
