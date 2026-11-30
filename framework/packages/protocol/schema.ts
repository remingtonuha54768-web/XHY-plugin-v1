import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { AnySchema, ValidateFunction } from 'ajv';
import { assertJson, digest, parseJson, type Json } from './json.js';
import { fail } from './errors.js';

// Compiled JS lives under dist/packages/protocol; schemas ship beside dist.
const contractDirectory = new URL('../../../contracts/', import.meta.url);
const validators = new Map<string, ValidateFunction>();
const maxValidators = 256;
export function contract(name: string): ValidateFunction {
  return compileSchema(parseJson(fs.readFileSync(fileURLToPath(new URL(name + '.schema.json', contractDirectory)), 'utf8')));
}

export function compileSchema(schema: Json): ValidateFunction {
  const key = digest(schema);
  const cached = validators.get(key);
  if (cached) {
    validators.delete(key);
    validators.set(key, cached);
    return cached;
  }
  function check(value: Json): void {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value)) for (const key of ['$ref', '$dynamicRef']) {
      const ref = value[key];
      if (ref !== undefined && (typeof ref !== 'string' || !ref.startsWith('#'))) {
        fail('manifestInvalid', 'F1 schema 仅支持文档内引用，不加载网络或包外 schema');
      }
    }
    for (const child of Object.values(value)) check(child);
  }
  check(schema);
  try {
    // Each document has its own reference namespace, including when two documents reuse a $id.
    const validator = new Ajv2020({ strict: true, allErrors: false, ownProperties: true }).compile(structuredClone(schema) as AnySchema);
    if (validators.size >= maxValidators) validators.delete(validators.keys().next().value!);
    validators.set(key, validator);
    return validator;
  } catch { fail('manifestInvalid', 'JSON Schema 无效或包含未支持的关键字'); }
}

export function validate(validator: ValidateFunction, value: unknown, label: string): void {
  assertJson(value);
  if (!validator(value)) {
    const error = validator.errors?.[0];
    // Schema data and actual values deliberately stay out of diagnostics.
    fail('inputInvalid', label + ' 不符合 schema（' + (error?.instancePath || '/') + '：' + (error?.keyword || 'invalid') + '）');
  }
}
