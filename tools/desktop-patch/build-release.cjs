'use strict';

/**
 * Rebuild the downloadable release zip and checksum manifests using only Node
 * built-in modules. Run from anywhere:
 *   node tools/desktop-patch/build-release.cjs
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

if (process.versions && process.versions.electron) process.noAsar = true;

const BASE_DIR = __dirname;
const REPO_ROOT = path.resolve(BASE_DIR, '..', '..');
const ZIP_NAME = 'dsh-wait-reminders-desktop-0.4.0-rc.1.zip';
const ZIP_PATH = path.join(REPO_ROOT, 'release', ZIP_NAME);
const RELEASE_SUMS_PATH = path.join(REPO_ROOT, 'release', 'SHA256SUMS');
const TOOL_SUMS_PATH = path.join(BASE_DIR, 'SHA256SUMS');
const lib = require('./asar-lite.cjs');

const RUNTIME_FILES = [
  'README.md',
  'asar-lite.cjs',
  'build-release.cjs',
  'cli-common.cjs',
  'install.cmd',
  'install.cjs',
  'manifest.json',
  'selftest.cjs',
  'uninstall.cmd',
  'uninstall.cjs',
  'verify.cmd',
  'verify.cjs',
];
const ZIP_EXCLUDE = new Set(['build-release.cjs', 'SHA256SUMS']);

function sha256(buffer) {
  return lib.sha256Buffer(buffer);
}

function collectFiles(dir, base = '') {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(abs, rel));
    else if (entry.isFile()) files.push(rel);
    else throw new Error(`unexpected non-file in package directory: ${rel}`);
  }
  return files;
}

function sumLine(hash, rel) {
  return `${hash}  ${rel}\n`;
}

function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer) >>> 0;
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  // Fixed timestamp: 2026-12-28 00:00:00 (DOS date/time) for reproducible bytes.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (12 << 5) | 28;
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const item of files) {
    const name = Buffer.from(item.rel, 'utf8');
    const raw = item.data;
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const method = useDeflate ? 8 : 0;
    const body = useDeflate ? deflated : raw;
    const crc = crc32(raw);
    const flags = 0x0800;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function writeFileAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp-${process.pid}`;
  const fd = fs.openSync(temp, 'wx');
  try {
    let done = 0;
    while (done < data.length) {
      const written = fs.writeSync(fd, data, done, data.length - done);
      if (written <= 0) throw new Error('short write');
      done += written;
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, filePath);
}

function main() {
  const manifest = lib.loadManifest(path.join(BASE_DIR, 'manifest.json'));
  const replacements = lib.loadReplacements(BASE_DIR, manifest);
  const payloadRelSet = new Set(replacements.map(item => item.payloadRel));
  const actualPayload = collectFiles(path.join(BASE_DIR, 'payload')).map(rel => `payload/${rel}`).sort();
  if (actualPayload.length !== payloadRelSet.size || actualPayload.some(rel => !payloadRelSet.has(rel))) {
    throw new Error(`payload/ 中存在未被 manifest 引用的文件或缺少文件: files=${JSON.stringify(actualPayload)}`);
  }
  for (const required of RUNTIME_FILES) {
    if (!fs.existsSync(path.join(BASE_DIR, required))) throw new Error(`缺少发布文件: ${required}`);
  }

  const runtimeFiles = [...new Set([...RUNTIME_FILES, ...actualPayload])].sort();
  const zipEntries = runtimeFiles.filter(rel => !ZIP_EXCLUDE.has(rel));
  const internalSums = zipEntries.map(rel => {
    const data = fs.readFileSync(path.join(BASE_DIR, rel));
    return { rel, data, sha256: sha256(data) };
  });
  const internalSumsText = internalSums.map(item => sumLine(item.sha256, item.rel)).join('');
  const entries = [...internalSums.map(item => ({ rel: item.rel, data: item.data })), {
    rel: 'SHA256SUMS',
    data: Buffer.from(internalSumsText, 'utf8'),
  }].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const zipBuffer = makeZip(entries);
  writeFileAtomic(ZIP_PATH, zipBuffer);
  const zipHash = sha256(zipBuffer);

  const toolSums = runtimeFiles.map(rel => sumLine(sha256(fs.readFileSync(path.join(BASE_DIR, rel))), rel)).join('');
  writeFileAtomic(TOOL_SUMS_PATH, Buffer.from(toolSums, 'utf8'));
  writeFileAtomic(RELEASE_SUMS_PATH, Buffer.from(sumLine(zipHash, ZIP_NAME), 'utf8'));

  console.log(JSON.stringify({
    zip: ZIP_PATH,
    zipSize: zipBuffer.length,
    zipSha256: zipHash,
    entries: entries.map(entry => ({ path: entry.rel, size: entry.data.length })),
    toolsSha256Sums: TOOL_SUMS_PATH,
    releaseSha256Sums: RELEASE_SUMS_PATH,
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(`release build failed: ${error && error.stack ? error.stack : String(error)}`);
  process.exitCode = 1;
}
