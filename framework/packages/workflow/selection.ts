import { matchExtension } from '../composition/profile.js';
import { digest, type Json } from '../protocol/json.js';
import { fail, publicError } from '../protocol/errors.js';
import type { JournalEvent } from '../persistence/journal.js';
import { bounded, type WorkflowNode } from './definition.js';

/** Selection is data-only. Any probe is an explicit supervised predecessor, never manifest code. */
export function selectionRecord(node: WorkflowNode, properties: Record<string, Json>): Record<string, Json> {
  bounded(properties);
  const base = { nodeId: node.id, properties, propertiesDigest: digest(properties) };
  try { return { ...base, targetDigest: digest(matchExtension(node.extension!.candidates, properties).target) }; }
  catch (error) { return { ...base, error: publicError(error) as unknown as Json }; }
}

export function readSelection(node: WorkflowNode, events: JournalEvent[]) {
  const records = events.filter(e => e.type === 'extension.resolved' && e.payload.nodeId === node.id);
  if (!node.extension) {
    if (records.length) fail('versionMismatch', '普通节点不应有扩展选择记录');
    return { target: node.target! };
  }
  if (!records.length) return { target: null };
  if (records.length !== 1) fail('versionMismatch', '扩展选择只能持久化一次');
  const record = records[0]!.payload;
  if (!record.properties || typeof record.properties !== 'object' || Array.isArray(record.properties) ||
    digest(record) !== digest(selectionRecord(node, record.properties))) fail('versionMismatch', '扩展选择与冻结候选不匹配');
  const target = record.targetDigest ? node.extension.candidates.find(c => digest(c.target) === record.targetDigest)?.target : null;
  if (record.targetDigest && !target) fail('versionMismatch', '扩展选择缺少原候选');
  return { target: target ?? null, record };
}
