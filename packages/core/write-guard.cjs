'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { assertSafeOutputPath } = require('./domain-cli.cjs');

/**
 * Atomically reserves an output file BEFORE any remote API call so that
 * path/permission/existence errors never occur after a production write.
 */
function reserveOutput(file) {
  const resolved = assertSafeOutputPath(file);
  const fd = fs.openSync(resolved, 'wx', 0o600);
  let closed = false;
  let committed = false;
  return {
    path: resolved,
    commit(value) {
      if (closed) throw Error('输出文件句柄已关闭');
      try {
        const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n';
        fs.ftruncateSync(fd, 0);
        fs.writeFileSync(fd, text, 'utf8');
        fs.fsyncSync(fd);
        committed = true;
      } finally {
        fs.closeSync(fd);
        closed = true;
      }
      return resolved;
    },
    abort() {
      if (!closed) {
        try { fs.closeSync(fd); } catch {}
        closed = true;
      }
      if (!committed) {
        try { fs.unlinkSync(resolved); } catch {}
      }
    },
  };
}

/**
 * Enforces default read-only preview for every mutating operation unless
 * --submit (submit === true) is explicitly supplied.
 */
function previewOrProceed({ submit = false, preview }) {
  if (!submit) {
    return {
      preview: true,
      executed: false,
      ...(preview && typeof preview === 'object' ? preview : {}),
    };
  }
  return null;
}

module.exports = { reserveOutput, previewOrProceed };
