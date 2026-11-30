import fs from 'node:fs';
import { fail } from '../protocol/errors.js';
import { digest } from '../protocol/json.js';
import { isLocalExtensionId, readReviewedLocalExtension } from '../registry/local-extensions.js';
import { internalPath } from '../registry/storage.js';
import type { Inspection, Operation } from '../registry/types.js';
import type { TaskPlan } from './types.js';

function trustFile(store: string) {
  const file = internalPath(store, 'trusted-extensions.json');
  if (!fs.existsSync(file)) fail('identityDenied', '模块仓库缺少宿主管理的 trusted-extensions.json。');
  return file;
}

function assertLocalOperation(module: Inspection, operation: Operation | undefined) {
  if (!operation || !['none', 'local'].includes(operation.effect) || operation.identityType !== 'none' ||
      (operation.executor ?? 'isolated') !== 'isolated' || module.manifest.requires.length) {
    fail('identityDenied', '受评审扩展只接受单任务、无身份、无平台服务的本地隔离操作。');
  }
}

export function prepareTaskLocalExtension(reviewDir: string | undefined, store: string, installed: Inspection, operation: Operation) {
  if (!isLocalExtensionId(installed.manifest.id)) {
    if (reviewDir !== undefined) fail('inputInvalid', '--extension-review 只适用于 local.* 模块。');
    return undefined;
  }
  if (!reviewDir) fail('identityDenied', 'local.* 任务需要显式提供 --extension-review。');
  assertLocalOperation(installed, operation);
  const approved = readReviewedLocalExtension(reviewDir, { trustFile: trustFile(store) });
  const { trust } = approved.review;
  if (trust.id !== installed.manifest.id || trust.version !== installed.manifest.version || trust.packageDigest !== installed.digest) {
    fail('versionMismatch', '扩展评审包与 Profile 中的精确安装包不一致。');
  }
  return approved;
}

export function verifyTaskLocalExtension(directory: string, plan: TaskPlan, module: Inspection, phase: 'start' | 'reconcile') {
  const frozenReview = plan.localExtension;
  if (!isLocalExtensionId(plan.module)) {
    if (frozenReview || isLocalExtensionId(module.manifest.id)) fail('versionMismatch', '标准模块任务包含不匹配的扩展包或批准记录。');
    return;
  }
  if (!frozenReview || module.manifest.id !== plan.module || module.manifest.version !== plan.version || module.digest !== plan.packageDigest ||
      plan.identity || plan.services?.length || plan.simulation || plan.parentWorkflow || plan.invoiceWrite || plan.executionBoundary !== 'isolated') {
    fail('identityDenied', '扩展任务计划不符合冻结的本地执行边界。');
  }
  assertLocalOperation(module, module.manifest.operations.find(operation => operation.id === plan.operation));
  const authority = phase === 'start' ? { trustFile: trustFile(plan.store) } : { frozenReview };
  const { review } = readReviewedLocalExtension(directory, authority, module);
  if (digest(review) !== digest(frozenReview)) fail('versionMismatch', '任务内扩展快照与原计划不一致。');
}
