import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { packagePath } from '../registry/files.js';
import { regularPath } from '../registry/storage.js';
import { assertArtifactPath } from '../protocol/paths.js';
import { fail } from '../protocol/errors.js';
import { Journal, writeBytes } from './journal.js';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
function readBounded(fd) {
    const buffer = Buffer.alloc(1024 * 1024 + 1);
    let size = 0;
    while (size < buffer.length) {
        const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
        if (!count)
            break;
        size += count;
    }
    if (size > 1024 * 1024)
        fail('artifactInvalid', '读取期间产物超过预算', 'artifact');
    return buffer.subarray(0, size);
}
export function committedArtifacts(events) {
    return events.filter(e => e.type === 'artifact.committed').map(e => e.payload.artifact);
}
export function verifyArtifacts(directory, events) {
    const artifacts = committedArtifacts(events);
    if (new Set(artifacts.map(a => a.artifactId)).size !== artifacts.length)
        fail('artifactInvalid', '日志产物引用重复', 'recovery');
    for (const artifact of artifacts) {
        if (typeof artifact.artifactId !== 'string' || !/^artifact-[1-9]\d*$/.test(artifact.artifactId))
            fail('artifactInvalid', '产物引用无效', 'recovery');
        const file = regularPath(path.join(directory, 'artifacts', artifact.artifactId));
        let bytes;
        try {
            const fd = fs.openSync(file, 'r');
            try {
                const stat = fs.fstatSync(fd);
                if (!stat.isFile() || stat.nlink !== 1 || stat.size !== artifact.bytes || stat.size > 1024 * 1024)
                    throw Error();
                bytes = readBounded(fd);
            }
            finally {
                fs.closeSync(fd);
            }
        }
        catch {
            fail('artifactInvalid', '已提交产物缺失、链接或大小变化', 'recovery');
        }
        if (bytes.length !== artifact.bytes || sha(bytes) !== artifact.sha256)
            fail('artifactInvalid', '已提交产物摘要变化', 'recovery');
    }
    return artifacts;
}
export function commitArtifact(journal, attemptId, metadata) {
    const previous = committedArtifacts(journal.events);
    if (previous.length >= 16 || typeof metadata.bytes !== 'number' || metadata.bytes > 1024 * 1024 ||
        previous.reduce((n, a) => n + a.bytes, 0) + metadata.bytes > 8 * 1024 * 1024)
        fail('artifactInvalid', '产物超过预算', 'artifact');
    assertArtifactPath(metadata.path);
    const source = packagePath(path.join(journal.directory, 'work'), metadata.path);
    const fd = fs.openSync(source, 'r');
    let bytes;
    try {
        const before = fs.fstatSync(fd);
        if (!before.isFile() || before.nlink !== 1 || before.size !== metadata.bytes || before.size > 1024 * 1024)
            fail('artifactInvalid', '产物不是独立普通文件或大小不匹配', 'artifact');
        bytes = readBounded(fd);
        const after = fs.fstatSync(fd);
        if (bytes.length !== metadata.bytes || sha(bytes) !== metadata.sha256 || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
            before.ctimeMs !== after.ctimeMs || fs.realpathSync(source) !== source)
            fail('artifactInvalid', '提交期间产物发生变化', 'artifact');
    }
    finally {
        fs.closeSync(fd);
    }
    const artifact = { artifactId: 'artifact-' + (previous.length + 1), sha256: sha(bytes), bytes: bytes.length, mediaType: metadata.mediaType };
    // Separate bytes, no hard links. An orphan left before the journal commit is never a published artifact.
    writeBytes(regularPath(path.join(journal.directory, 'artifacts', artifact.artifactId)), bytes);
    journal.append('artifact.committed', { attemptId, requestId: metadata.requestId, artifact });
    return artifact;
}
