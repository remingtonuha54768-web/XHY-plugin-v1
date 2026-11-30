import type { ValidateFunction } from 'ajv';
import { type Json } from './json.js';
export declare function contract(name: string): ValidateFunction;
export declare function compileSchema(schema: Json): ValidateFunction;
export declare function validate(validator: ValidateFunction, value: unknown, label: string): void;
