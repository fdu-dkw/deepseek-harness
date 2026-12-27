'use strict';

if (process.versions && process.versions.electron) process.noAsar = true;

const fs = require('node:fs');
const path = require('node:path');
const { PatchError, fail, loadManifest } = require('./asar-lite.cjs');

function parseArgs(argv) {
  const opts = { help: false, json: false, noBackupCheck: false, removeBackup: false, forceRestore: false };
  const valueFlags = new Set(['--archive', '--app-dir', '--baseline', '--restore-from']);
  const boolFlags = new Set(['--help', '-h', '--json', '--no-backup-check', '--remove-backup', '--force-restore']);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--no-backup-check') {
      opts.noBackupCheck = true;
      continue;
    }
    if (arg === '--remove-backup') {
      opts.removeBackup = true;
      continue;
    }
    if (arg === '--force-restore') {
      opts.forceRestore = true;
      continue;
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      const equals = arg.indexOf('=');
      const flag = arg.slice(0, equals);
      const value = arg.slice(equals + 1);
      if (!valueFlags.has(flag)) throw new PatchError(`未知参数：${flag}`, 'USAGE');
      if (opts[flagToKey(flag)] !== undefined) throw new PatchError(`参数重复：${flag}`, 'USAGE');
      if (value.length === 0) throw new PatchError(`参数缺少值：${flag}`, 'USAGE');
      opts[flagToKey(flag)] = value;
      continue;
    }
    if (valueFlags.has(arg)) {
      if (index + 1 >= argv.length) throw new PatchError(`参数缺少值：${arg}`, 'USAGE');
      const value = argv[index + 1];
      index += 1;
      if (value.length === 0 || value.startsWith('--')) throw new PatchError(`参数缺少值：${arg}`, 'USAGE');
      if (opts[flagToKey(arg)] !== undefined) throw new PatchError(`参数重复：${arg}`, 'USAGE');
      opts[flagToKey(arg)] = value;
      continue;
    }
    if (boolFlags.has(arg)) {
      throw new PatchError(`未知参数：${arg}`, 'USAGE');
    }
    if (arg.startsWith('-')) throw new PatchError(`未知参数：${arg}`, 'USAGE');
    if (opts.archive !== undefined) throw new PatchError(`多余的参数：${arg}`, 'USAGE');
    opts.archive = arg;
  }
  return opts;
}

function flagToKey(flag) {
  if (flag === '--archive') return 'archive';
  if (flag === '--app-dir') return 'appDir';
  if (flag === '--baseline') return 'baseline';
  if (flag === '--restore-from') return 'restoreFrom';
  return flag;
}

function defaultArchivePath() {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'resources', 'app.asar');
  }
  return null;
}

function resolveArchivePath(opts) {
  if (opts.archive !== undefined && opts.appDir !== undefined) {
    throw new PatchError('--archive 与 --app-dir 只能指定一个', 'USAGE');
  }
  if (opts.archive !== undefined) return path.resolve(opts.archive);
  if (opts.appDir !== undefined) {
    const appDir = path.resolve(opts.appDir);
    const candidates = [
      path.join(appDir, 'resources', 'app.asar'),
      path.join(appDir, 'app.asar'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return candidates[0];
  }
  const fallback = defaultArchivePath();
  if (fallback) return fallback;
  throw new PatchError('当前平台没有默认的 Desktop 安装路径，请用 --archive 指定 app.asar，或用 --app-dir 指定 Desktop 应用目录。', 'USAGE');
}

function loadLocalManifest(baseDir = __dirname) {
  return loadManifest(path.join(baseDir, 'manifest.json'));
}

function runtimeDescription() {
  if (process.versions.electron) {
    return `Electron ${process.versions.electron} RunAsNode / Node ${process.versions.node} (${process.platform}-${process.arch})`;
  }
  return `Node ${process.versions.node} (${process.platform}-${process.arch})`;
}

function exitWithError(error, debug = process.env.DSH_PATCH_DEBUG === '1') {
  if (error instanceof PatchError) {
    console.error(`错误 [${error.code}]：${error.message}`);
    if (error.code === 'USAGE') console.error('使用 --help 查看用法。');
    if (debug && error.stack) console.error(error.stack);
  } else {
    console.error(`错误：${error && error.message ? error.message : String(error)}`);
    if (debug && error && error.stack) console.error(error.stack);
  }
  process.exitCode = (error instanceof PatchError && error.code === 'USAGE') ? 2 : 1;
}

module.exports = {
  parseArgs,
  resolveArchivePath,
  defaultArchivePath,
  loadLocalManifest,
  runtimeDescription,
  exitWithError,
  fail,
};
