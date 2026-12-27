'use strict';

// A disposable-copy self-test. It never installs into the live Desktop app.
// Usage: node selftest.cjs --original "C:\path\to\unpatched\app.asar" [--keep]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (process.versions && process.versions.electron) process.noAsar = true;

const BASE_DIR = __dirname;
const lib = require('./asar-lite.cjs');
const manifest = lib.loadManifest(path.join(BASE_DIR, 'manifest.json'));

function usage() {
  console.log(`用法:
  node selftest.cjs --original <官方未打补丁的 app.asar> [--keep]

说明:
  - 在系统临时目录中复制 --original 并测试安装/验证/重复安装/卸载恢复/升级保护/失败场景。
  - 不会读取或修改真实 Desktop 安装；--original 本身只读。
  - --keep 保留临时测试目录以便检查。`);
}

function parse(argv) {
  let original = null;
  let keep = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      usage();
      process.exit(0);
    }
    if (arg === '--keep') {
      keep = true;
      continue;
    }
    if (arg === '--original') {
      original = argv[index + 1];
      index += 1;
      if (!original) throw new Error('--original 缺少路径');
      continue;
    }
    if (arg.startsWith('--original=')) {
      original = arg.slice('--original='.length);
      continue;
    }
    throw new Error(`未知参数: ${arg}`);
  }
  if (!original) throw new Error('缺少 --original <path>');
  return { original: path.resolve(original), keep };
}

function runScript(scriptName, args) {
  const scriptPath = path.join(BASE_DIR, scriptName);
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_NO_PAUSE: '1' };
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function expectStatus(result, expected, label) {
  if (result.status !== expected) {
    throw new Error(`${label}: 期望退出码 ${expected}，实际 ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`);
  }
}

function sha256(file) {
  return lib.sha256File(file);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function printPass(label, detail = '') {
  console.log(`PASS ${label}${detail ? ` — ${detail}` : ''}`);
}

function runtimeLabel() {
  return process.versions.electron
    ? `Electron ${process.versions.electron} RunAsNode / Node ${process.versions.node}`
    : `Node ${process.versions.node}`;
}

function main() {
  const opts = parse(process.argv.slice(2));
  const originalHash = sha256(opts.original);
  const originalStat = fs.statSync(opts.original);
  if (originalStat.size !== manifest.originalArchive.size || originalHash !== manifest.originalArchive.sha256) {
    throw new Error(`--original 不是受支持的官方 0.4.0-rc.1 原始归档: size=${originalStat.size}, sha256=${originalHash}`);
  }
  console.log(`自测运行环境: ${runtimeLabel()} (${process.platform}-${process.arch})`);
  console.log(`输入原始归档: ${opts.original} (${originalStat.size} bytes, ${originalHash})`);
  console.log(`受支持原版: size=${manifest.originalArchive.size}, sha256=${manifest.originalArchive.sha256}`);
  console.log(`受支持补丁版: size=${manifest.patchedArchive.size}, sha256=${manifest.patchedArchive.sha256}`);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wait-reminders-selftest-'));
  let succeeded = false;
  try {
    const core = path.join(root, 'core');
    fs.mkdirSync(core);
    const archive = path.join(core, 'app.asar');
    const backup = lib.backupPathFor(archive, manifest);
    fs.copyFileSync(opts.original, archive);
    assert(sha256(archive) === originalHash, '复制后的归档哈希不一致');

    // 1. Clean install
    let result = runScript('install.cjs', ['--archive', archive]);
    expectStatus(result, 0, '首次安装');
    assert(sha256(archive) === manifest.patchedArchive.sha256, '安装后归档哈希不等于 manifest.patchedArchive');
    assert(fs.statSync(archive).size === manifest.patchedArchive.size, '安装后归档大小不匹配');
    assert(fs.existsSync(backup) && sha256(backup) === originalHash, '原始备份未创建或哈希不一致');
    assert(!fs.existsSync(`${archive}.dsh-wait-reminders.lock`), '安装后残留锁文件');
    printPass('clean-install', `archive=${manifest.patchedArchive.sha256} backup=${originalHash}`);

    // 2. Verify (JSON report)
    result = runScript('verify.cjs', ['--archive', archive, '--json']);
    expectStatus(result, 0, 'verify --json');
    const report = JSON.parse(result.stdout);
    assert(report.ok === true, 'verify report ok != true');
    assert(report.archiveSha256 === manifest.patchedArchive.sha256, 'verify 报告归档哈希不一致');
    assert(report.backup && report.backup.verified === true, 'verify 未验证原始备份');
    assert(report.inventory.leafEntries === manifest.inventory.leafEntries, 'verify 文件清单数量不一致');
    assert(report.targets.length === manifest.replacements.length, 'verify 目标数量不一致');
    assert(report.enabledConfigs === 6, 'verify 预设启用数不是 6');
    assert(report.baselineComparison.changedTargets.length === manifest.replacements.length, 'verify 头部差异目标数不匹配');
    assert(report.baselineComparison.untouchedSamples.length === 5, 'verify 未改文件抽样数不是 5');
    printPass('verify-json', `targets=${report.targets.length}/${manifest.replacements.length} enabled=${report.enabledConfigs}/6 samples=${report.baselineComparison.untouchedSamples.length}/5`);

    // 3. Idempotent reinstall
    const patchedHashBefore = sha256(archive);
    result = runScript('install.cjs', ['--archive', archive]);
    expectStatus(result, 0, '重复安装');
    assert(sha256(archive) === patchedHashBefore, '重复安装改变了归档');
    assert(!fs.existsSync(`${archive}.dsh-wait-reminders.lock`), '重复安装后残留锁文件');
    printPass('idempotent-install', '未写入任何字节，归档哈希保持不变');

    // 4. Uninstall / restore
    result = runScript('uninstall.cjs', ['--archive', archive]);
    expectStatus(result, 0, '卸载恢复');
    assert(sha256(archive) === originalHash, '恢复后归档哈希不等于原始哈希');
    assert(fs.statSync(archive).size === manifest.originalArchive.size, '恢复后归档大小不匹配');
    assert(fs.existsSync(backup) && sha256(backup) === originalHash, '恢复后备份不应丢失或变化');
    printPass('uninstall-restore', `archive=${originalHash} backup-retained=true`);

    // 5. Reinstall and recover an interrupted/unknown archive
    result = runScript('install.cjs', ['--archive', archive]);
    expectStatus(result, 0, '恢复后再次安装');
    assert(sha256(archive) === manifest.patchedArchive.sha256, '再次安装后哈希不一致');
    fs.appendFileSync(archive, Buffer.from('simulated-interruption'));
    const brokenHash = sha256(archive);
    result = runScript('install.cjs', ['--archive', archive]);
    expectStatus(result, 1, '对未知/中断归档运行 install');
    assert(sha256(archive) === brokenHash, 'install 修改了未知归档');
    result = runScript('uninstall.cjs', ['--archive', archive]);
    expectStatus(result, 1, '对未知归档运行默认 uninstall');
    assert(sha256(archive) === brokenHash, '默认 uninstall 覆盖了未知归档');
    result = runScript('uninstall.cjs', ['--archive', archive, '--force-restore']);
    expectStatus(result, 0, '--force-restore 恢复中断归档');
    assert(sha256(archive) === originalHash, '--force-restore 后哈希不是原始哈希');
    printPass('interrupted-archive-recovery', '默认拒绝未知归档，--force-restore 从原始备份恢复成功');

    // 6. Unknown archive rejection
    const unknownDir = path.join(root, 'unknown');
    fs.mkdirSync(unknownDir);
    const unknownArchive = path.join(unknownDir, 'app.asar');
    fs.writeFileSync(unknownArchive, 'not a supported archive');
    const unknownHash = sha256(unknownArchive);
    result = runScript('install.cjs', ['--archive', unknownArchive]);
    expectStatus(result, 1, '拒绝未知归档');
    assert(result.stderr.includes('UNSUPPORTED_ARCHIVE'), '未知归档错误码缺失');
    assert(sha256(unknownArchive) === unknownHash, '未知归档被修改');
    assert(!fs.existsSync(lib.backupPathFor(unknownArchive, manifest)), '未知归档不应创建备份');
    printPass('reject-unknown-archive', '未修改文件，也未创建备份');

    // 7. Mismatching existing backup rejection
    const badBackupDir = path.join(root, 'bad-backup');
    fs.mkdirSync(badBackupDir);
    const badBackupArchive = path.join(badBackupDir, 'app.asar');
    fs.copyFileSync(opts.original, badBackupArchive);
    fs.writeFileSync(lib.backupPathFor(badBackupArchive, manifest), 'wrong backup');
    result = runScript('install.cjs', ['--archive', badBackupArchive]);
    expectStatus(result, 1, '拒绝已存在但哈希错误的备份');
    assert(result.stderr.includes('BACKUP_INVALID'), '错误备份错误码缺失');
    assert(sha256(badBackupArchive) === originalHash, '错误备份场景修改了归档');
    assert(sha256(lib.backupPathFor(badBackupArchive, manifest)) !== originalHash, '错误备份被覆盖');
    printPass('reject-mismatching-backup', '未覆盖备份，未修改归档');

    // 8. Existing lock rejection
    const lockDir = path.join(root, 'lock');
    fs.mkdirSync(lockDir);
    const lockArchive = path.join(lockDir, 'app.asar');
    fs.copyFileSync(opts.original, lockArchive);
    fs.writeFileSync(`${lockArchive}.dsh-wait-reminders.lock`, '{"pid":1}');
    result = runScript('install.cjs', ['--archive', lockArchive]);
    expectStatus(result, 1, '拒绝已存在的锁');
    assert(result.stderr.includes('LOCKED'), '锁错误码缺失');
    assert(sha256(lockArchive) === originalHash, '锁存在时归档被修改');
    printPass('reject-existing-lock', '未修改归档或锁文件');

    // 9. Injected write failure -> automatic rollback
    const rollbackDir = path.join(root, 'rollback');
    fs.mkdirSync(rollbackDir);
    const rollbackArchive = path.join(rollbackDir, 'app.asar');
    fs.copyFileSync(opts.original, rollbackArchive);
    const rollbackBackup = lib.ensureOriginalBackup(rollbackArchive, manifest);
    const candidate = path.join(rollbackDir, 'candidate.asar');
    const built = lib.buildCandidate({ originalArchivePath: rollbackArchive, manifest, baseDir: BASE_DIR, outputPath: candidate });
    const realWriteSync = fs.writeSync;
    let writeCalls = 0;
    let injected = false;
    fs.writeSync = function injectedWriteSync(...args) {
      writeCalls += 1;
      if (writeCalls === 2 && !injected) {
        injected = true;
        throw new Error('selftest injected header write failure');
      }
      return realWriteSync.apply(fs, args);
    };
    let rollbackError = null;
    try {
      lib.installCandidateInPlace({
        archivePath: rollbackArchive,
        candidatePath: candidate,
        originalMeta: built.original,
        candidateMeta: built.candidateMeta,
        backupPath: rollbackBackup.path,
        manifest,
      });
    } catch (error) {
      rollbackError = error;
    } finally {
      fs.writeSync = realWriteSync;
    }
    assert(rollbackError && rollbackError.code === 'INSTALL_ROLLED_BACK', `写入失败未触发自动回滚: ${rollbackError ? `${rollbackError.code}: ${rollbackError.message}` : 'no error'}`);
    assert(sha256(rollbackArchive) === originalHash, '自动回滚后归档哈希不等于原始哈希');
    assert(sha256(rollbackBackup.path) === originalHash, '自动回滚后备份异常');
    printPass('automatic-rollback', '注入头部写入失败后自动恢复原版哈希');

    succeeded = true;
    console.log('ALL SELFTESTS PASSED');
    console.log(`原版 sha256: ${originalHash}`);
    console.log(`补丁版 sha256: ${manifest.patchedArchive.sha256}`);
    console.log(`临时测试目录: ${root}${opts.keep ? ' (保留)' : ' (清理)'}`);
  } finally {
    if (succeeded && !opts.keep) {
      try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    } else if (!succeeded) {
      console.error(`失败，保留临时测试目录以便排查: ${root}`);
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`SELFTEST FAILED: ${error && error.stack ? error.stack : String(error)}`);
  process.exitCode = 1;
}
