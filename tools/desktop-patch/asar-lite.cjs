'use strict';

// Electron RunAsNode still maps *.asar paths as virtual directories by default.
// Disable that before touching the real archive file with fs.
if (process.versions && process.versions.electron) process.noAsar = true;

/**
 * Minimal ASAR reader/writer and safe in-place installer helpers.
 *
 * Only Node.js built-in modules are used. The reader supports the Electron
 * ASAR format used by DeepSeek Harness Desktop 0.4.0-rc.1: an eight-byte size
 * pickle, a Pickle-encoded JSON header, and a dense packed data section with
 * optional unpacked entries. The writer appends replacement payloads to the
 * data section and updates the header; it never repacks or deletes unrelated
 * entries.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const BLOCK_SIZE = 4 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SUPPORTED_SCHEMA = 1;

class PatchError extends Error {
  constructor(message, code = 'PATCH_ERROR') {
    super(message);
    this.name = 'PatchError';
    this.code = code;
  }
}

function fail(message, code) {
  throw new PatchError(message, code);
}

function align4(value) {
  return value + ((4 - (value % 4)) % 4);
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(BLOCK_SIZE);
    let position = 0;
    for (;;) {
      const read = fs.readSync(fd, buffer, 0, buffer.length, position);
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
      position += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readExact(fd, buffer, offset, length, position) {
  let done = 0;
  while (done < length) {
    const read = fs.readSync(fd, buffer, offset + done, length - done, position + done);
    if (read <= 0) fail('意外的文件结尾（归档可能被截断）', 'UNEXPECTED_EOF');
    done += read;
  }
  return buffer;
}

function writeExact(fd, buffer, offset, length, position) {
  let done = 0;
  while (done < length) {
    const written = fs.writeSync(fd, buffer, offset + done, length - done, position + done);
    if (written <= 0) fail('写入返回 0 字节', 'SHORT_WRITE');
    done += written;
  }
}

function normalizeRel(rel, label = 'archive path') {
  if (typeof rel !== 'string' || rel.length === 0) fail(`${label} 必须是非空字符串`, 'BAD_MANIFEST');
  if (rel.includes('\0')) fail(`${label} 含有 NUL 字符`, 'BAD_MANIFEST');
  const normalized = rel.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    fail(`${label} 必须是相对路径：${rel}`, 'BAD_MANIFEST');
  }
  const parts = normalized.split('/');
  if (parts.some(part => part.length === 0 || part === '.' || part === '..')) {
    fail(`${label} 含有非法路径段：${rel}`, 'BAD_MANIFEST');
  }
  return parts.join('/');
}

function resolveInside(baseDir, rel, label) {
  const normalized = normalizeRel(rel, label);
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, ...normalized.split('/'));
  const relative = path.relative(base, resolved);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
    fail(`${label} 逃出了允许目录：${rel}`, 'BAD_MANIFEST');
  }
  return resolved;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseArchiveFile(archivePath) {
  let stat;
  try {
    stat = fs.statSync(archivePath);
  } catch (error) {
    fail(`无法读取归档 ${archivePath}：${error.message}`, 'ARCHIVE_MISSING');
  }
  if (!stat.isFile()) fail(`目标不是普通文件：${archivePath}`, 'ARCHIVE_NOT_FILE');
  if (stat.size < 16) fail(`归档过短，不是有效的 ASAR：${archivePath}`, 'BAD_ARCHIVE');

  const fd = fs.openSync(archivePath, 'r');
  try {
    const sizePickle = Buffer.alloc(8);
    readExact(fd, sizePickle, 0, 8, 0);
    const sizePayload = sizePickle.readUInt32LE(0);
    const headerSize = sizePickle.readUInt32LE(4);
    if (sizePayload !== 4) {
      fail('不支持的 ASAR 头部：size pickle 的 payload 不是 4 字节', 'BAD_ARCHIVE');
    }
    if (headerSize < 12 || headerSize % 4 !== 0 || headerSize > 512 * 1024 * 1024) {
      fail(`不支持的 ASAR 头部长度：${headerSize}`, 'BAD_ARCHIVE');
    }
    if (8 + headerSize > stat.size) {
      fail('ASAR 头长度超出了归档大小', 'BAD_ARCHIVE');
    }
    const headerPickle = Buffer.alloc(headerSize);
    readExact(fd, headerPickle, 0, headerSize, 8);
    const headerPayload = headerPickle.readUInt32LE(0);
    if (headerPayload !== headerSize - 4) {
      fail('不支持或损坏的 ASAR 头部 Pickle', 'BAD_ARCHIVE');
    }
    const stringLength = headerPickle.readUInt32LE(4);
    if (8 + align4(stringLength) !== headerSize) {
      fail('不支持或损坏的 ASAR JSON 头长度', 'BAD_ARCHIVE');
    }
    let header;
    try {
      header = JSON.parse(headerPickle.subarray(8, 8 + stringLength).toString('utf8'));
    } catch (error) {
      fail(`ASAR 头不是有效 JSON：${error.message}`, 'BAD_ARCHIVE');
    }
    if (!isPlainObject(header) || !isPlainObject(header.files)) {
      fail('ASAR 头缺少 files 根节点', 'BAD_ARCHIVE');
    }
    return {
      path: archivePath,
      size: stat.size,
      headerSize,
      header,
      headerString: headerPickle.subarray(8, 8 + stringLength).toString('utf8'),
      dataStart: 8 + headerSize,
      dataLength: stat.size - (8 + headerSize),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function encodeHeader(header) {
  if (!isPlainObject(header) || !isPlainObject(header.files)) {
    fail('无法编码缺少 files 的 ASAR 头', 'BAD_HEADER');
  }
  const json = Buffer.from(JSON.stringify(header), 'utf8');
  const paddedLength = align4(json.length);
  const payloadLength = 4 + paddedLength;
  const headerPickle = Buffer.alloc(4 + payloadLength);
  headerPickle.writeUInt32LE(payloadLength, 0);
  headerPickle.writeUInt32LE(json.length, 4);
  json.copy(headerPickle, 8);
  const sizePickle = Buffer.alloc(8);
  sizePickle.writeUInt32LE(4, 0);
  sizePickle.writeUInt32LE(headerPickle.length, 4);
  return {
    prefix: Buffer.concat([sizePickle, headerPickle]),
    headerPickle,
    headerSize: headerPickle.length,
    dataStart: 8 + headerPickle.length,
  };
}

function getNode(header, rel) {
  const normalized = normalizeRel(rel, 'archive path');
  let node = header;
  for (const part of normalized.split('/')) {
    if (!isPlainObject(node) || !isPlainObject(node.files) || !Object.prototype.hasOwnProperty.call(node.files, part)) {
      return undefined;
    }
    node = node.files[part];
  }
  return node;
}

function getNodeRequired(header, rel) {
  const node = getNode(header, rel);
  if (node === undefined) fail(`归档中找不到条目：${normalizeRel(rel)}`, 'ENTRY_MISSING');
  if (!isPlainObject(node)) fail(`归档条目不是对象：${normalizeRel(rel)}`, 'BAD_ARCHIVE');
  return node;
}

function walkHeader(header, onEntry) {
  function walkDirectory(node, base) {
    for (const [name, child] of Object.entries(node.files)) {
      if (name.length === 0 || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
        fail(`归档中存在非法条目名：${base ? `${base}/${name}` : name}`, 'BAD_ARCHIVE');
      }
      if (!isPlainObject(child)) fail(`归档条目不是对象：${base ? `${base}/${name}` : name}`, 'BAD_ARCHIVE');
      const rel = base ? `${base}/${name}` : name;
      if (Object.prototype.hasOwnProperty.call(child, 'files')) {
        if (!isPlainObject(child.files)) fail(`归档目录的 files 不是对象：${rel}`, 'BAD_ARCHIVE');
        onEntry(rel, child, 'directory');
        walkDirectory(child, rel);
      } else if (Object.prototype.hasOwnProperty.call(child, 'link')) {
        onEntry(rel, child, 'link');
      } else if (child.unpacked === true) {
        onEntry(rel, child, 'unpacked');
      } else {
        onEntry(rel, child, 'packed');
      }
    }
  }
  walkDirectory(header, '');
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inventory(header) {
  const leafPaths = [];
  let directories = 0;
  let packedFiles = 0;
  let unpackedFiles = 0;
  let links = 0;
  walkHeader(header, (rel, _node, kind) => {
    if (kind === 'directory') {
      directories += 1;
    } else {
      leafPaths.push(rel);
      if (kind === 'packed') packedFiles += 1;
      else if (kind === 'unpacked') unpackedFiles += 1;
      else links += 1;
    }
  });
  leafPaths.sort(compareAscii);
  return {
    leafEntries: leafPaths.length,
    packedFiles,
    unpackedFiles,
    links,
    directories,
    listSha256: sha256Buffer(Buffer.from(`${leafPaths.join('\n')}\n`, 'utf8')),
  };
}

function assertInventory(meta, expected, label = 'inventory') {
  const actual = inventory(meta.header);
  if (actual.leafEntries !== expected.leafEntries
    || actual.packedFiles !== expected.packedFiles
    || actual.unpackedFiles !== expected.unpackedFiles
    || actual.links !== expected.links
    || actual.directories !== expected.directories
    || actual.listSha256 !== expected.listSha256) {
    fail(`${label} 不匹配：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`, 'INVENTORY_MISMATCH');
  }
  return actual;
}

function auditLayout(meta) {
  let maxEnd = 0n;
  let packedFiles = 0;
  const dataLength = BigInt(meta.dataLength);
  walkHeader(meta.header, (rel, node, kind) => {
    if (kind !== 'packed') return;
    packedFiles += 1;
    if (!Number.isSafeInteger(node.size) || node.size < 0) {
      fail(`条目 size 非法：${rel}`, 'BAD_LAYOUT');
    }
    if (typeof node.offset !== 'string' || !/^(0|[1-9][0-9]*)$/.test(node.offset)) {
      fail(`条目 offset 非法：${rel}`, 'BAD_LAYOUT');
    }
    const start = BigInt(node.offset);
    const end = start + BigInt(node.size);
    if (end > dataLength) {
      fail(`条目超出数据区：${rel} (${node.offset}+${node.size} > ${meta.dataLength})`, 'BAD_LAYOUT');
    }
    if (end > maxEnd) maxEnd = end;
  });
  if (maxEnd !== dataLength) {
    fail(`ASAR 数据区不是紧密排列：maxEnd=${maxEnd} dataLength=${meta.dataLength}`, 'BAD_LAYOUT');
  }
  return { packedFiles, maxEnd: String(maxEnd), dataLength: meta.dataLength };
}

function integrityFor(buffer) {
  const blocks = [];
  for (let offset = 0; offset < buffer.length; offset += BLOCK_SIZE) {
    blocks.push(sha256Buffer(buffer.subarray(offset, Math.min(offset + BLOCK_SIZE, buffer.length))));
  }
  if (blocks.length === 0) blocks.push(sha256Buffer(Buffer.alloc(0)));
  return {
    algorithm: 'SHA256',
    hash: sha256Buffer(buffer),
    blockSize: BLOCK_SIZE,
    blocks,
  };
}

function assertIntegrity(node, buffer, rel) {
  const expected = integrityFor(buffer);
  const actual = node.integrity;
  if (!isPlainObject(actual)
    || actual.algorithm !== expected.algorithm
    || actual.hash !== expected.hash
    || actual.blockSize !== expected.blockSize
    || !Array.isArray(actual.blocks)
    || actual.blocks.length !== expected.blocks.length
    || actual.blocks.some((block, index) => block !== expected.blocks[index])) {
    fail(`条目 integrity 与内容不一致：${rel}`, 'INTEGRITY_MISMATCH');
  }
}

function readPackedNode(fd, meta, node, rel) {
  if (node.unpacked === true || Object.prototype.hasOwnProperty.call(node, 'link') || Object.prototype.hasOwnProperty.call(node, 'files')) {
    fail(`条目不是 packed 的普通文件：${rel}`, 'BAD_ENTRY_KIND');
  }
  if (!Number.isSafeInteger(node.size) || node.size < 0) fail(`条目 size 非法：${rel}`, 'BAD_LAYOUT');
  const buffer = Buffer.alloc(node.size);
  if (node.size > 0) {
    readExact(fd, buffer, 0, node.size, meta.dataStart + Number(node.offset));
  }
  return buffer;
}

function extractPackedFile(archivePath, rel) {
  const meta = parseArchiveFile(archivePath);
  const node = getNodeRequired(meta.header, rel);
  const fd = fs.openSync(archivePath, 'r');
  try {
    return readPackedNode(fd, meta, node, rel);
  } finally {
    fs.closeSync(fd);
  }
}

function validateManifestShape(manifest) {
  if (!isPlainObject(manifest)) fail('manifest.json 不是对象', 'BAD_MANIFEST');
  if (manifest.schemaVersion !== SUPPORTED_SCHEMA) fail(`不支持的 manifest schemaVersion：${manifest.schemaVersion}`, 'BAD_MANIFEST');
  for (const field of ['originalArchive', 'patchedArchive', 'inventory']) {
    if (!isPlainObject(manifest[field])) fail(`manifest 缺少 ${field}`, 'BAD_MANIFEST');
  }
  for (const field of ['originalArchive', 'patchedArchive']) {
    const item = manifest[field];
    if (!Number.isSafeInteger(item.size) || item.size <= 0 || !SHA256_RE.test(item.sha256)) {
      fail(`manifest.${field} 的 size/sha256 非法`, 'BAD_MANIFEST');
    }
  }
  if (typeof manifest.backupSuffix !== 'string' || !/^\.[A-Za-z0-9._-]+$/.test(manifest.backupSuffix)) {
    fail('manifest.backupSuffix 非法', 'BAD_MANIFEST');
  }
  if (!Array.isArray(manifest.replacements) || manifest.replacements.length === 0) {
    fail('manifest.replacements 必须是非空数组', 'BAD_MANIFEST');
  }
  if (!Array.isArray(manifest.presets) || manifest.presets.length === 0) {
    fail('manifest.presets 必须是非空数组', 'BAD_MANIFEST');
  }
  if (!Number.isSafeInteger(manifest.expectedEnabledConfigs) || manifest.expectedEnabledConfigs <= 0) {
    fail('manifest.expectedEnabledConfigs 非法', 'BAD_MANIFEST');
  }
  const seen = new Set();
  for (const entry of manifest.replacements) {
    if (!isPlainObject(entry)) fail('manifest replacement 不是对象', 'BAD_MANIFEST');
    const archivePath = normalizeRel(entry.archivePath, 'replacement.archivePath');
    const payload = normalizeRel(entry.payload, 'replacement.payload');
    if (seen.has(archivePath)) fail(`manifest 有重复目标：${archivePath}`, 'BAD_MANIFEST');
    seen.add(archivePath);
    if (!payload.startsWith('payload/')) fail(`payload 必须位于 payload/ 下：${payload}`, 'BAD_MANIFEST');
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || !SHA256_RE.test(entry.sha256)) {
      fail(`replacement 的 size/sha256 非法：${archivePath}`, 'BAD_MANIFEST');
    }
  }
  const presetTargets = new Set();
  for (const entry of manifest.presets) {
    if (!isPlainObject(entry)) fail('manifest preset 不是对象', 'BAD_MANIFEST');
    const archivePath = normalizeRel(entry.archivePath, 'preset.archivePath');
    if (!seen.has(archivePath)) fail(`preset 不在 replacements 中：${archivePath}`, 'BAD_MANIFEST');
    if (presetTargets.has(archivePath)) fail(`preset 重复：${archivePath}`, 'BAD_MANIFEST');
    if (typeof entry.id !== 'string' || entry.id.length === 0) fail(`preset.id 非法：${archivePath}`, 'BAD_MANIFEST');
    presetTargets.add(archivePath);
  }
  if (manifest.expectedEnabledConfigs !== manifest.presets.length * 2) {
    fail('preset 数量与 expectedEnabledConfigs 不一致', 'BAD_MANIFEST');
  }
}

function loadManifest(manifestPath) {
  let text;
  try {
    text = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    fail(`无法读取 manifest：${manifestPath}：${error.message}`, 'BAD_MANIFEST');
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (error) {
    fail(`manifest.json 不是有效 JSON：${error.message}`, 'BAD_MANIFEST');
  }
  validateManifestShape(manifest);
  return manifest;
}

function loadReplacements(baseDir, manifest) {
  return manifest.replacements.map(entry => {
    const payloadPath = resolveInside(baseDir, entry.payload, 'replacement.payload');
    let buffer;
    try {
      buffer = fs.readFileSync(payloadPath);
    } catch (error) {
      fail(`无法读取 payload ${entry.payload}：${error.message}`, 'PAYLOAD_MISSING');
    }
    if (buffer.length !== entry.size) {
      fail(`payload 大小不匹配：${entry.payload} (${buffer.length} != ${entry.size})`, 'PAYLOAD_MISMATCH');
    }
    const hash = sha256Buffer(buffer);
    if (hash !== entry.sha256) {
      fail(`payload SHA-256 不匹配：${entry.payload} (${hash} != ${entry.sha256})`, 'PAYLOAD_MISMATCH');
    }
    return {
      archivePath: normalizeRel(entry.archivePath, 'replacement.archivePath'),
      payloadRel: normalizeRel(entry.payload, 'replacement.payload'),
      payloadPath,
      buffer,
      sha256: hash,
      size: buffer.length,
    };
  });
}

function findPluginRow(text, id) {
  const lines = text.split(/\r?\n/);
  const pattern = new RegExp(`^(\\s*)- id: ${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
  const matches = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index]);
    if (match) matches.push({ index, indent: match[1].length });
  }
  if (matches.length !== 1) return null;
  const start = matches[0];
  let end = lines.length;
  for (let index = start.index + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= start.indent && /^-\s/.test(line.slice(indent))) {
      end = index;
      break;
    }
    if (indent < start.indent) {
      end = index;
      break;
    }
  }
  const block = lines.slice(start.index, end);
  let waitReminderIndent = null;
  let enabled = false;
  let waitReminderCount = 0;
  for (const line of block) {
    if (line.trim().length === 0 || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (/^waitReminder:\s*$/.test(trimmed)) {
      waitReminderCount += 1;
      waitReminderIndent = indent;
      continue;
    }
    if (waitReminderIndent !== null && indent <= waitReminderIndent && !trimmed.startsWith('#')) {
      waitReminderIndent = null;
    }
    if (waitReminderIndent !== null && trimmed === 'enabled: true' && indent > waitReminderIndent) {
      enabled = true;
    }
  }
  return { id, enabled, waitReminderCount, block };
}

function auditPresetFile(text, id) {
  const lines = text.split(/\r?\n/);
  const waitReminderKeys = lines.filter(line => /^\s*waitReminder:\s*$/.test(line)).length;
  const enabledValues = lines.filter(line => /^\s*enabled: true\s*$/.test(line)).length;
  const jobs = findPluginRow(text, 'tool-jobs');
  const control = findPluginRow(text, 'tool-subagent-control');
  const rows = [jobs, control];
  const enabled = rows.filter(row => row !== null && row.enabled === true).length;
  if (waitReminderKeys !== 2 || enabledValues !== 2 || enabled !== 2) {
    fail(`预设 ${id} 中 waitReminder.enabled 校验失败：waitReminder keys=${waitReminderKeys}, enabled:true lines=${enabledValues}, rows enabled=${enabled}`, 'PRESET_CHECK_FAILED');
  }
  for (const row of rows) {
    if (row === null || row.waitReminderCount !== 1) {
      fail(`预设 ${id} 中找不到唯一的 ${row ? row.id : 'plugin'} 配置块`, 'PRESET_CHECK_FAILED');
    }
  }
  return {
    id,
    enabled,
    rows: [jobs, control].map(row => ({ id: row.id, enabled: row.enabled })),
  };
}

function classifyArchive(archivePath, manifest) {
  const stat = fs.statSync(archivePath);
  if (!stat.isFile()) fail(`目标不是普通文件：${archivePath}`, 'ARCHIVE_NOT_FILE');
  const hash = sha256File(archivePath);
  let status = 'unknown';
  if (stat.size === manifest.originalArchive.size && hash === manifest.originalArchive.sha256) status = 'original';
  else if (stat.size === manifest.patchedArchive.size && hash === manifest.patchedArchive.sha256) status = 'patched';
  return { path: archivePath, size: stat.size, sha256: hash, status };
}

function backupPathFor(archivePath, manifest) {
  return `${archivePath}${manifest.backupSuffix}`;
}

function lockPathFor(archivePath) {
  return `${archivePath}.dsh-wait-reminders.lock`;
}

function acquireLock(archivePath) {
  const lockPath = lockPathFor(archivePath);
  let fd;
  try {
    fd = fs.openSync(lockPath, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST') {
      fail(`检测到操作锁：${lockPath}。请确认没有另一个安装/卸载进程仍在运行；只有确认没有进程运行时才手动删除该锁文件。`, 'LOCKED');
    }
    fail(`无法创建锁文件 ${lockPath}：${error.message}`, 'LOCK_FAILED');
  }
  try {
    const record = Buffer.from(JSON.stringify({ pid: process.pid, time: new Date().toISOString() }), 'utf8');
    fs.writeSync(fd, record, 0, record.length, 0);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  let released = false;
  return {
    path: lockPath,
    release() {
      if (released) return;
      released = true;
      try { fs.unlinkSync(lockPath); } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    },
  };
}

function verifyBackupFile(backupPath, manifest) {
  let stat;
  try {
    stat = fs.statSync(backupPath);
  } catch (error) {
    fail(`找不到原始备份 ${backupPath}：${error.message}`, 'BACKUP_MISSING');
  }
  if (!stat.isFile()) fail(`备份不是普通文件：${backupPath}`, 'BACKUP_INVALID');
  const hash = sha256File(backupPath);
  if (stat.size !== manifest.originalArchive.size || hash !== manifest.originalArchive.sha256) {
    fail(`原始备份校验失败：${backupPath} (size=${stat.size}, sha256=${hash})`, 'BACKUP_INVALID');
  }
  return { path: backupPath, size: stat.size, sha256: hash };
}

function copyFileWithFsync(sourcePath, destinationPath, expectedSha256) {
  const hash = crypto.createHash('sha256');
  const input = fs.openSync(sourcePath, 'r');
  const output = fs.openSync(destinationPath, 'wx');
  try {
    const buffer = Buffer.allocUnsafe(BLOCK_SIZE);
    let position = 0;
    for (;;) {
      const read = fs.readSync(input, buffer, 0, buffer.length, position);
      if (read <= 0) break;
      const chunk = buffer.subarray(0, read);
      hash.update(chunk);
      writeExact(output, chunk, 0, read, position);
      position += read;
    }
    fs.fsyncSync(output);
    const digest = hash.digest('hex');
    if (expectedSha256 && digest !== expectedSha256) {
      fail(`复制得到的 SHA-256 不匹配：${digest} != ${expectedSha256}`, 'COPY_HASH_MISMATCH');
    }
    return digest;
  } finally {
    fs.closeSync(output);
    fs.closeSync(input);
  }
}

function ensureOriginalBackup(archivePath, manifest) {
  const backupPath = backupPathFor(archivePath, manifest);
  try {
    return { ...verifyBackupFile(backupPath, manifest), created: false };
  } catch (error) {
    if (!(error instanceof PatchError) || error.code !== 'BACKUP_MISSING') throw error;
  }
  const tempPath = `${backupPath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    copyFileWithFsync(archivePath, tempPath, manifest.originalArchive.sha256);
    try {
      fs.renameSync(tempPath, backupPath);
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'EPERM' || error.code === 'EACCES') {
        try { fs.unlinkSync(tempPath); } catch (_) { /* best effort */ }
        const existing = verifyBackupFile(backupPath, manifest);
        return { ...existing, created: false };
      }
      throw error;
    }
    const verified = verifyBackupFile(backupPath, manifest);
    return { ...verified, created: true };
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch (_) { /* best effort */ }
    if (error instanceof PatchError) throw error;
    fail(`创建原始备份失败：${error.message}`, 'BACKUP_FAILED');
  }
}

function buildCandidate({ originalArchivePath, manifest, baseDir, outputPath }) {
  validateManifestShape(manifest);
  let stat;
  try {
    stat = fs.statSync(originalArchivePath);
  } catch (error) {
    fail(`无法读取原始归档 ${originalArchivePath}：${error.message}`, 'ARCHIVE_MISSING');
  }
  if (!stat.isFile() || stat.size !== manifest.originalArchive.size) {
    fail(`原始归档大小与 manifest 不匹配：${stat.size} != ${manifest.originalArchive.size}`, 'ORIGINAL_MISMATCH');
  }
  const originalHash = sha256File(originalArchivePath);
  if (originalHash !== manifest.originalArchive.sha256) {
    fail(`原始归档 SHA-256 与 manifest 不匹配：${originalHash} != ${manifest.originalArchive.sha256}`, 'ORIGINAL_MISMATCH');
  }
  const original = parseArchiveFile(originalArchivePath);
  auditLayout(original);
  assertInventory(original, manifest.inventory, '原始归档 inventory');

  const replacements = loadReplacements(baseDir, manifest);
  const header = JSON.parse(JSON.stringify(original.header));
  let nextOffset = BigInt(original.dataLength);
  const applied = [];
  for (const item of replacements) {
    const node = getNodeRequired(header, item.archivePath);
    if (Object.prototype.hasOwnProperty.call(node, 'files') || Object.prototype.hasOwnProperty.call(node, 'link') || node.unpacked === true) {
      fail(`目标不是 packed 普通文件：${item.archivePath}`, 'BAD_TARGET');
    }
    if (!Number.isSafeInteger(node.size) || typeof node.offset !== 'string') {
      fail(`目标缺少 size/offset：${item.archivePath}`, 'BAD_TARGET');
    }
    applied.push({
      archivePath: item.archivePath,
      payload: item.payloadRel,
      oldSize: node.size,
      oldOffset: node.offset,
      newOffset: String(nextOffset),
      newSize: item.size,
      sha256: item.sha256,
    });
    node.size = item.size;
    node.offset = String(nextOffset);
    node.integrity = integrityFor(item.buffer);
    nextOffset += BigInt(item.size);
  }

  const encoded = encodeHeader(header);
  const outputFd = fs.openSync(outputPath, 'wx');
  let inputFd = null;
  try {
    writeExact(outputFd, encoded.prefix, 0, encoded.prefix.length, 0);
    inputFd = fs.openSync(originalArchivePath, 'r');
    const buffer = Buffer.allocUnsafe(BLOCK_SIZE);
    let remaining = original.dataLength;
    let sourcePosition = original.dataStart;
    let targetPosition = encoded.dataStart;
    while (remaining > 0) {
      const want = Math.min(buffer.length, remaining);
      const read = fs.readSync(inputFd, buffer, 0, want, sourcePosition);
      if (read <= 0) fail('复制原始数据区时意外到达文件结尾', 'UNEXPECTED_EOF');
      writeExact(outputFd, buffer, 0, read, targetPosition);
      sourcePosition += read;
      targetPosition += read;
      remaining -= read;
    }
    for (const item of replacements) {
      writeExact(outputFd, item.buffer, 0, item.buffer.length, targetPosition);
      targetPosition += item.buffer.length;
    }
    fs.fsyncSync(outputFd);
  } finally {
    if (inputFd !== null) fs.closeSync(inputFd);
    fs.closeSync(outputFd);
  }

  const candidateMeta = parseArchiveFile(outputPath);
  auditLayout(candidateMeta);
  assertInventory(candidateMeta, manifest.inventory, '候选归档 inventory');
  const candidateSize = fs.statSync(outputPath).size;
  const candidateHash = sha256File(outputPath);
  if (candidateSize !== manifest.patchedArchive.size || candidateHash !== manifest.patchedArchive.sha256) {
    fail(`候选归档与 manifest.patchedArchive 不一致：size=${candidateSize}, sha256=${candidateHash}`, 'CANDIDATE_MISMATCH');
  }
  const inPlaceCompatible = candidateMeta.dataStart === original.dataStart;
  return {
    outputPath,
    original,
    candidateMeta,
    candidateSize,
    candidateHash,
    inPlaceCompatible,
    applied,
  };
}

function validatePatchedArchive({ archivePath, manifest, baseDir, checkArchiveHash = true }) {
  validateManifestShape(manifest);
  const meta = parseArchiveFile(archivePath);
  const layout = auditLayout(meta);
  const inv = assertInventory(meta, manifest.inventory, '安装后的 inventory');
  const size = fs.statSync(archivePath).size;
  const hash = sha256File(archivePath);
  if (checkArchiveHash) {
    if (size === manifest.originalArchive.size && hash === manifest.originalArchive.sha256) {
      fail('归档仍是未打补丁的原始版本', 'UNPATCHED');
    }
    if (size !== manifest.patchedArchive.size || hash !== manifest.patchedArchive.sha256) {
      fail(`归档与受支持的已打补丁版本不一致：size=${size}, sha256=${hash}`, 'PATCHED_HASH_MISMATCH');
    }
  }
  if (meta.size !== size) fail('归档在读取期间发生了变化', 'ARCHIVE_CHANGED');

  const replacements = loadReplacements(baseDir, manifest);
  const targetSet = new Set(replacements.map(item => item.archivePath));
  const targetResults = [];
  const presetTexts = new Map();
  const fd = fs.openSync(archivePath, 'r');
  try {
    for (const item of replacements) {
      const node = getNodeRequired(meta.header, item.archivePath);
      if (Object.prototype.hasOwnProperty.call(node, 'files') || Object.prototype.hasOwnProperty.call(node, 'link') || node.unpacked === true) {
        fail(`安装后的目标不是 packed 文件：${item.archivePath}`, 'BAD_TARGET');
      }
      if (node.size !== item.size) {
        fail(`安装后的目标大小不匹配：${item.archivePath} (${node.size} != ${item.size})`, 'TARGET_SIZE_MISMATCH');
      }
      const bytes = readPackedNode(fd, meta, node, item.archivePath);
      if (Buffer.compare(bytes, item.buffer) !== 0) {
        fail(`安装后的目标内容与 payload 不一致：${item.archivePath}`, 'TARGET_CONTENT_MISMATCH');
      }
      assertIntegrity(node, bytes, item.archivePath);
      targetResults.push({
        archivePath: item.archivePath,
        payload: item.payloadRel,
        size: bytes.length,
        sha256: item.sha256,
        offset: node.offset,
        integrity: 'ok',
      });
      if (manifest.presets.some(preset => preset.archivePath === item.archivePath)) {
        presetTexts.set(item.archivePath, bytes.toString('utf8'));
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  const presetResults = manifest.presets.map(preset => {
    const text = presetTexts.get(preset.archivePath);
    if (text === undefined) fail(`缺少预设内容：${preset.archivePath}`, 'PRESET_CHECK_FAILED');
    return { ...auditPresetFile(text, preset.id), archivePath: preset.archivePath };
  });
  const enabledConfigs = presetResults.reduce((sum, result) => sum + result.enabled, 0);
  if (enabledConfigs !== manifest.expectedEnabledConfigs) {
    fail(`启用的 waitReminder 配置数量不是 ${manifest.expectedEnabledConfigs}：${enabledConfigs}`, 'PRESET_CHECK_FAILED');
  }

  return {
    archivePath,
    size,
    sha256: hash,
    headerSize: meta.headerSize,
    dataLength: meta.dataLength,
    layout,
    inventory: inv,
    targets: targetResults,
    presets: presetResults,
    enabledConfigs,
    targetSet,
  };
}

function compareHeaders(baselineMeta, patchedMeta, targetSet) {
  const changed = new Map();
  function compareFiles(oldFiles, newFiles, base) {
    const oldNames = Object.keys(oldFiles);
    const newNames = Object.keys(newFiles);
    if (oldNames.length !== newNames.length) fail(`目录条目数量变化：${base || '<root>'}`, 'HEADER_DIFF');
    for (let index = 0; index < oldNames.length; index += 1) {
      const name = oldNames[index];
      if (name !== newNames[index]) fail(`目录条目顺序/名称变化：${base ? `${base}/${name}` : name}`, 'HEADER_DIFF');
      const rel = base ? `${base}/${name}` : name;
      const oldChild = oldFiles[name];
      const newChild = newFiles[name];
      const isDir = Object.prototype.hasOwnProperty.call(oldChild, 'files') || Object.prototype.hasOwnProperty.call(newChild, 'files');
      if (Object.prototype.hasOwnProperty.call(oldChild, 'files') !== Object.prototype.hasOwnProperty.call(newChild, 'files')) {
        fail(`条目类型变化：${rel}`, 'HEADER_DIFF');
      }
      compareNode(oldChild, newChild, rel, isDir ? false : targetSet.has(rel));
    }
  }
  function compareNode(oldNode, newNode, rel, isTarget) {
    if (!isPlainObject(oldNode) || !isPlainObject(newNode)) fail(`无效头节点：${rel || '<root>'}`, 'HEADER_DIFF');
    const oldKeys = Object.keys(oldNode);
    const newKeys = Object.keys(newNode);
    if (oldKeys.length !== newKeys.length || oldKeys.some((key, index) => key !== newKeys[index])) {
      fail(`头节点键集合或顺序变化：${rel || '<root>'}`, 'HEADER_DIFF');
    }
    let sizeChanged = false;
    let offsetChanged = false;
    let integrityChanged = false;
    for (const key of oldKeys) {
      if (key === 'files') {
        compareFiles(oldNode.files, newNode.files, rel);
        continue;
      }
      const oldValue = JSON.stringify(oldNode[key]);
      const newValue = JSON.stringify(newNode[key]);
      if (isTarget && (key === 'size' || key === 'offset' || key === 'integrity')) {
        if (oldValue !== newValue) {
          if (key === 'size') sizeChanged = true;
          else if (key === 'offset') offsetChanged = true;
          else integrityChanged = true;
        }
        continue;
      }
      if (oldValue !== newValue) {
        fail(`未允许的头字段变化：${rel || '<root>'} 的 ${key}`, 'HEADER_DIFF');
      }
    }
    if (isTarget) {
      if (!offsetChanged || !integrityChanged) {
        fail(`目标头字段没有完整变化：${rel} (size=${sizeChanged}, offset=${offsetChanged}, integrity=${integrityChanged})`, 'HEADER_DIFF');
      }
      changed.set(rel, { sizeChanged, offsetChanged, integrityChanged });
    }
  }
  compareNode(baselineMeta.header, patchedMeta.header, '', false);
  if (changed.size !== targetSet.size) {
    fail(`实际发生变化的头部目标数量不是 ${targetSet.size}：${changed.size}`, 'HEADER_DIFF');
  }
  return Array.from(changed.keys()).sort(compareAscii);
}

function compareWithBaseline(patchedMeta, baselineMeta, manifest) {
  const baselineHash = sha256File(baselineMeta.path);
  if (baselineMeta.size !== manifest.originalArchive.size || baselineHash !== manifest.originalArchive.sha256) {
    fail(`baseline 不是受支持的原始归档：${baselineMeta.path}`, 'BASELINE_MISMATCH');
  }
  const baselineInv = assertInventory(baselineMeta, manifest.inventory, 'baseline inventory');
  const patchedInv = inventory(patchedMeta.header);
  if (JSON.stringify(baselineInv) !== JSON.stringify(patchedInv)) {
    fail('安装前后的文件清单不一致', 'INVENTORY_MISMATCH');
  }
  const targetSet = new Set(manifest.replacements.map(entry => entry.archivePath));
  const changedTargets = compareHeaders(baselineMeta, patchedMeta, targetSet);

  const candidates = [];
  walkHeader(patchedMeta.header, (rel, _node, kind) => {
    if (kind === 'packed' && !targetSet.has(rel)) candidates.push(rel);
  });
  candidates.sort(compareAscii);
  const samplePaths = [];
  if (candidates.length > 0) {
    const positions = [
      0,
      Math.floor((candidates.length - 1) / 4),
      Math.floor((candidates.length - 1) / 2),
      Math.floor(((candidates.length - 1) * 3) / 4),
      candidates.length - 1,
    ];
    for (const position of positions) {
      const rel = candidates[position];
      if (!samplePaths.includes(rel)) samplePaths.push(rel);
    }
  }
  const samples = [];
  const baselineFd = fs.openSync(baselineMeta.path, 'r');
  const patchedFd = fs.openSync(patchedMeta.path, 'r');
  try {
    for (const rel of samplePaths) {
      const oldNode = getNodeRequired(baselineMeta.header, rel);
      const newNode = getNodeRequired(patchedMeta.header, rel);
      const oldBytes = readPackedNode(baselineFd, baselineMeta, oldNode, rel);
      const newBytes = readPackedNode(patchedFd, patchedMeta, newNode, rel);
      if (Buffer.compare(oldBytes, newBytes) !== 0) {
        fail(`未修改文件抽样字节不一致：${rel}`, 'UNTOUCHED_FILE_MISMATCH');
      }
      samples.push({ path: rel, size: oldBytes.length, sha256: sha256Buffer(oldBytes) });
    }
  } finally {
    fs.closeSync(patchedFd);
    fs.closeSync(baselineFd);
  }
  return {
    baseline: { path: baselineMeta.path, size: baselineMeta.size, sha256: baselineHash },
    changedTargets,
    samples,
  };
}

function verifyInstallation({
  archivePath,
  manifest,
  baseDir,
  baselinePath = null,
  requireBackup = true,
}) {
  validateManifestShape(manifest);
  const expectedBackupPath = backupPathFor(archivePath, manifest);
  let backup = null;
  let backupError = null;
  try {
    backup = verifyBackupFile(expectedBackupPath, manifest);
  } catch (error) {
    backupError = error;
  }
  if (requireBackup && backup === null) {
    fail(`安装缺少可回滚的原始备份：${expectedBackupPath}（${backupError ? backupError.message : '不存在'}）。如只需检查归档本身可加 --no-backup-check。`, 'BACKUP_MISSING');
  }

  const verification = validatePatchedArchive({ archivePath, manifest, baseDir });
  let compare = null;
  let baselineSource = 'none';
  let chosenBaseline = null;
  if (baselinePath) {
    chosenBaseline = path.resolve(baselinePath);
    baselineSource = 'explicit';
  } else if (backup !== null) {
    chosenBaseline = expectedBackupPath;
    baselineSource = 'backup';
  }
  if (chosenBaseline !== null) {
    const baselineMeta = parseArchiveFile(chosenBaseline);
    auditLayout(baselineMeta);
    const patchedMeta = parseArchiveFile(archivePath);
    auditLayout(patchedMeta);
    compare = compareWithBaseline(patchedMeta, baselineMeta, manifest);
  }
  return {
    ...verification,
    backup,
    backupPath: expectedBackupPath,
    baselineSource,
    compare,
  };
}

function restoreArchiveInPlace(archivePath, backupPath, expectedOriginal) {
  const backupStat = fs.statSync(backupPath);
  if (backupStat.size !== expectedOriginal.size) {
    fail(`备份大小不匹配：${backupStat.size} != ${expectedOriginal.size}`, 'BACKUP_INVALID');
  }
  const backupHashBefore = sha256File(backupPath);
  if (backupHashBefore !== expectedOriginal.sha256) {
    fail(`备份 SHA-256 不匹配：${backupHashBefore} != ${expectedOriginal.sha256}`, 'BACKUP_INVALID');
  }

  let targetExists = fs.existsSync(archivePath);
  if (targetExists) {
    const targetStat = fs.statSync(archivePath);
    if (!targetStat.isFile()) fail(`目标不是普通文件：${archivePath}`, 'ARCHIVE_NOT_FILE');
    if (targetStat.size === expectedOriginal.size && sha256File(archivePath) === expectedOriginal.sha256) {
      return { status: 'already-original', archiveSha256: expectedOriginal.sha256, size: expectedOriginal.size };
    }
    const targetFd = fs.openSync(archivePath, 'r+');
    const backupFd = fs.openSync(backupPath, 'r');
    try {
      const buffer = Buffer.allocUnsafe(BLOCK_SIZE);
      let position = 0;
      for (;;) {
        const read = fs.readSync(backupFd, buffer, 0, buffer.length, position);
        if (read <= 0) break;
        writeExact(targetFd, buffer, 0, read, position);
        position += read;
      }
      fs.ftruncateSync(targetFd, backupStat.size);
      fs.fsyncSync(targetFd);
    } finally {
      fs.closeSync(backupFd);
      fs.closeSync(targetFd);
    }
    const newSize = fs.statSync(archivePath).size;
    const newHash = sha256File(archivePath);
    if (newSize !== expectedOriginal.size || newHash !== expectedOriginal.sha256) {
      fail(`原地恢复后的归档校验失败：size=${newSize}, sha256=${newHash}。备份仍然完好，可再次运行恢复。`, 'RESTORE_VERIFY_FAILED');
    }
    return { status: 'restored-in-place', archiveSha256: newHash, size: newSize };
  }

  const tempPath = `${archivePath}.restore-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    copyFileWithFsync(backupPath, tempPath, expectedOriginal.sha256);
    fs.renameSync(tempPath, archivePath);
  } catch (error) {
    try { fs.unlinkSync(tempPath); } catch (_) { /* best effort */ }
    if (error instanceof PatchError) throw error;
    fail(`无法从备份创建归档：${error.message}`, 'RESTORE_FAILED');
  }
  const newSize = fs.statSync(archivePath).size;
  const newHash = sha256File(archivePath);
  if (newSize !== expectedOriginal.size || newHash !== expectedOriginal.sha256) {
    fail(`复制恢复后的归档校验失败：size=${newSize}, sha256=${newHash}`, 'RESTORE_VERIFY_FAILED');
  }
  return { status: 'copied-from-backup', archiveSha256: newHash, size: newSize };
}

function installCandidateInPlace({ archivePath, candidatePath, originalMeta, candidateMeta, backupPath, manifest }) {
  const before = classifyArchive(archivePath, manifest);
  if (before.status !== 'original') {
    fail(`写入前目标已不是原始归档（状态 ${before.status}, sha256=${before.sha256}）。未做任何修改。`, 'ARCHIVE_CHANGED');
  }
  if (originalMeta.headerSize !== candidateMeta.headerSize) {
    fail('候选归档的头部大小与原始归档不同，无法在保持文件锁的情况下原地更新（例如应用正在运行）。请完全退出应用后再试；本工具不会用不安全的方式重命名替换。', 'INPLACE_INCOMPATIBLE');
  }
  const backup = verifyBackupFile(backupPath, manifest);
  if (backup.sha256 !== manifest.originalArchive.sha256) fail('备份与原始归档不匹配', 'BACKUP_INVALID');

  let startedWriting = false;
  let liveFd = null;
  let candidateFd = null;
  try {
    liveFd = fs.openSync(archivePath, 'r+');
    candidateFd = fs.openSync(candidatePath, 'r');
    const liveStat = fs.fstatSync(liveFd);
    if (liveStat.size !== originalMeta.size) {
      fail('目标归档大小在安装过程中发生了变化，未写入任何数据。', 'ARCHIVE_CHANGED');
    }
    const dataStart = originalMeta.dataStart;
    const oldHead = Buffer.alloc(dataStart);
    const newHead = Buffer.alloc(candidateMeta.dataStart);
    readExact(liveFd, oldHead, 0, dataStart, 0);
    readExact(candidateFd, newHead, 0, candidateMeta.dataStart, 0);
    if (!oldHead.subarray(0, 8).equals(newHead.subarray(0, 8))) {
      fail('头部长度 Pickle 发生变化，无法原地更新。', 'INPLACE_INCOMPATIBLE');
    }
    if (candidateMeta.size <= originalMeta.size) fail('候选归档没有更大，无法追加。', 'INPLACE_INCOMPATIBLE');
    const appendLength = candidateMeta.size - originalMeta.size;
    const tail = Buffer.allocUnsafe(appendLength);
    readExact(candidateFd, tail, 0, appendLength, originalMeta.size);

    const runs = [];
    let runStart = -1;
    let lastChanged = -1;
    for (let index = 0; index < dataStart; index += 1) {
      if (oldHead[index] !== newHead[index]) {
        if (runStart < 0) runStart = index;
        else if (index !== lastChanged + 1) {
          runs.push([runStart, lastChanged + 1 - runStart]);
          runStart = index;
        }
        lastChanged = index;
      }
    }
    if (runStart >= 0) runs.push([runStart, lastChanged + 1 - runStart]);
    if (runs.length === 0) fail('归档头部没有差异，未写入任何数据。', 'INPLACE_INCOMPATIBLE');

    startedWriting = true;
    writeExact(liveFd, tail, 0, appendLength, originalMeta.size);
    fs.fsyncSync(liveFd);
    const tailCheck = Buffer.allocUnsafe(appendLength);
    readExact(liveFd, tailCheck, 0, appendLength, originalMeta.size);
    if (!tail.equals(tailCheck)) fail('追加数据回读校验失败。', 'TAIL_VERIFY_FAILED');

    for (const [offset, length] of runs) {
      writeExact(liveFd, newHead, offset, length, offset);
    }
    fs.fsyncSync(liveFd);
    fs.closeSync(candidateFd);
    candidateFd = null;
    fs.closeSync(liveFd);
    liveFd = null;

    const installedSize = fs.statSync(archivePath).size;
    const installedHash = sha256File(archivePath);
    if (installedSize !== manifest.patchedArchive.size || installedHash !== manifest.patchedArchive.sha256) {
      fail(`写入后的归档校验失败：size=${installedSize}, sha256=${installedHash}`, 'INSTALL_VERIFY_FAILED');
    }
    return {
      status: 'patched-in-place',
      archiveSha256: installedHash,
      size: installedSize,
      appendedBytes: appendLength,
      headerRuns: runs.length,
      backup,
    };
  } catch (error) {
    if (candidateFd !== null) {
      try { fs.closeSync(candidateFd); } catch (_) { /* best effort */ }
    }
    if (liveFd !== null) {
      try { fs.closeSync(liveFd); } catch (_) { /* best effort */ }
    }
    if (startedWriting) {
      const message = error instanceof Error ? error.message : String(error);
      let rollbackFailure = null;
      try {
        restoreArchiveInPlace(archivePath, backupPath, manifest.originalArchive);
      } catch (rollbackError) {
        rollbackFailure = rollbackError;
      }
      if (rollbackFailure === null) {
        fail(`${message}；已自动从备份回滚到原始归档（sha256=${manifest.originalArchive.sha256}）`, 'INSTALL_ROLLED_BACK');
      }
      const rollbackMessage = rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure);
      fail(`安装失败：${message}；自动回滚也失败：${rollbackMessage}。原始备份位于 ${backupPath}，请勿删除，并运行 uninstall 脚本恢复`, 'ROLLBACK_FAILED');
    }
    throw error;
  }
}

module.exports = {
  BLOCK_SIZE,
  PatchError,
  fail,
  align4,
  sha256Buffer,
  sha256File,
  parseArchiveFile,
  encodeHeader,
  getNode,
  getNodeRequired,
  walkHeader,
  inventory,
  auditLayout,
  integrityFor,
  assertIntegrity,
  readPackedNode,
  extractPackedFile,
  loadManifest,
  validateManifestShape,
  loadReplacements,
  auditPresetFile,
  classifyArchive,
  backupPathFor,
  lockPathFor,
  acquireLock,
  verifyBackupFile,
  ensureOriginalBackup,
  buildCandidate,
  validatePatchedArchive,
  compareWithBaseline,
  verifyInstallation,
  restoreArchiveInPlace,
  installCandidateInPlace,
};
