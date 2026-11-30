import inputSchema from './schemas/query.input.json' with { type: 'json' };

const approved = new Map(inputSchema.properties.args.oneOf.map(({ properties }) => [properties.contractId.const, properties]));
const digits = /^[0-9]{1,20}$/;
const isId = value => typeof value === 'string' && digits.test(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

export function preparePilotRequest(input) {
  const args = input?.args;
  const contract = approved.get(args?.contractId);
  if (!contract || args.method !== contract.method.const || args.path !== contract.path.const) {
    fail('identityDenied', '仅接受只读试点登记的契约 ID、编码方法和路径组合。');
  }

  const shId = input.target?.shId;
  const branchId = input.target?.branchId ?? '0';
  const adminId = input.identity?.adminId;
  if (![shId, branchId, adminId].every(isId)) fail('inputInvalid', '需要有效的协会、分支和管理员标识。');

  const params = args.params;
  if (!params || typeof params !== 'object' || Array.isArray(params) ||
      Object.keys(params).some(key => !Object.hasOwn(contract.params.properties, key)) ||
      contract.params.required.some(key => !Object.hasOwn(params, key))) {
    fail('inputInvalid', '参数不符合所选只读契约。');
  }
  if (Buffer.byteLength(JSON.stringify(params)) > 8192) {
    fail('inputInvalid', '只读试点参数超过 8 KiB。');
  }
  if ((Object.hasOwn(params, 'shId') && params.shId !== shId) ||
      (Object.hasOwn(params, 'branchId') && params.branchId !== branchId)) {
    fail('identityDenied', '查询参数中的协会或分支与所选身份不一致。');
  }

  const { shId: _association, branchId: _branch, ...businessParams } = params;
  return {
    contractId: contract.contractId.const,
    identity: { kind: 'association', shId, branchId, adminId },
    request: {
      method: contract.method.const,
      path: contract.path.const,
      params: { ...businessParams, shId, ...(branchId === '0' ? {} : { branchId }) },
      ...(args.allowedErrnos === undefined ? {} : { allowedErrnos: args.allowedErrnos }),
    },
  };
}
