'use strict';

if (process.versions && process.versions.electron) process.noAsar = true;

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PatchError,
  fail,
  acquireLock,
  backupPathFor,
  buildCandidate,
  classifyArchive,
  ensureOriginalBackup,
  installCandidateInPlace,
  verifyInstallation,
} = require('./asar-lite.cjs');
const {
  parseArgs,
  resolveArchivePath,
  loadLocalManifest,
  runtimeDescription,
  exitWithError,
} = require('./cli-common.cjs');

const BASE_DIR = __dirname;

function printHelp() {
  console.log(`DSH wait-timeout reminders Desktop patcher (install)

用法:
  install.cmd [--archive <app.asar>] [--app-dir <Desktop 目录>]
  install.cmd --help

说明:
  - 仅支持 Windows x64 Desktop 0.4.0-rc.1 的官方 app.asar（以 SHA-256 严格识别）。
  - 默认目标: %LOCALAPPDATA%\\Programs\\DeepSeek Harness\\resources\\app.asar
  - 首次安装会创建同目录备份 app.asar${'.dsh-wait-reminders.bak'}。
  - 可以重复运行：已安装且校验通过时会报告 up-to-date 并且不再写入。
  - 补丁通过原地追加数据并更新 ASAR 头部完成，不重命名被运行中 Desktop 锁定的归档。
  - 安装期间请勿关闭终端；写入完成后请完全退出并重启 Desktop 使新插件生效。

退出码: 0 成功或已是最新；1 校验/操作失败；2 参数错误。`);
}

function printSummary(manifest, result) {
  console.log(`归档: ${result.archivePath}`);
  console.log(`大小: ${result.size} bytes`);
  console.log(`SHA-256: ${result.sha256}`);
  console.log(`文件清单: ${result.inventory.leafEntries} 个叶条目, list SHA-256 ${result.inventory.listSha256}`);
  console.log(`目标文件: ${result.targets.length}/${manifest.replacements.length} 个内容、大小、offset 与 integrity 校验通过`);
  console.log(`预设启用: ${result.presets.map(preset => `${preset.id}=${preset.enabled}`).join(', ')}（共 ${result.enabledConfigs}/${manifest.expectedEnabledConfigs}）`);
  if (result.backup) console.log(`原始备份: ${result.backup.path} (${result.backup.size} bytes, ${result.backup.sha256})`);
  if (result.compare) {
    console.log(`基线对比: 仅 ${result.compare.changedTargets.length} 个目标文件头部发生变化；文件清单不变；未改文件抽样 ${result.compare.samples.length}/${result.compare.samples.length} 一致`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.baseline !== undefined || opts.restoreFrom !== undefined || opts.json || opts.noBackupCheck || opts.removeBackup || opts.forceRestore) {
    fail('install 不支持 --baseline / --restore-from / --json / --no-backup-check / --remove-backup / --force-restore', 'USAGE');
  }
  const archivePath = resolveArchivePath(opts);
  const manifest = loadLocalManifest(BASE_DIR);

  console.log(`DSH wait-timeout reminders — Desktop ${manifest.dshVersion} (${manifest.platform})`);
  console.log(`目标归档: ${archivePath}`);
  console.log(`运行环境: ${runtimeDescription()}`);
  console.log(`补丁来源: ${manifest.sourceCommit.slice(0, 12)} (${manifest.feature})`);

  const preflight = classifyArchive(archivePath, manifest);
  console.log(`预检: status=${preflight.status}, size=${preflight.size}, sha256=${preflight.sha256}`);

  if (preflight.status === 'unknown') {
    fail(
      `拒绝修改不认识的归档。当前 size=${preflight.size}, sha256=${preflight.sha256}。`
      + ` 仅支持官方 Windows Desktop ${manifest.dshVersion} 的 app.asar：size=${manifest.originalArchive.size}, sha256=${manifest.originalArchive.sha256}；`
      + ` 或本工具已安装版本：size=${manifest.patchedArchive.size}, sha256=${manifest.patchedArchive.sha256}。`
      + ' 如果 Desktop 已升级、安装的是其他版本/平台，或归档已被其他工具修改，请勿使用本安装器；可先运行 uninstall 从已验证的原始备份恢复，或重新安装官方 Desktop。',
      'UNSUPPORTED_ARCHIVE',
    );
  }

  const lock = acquireLock(archivePath);
  let workDir = null;
  try {
    const current = classifyArchive(archivePath, manifest);
    if (current.status !== preflight.status) {
      fail(`归档在预检后发生了变化（${preflight.status} -> ${current.status}）。未做任何修改，请重新运行。`, 'ARCHIVE_CHANGED');
    }

    if (current.status === 'patched') {
      const verification = verifyInstallation({
        archivePath,
        manifest,
        baseDir: BASE_DIR,
        requireBackup: true,
      });
      console.log('已安装: 归档与受支持的补丁版本完全一致，已校验；本次未写入任何字节。');
      printSummary(manifest, verification);
      console.log('后续: 若刚更新过，请完全退出并重新打开 Desktop。');
      return;
    }

    const backup = ensureOriginalBackup(archivePath, manifest);
    console.log(`备份: ${backup.created ? '已创建并 fsync' : '复用已存在的有效备份'} -> ${backup.path} (sha256=${backup.sha256})`);
    if (backup.sha256 !== preflight.sha256) {
      fail('原始备份 SHA-256 与预检归档不一致，已中止且未修改归档。', 'BACKUP_INVALID');
    }

    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-wait-reminders-'));
    const candidatePath = path.join(workDir, 'candidate.asar');
    const built = buildCandidate({
      originalArchivePath: archivePath,
      manifest,
      baseDir: BASE_DIR,
      outputPath: candidatePath,
    });
    if (!built.inPlaceCompatible) {
      fail('候选归档头部大小与原归档不同，无法安全原地更新。未修改归档。', 'INPLACE_INCOMPATIBLE');
    }
    console.log(`候选归档: 已在临时目录构建、fsync 并通过整体校验 (size=${built.candidateSize}, sha256=${built.candidateHash})`);

    const installed = installCandidateInPlace({
      archivePath,
      candidatePath,
      originalMeta: built.original,
      candidateMeta: built.candidateMeta,
      backupPath: backup.path,
      manifest,
    });
    console.log(`原地写入: 追加 ${installed.appendedBytes} bytes，更新 ${installed.headerRuns} 个头部差异段，并已 fsync`);

    const verification = verifyInstallation({
      archivePath,
      manifest,
      baseDir: BASE_DIR,
      requireBackup: true,
    });
    if (verification.sha256 !== installed.archiveSha256) {
      fail('安装后复核的 SHA-256 与写入结果不一致。请立即运行 uninstall 恢复。', 'VERIFY_FAILED');
    }

    console.log('安装成功并已通过独立复核。');
    printSummary(manifest, verification);
    console.log('');
    console.log('下一步:');
    console.log('  1. 完全退出 DeepSeek Harness Desktop（包括托盘/后台进程），然后重新打开。');
    console.log('  2. 新建或继续使用 cordis / standard / ptc 预设的会话（三个预设均已开启提醒；不会改动 headless 一次性 profile）。');
    console.log('  3. 让助手启动一个约 30 秒的后台任务，用 job_output(wait:true, timeout_ms:10000) 连续等待三次：第 1、3 次应出现提醒，任务完成后再次读取应返回终态且不再提醒。');
    console.log(`  4. 回滚: 运行 uninstall.cmd 即可从原始备份恢复（默认保留备份：${backup.path}）。`);
    console.log('  5. Desktop 升级会覆盖 app.asar；升级后请重新检查版本并安装。');
  } finally {
    try { lock.release(); } catch (error) { console.error(`警告：无法删除锁文件 ${lock.path}：${error.message}`); }
    if (workDir !== null) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    }
  }
}

try {
  main();
} catch (error) {
  exitWithError(error);
}
