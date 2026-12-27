'use strict';

if (process.versions && process.versions.electron) process.noAsar = true;

const fs = require('node:fs');
const path = require('node:path');
const {
  fail,
  acquireLock,
  backupPathFor,
  classifyArchive,
  restoreArchiveInPlace,
  verifyBackupFile,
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
  console.log(`DSH wait-timeout reminders Desktop patcher (uninstall / restore)

用法:
  uninstall.cmd [--archive <app.asar>] [--app-dir <Desktop 目录>] [--restore-from <备份>] [--remove-backup] [--force-restore]
  uninstall.cmd --help

说明:
  - 默认从同目录 app.asar.dsh-wait-reminders.bak 恢复原始 app.asar。
  - 只接受 SHA-256 与官方 Desktop 0.4.0-rc.1 原始归档完全一致的备份。
  - 只有当目标归档是本工具安装出的受支持版本，或目标是受支持的原始版本时，才自动恢复/报告已干净。
  - 如果目标归档被 Desktop 升级、其他版本或其他工具改成了未知内容，默认拒绝覆盖以免把新版本降级为旧的 0.4.0-rc.1。
  - --force-restore 仅用于你明确知道目标已损坏/来自 0.4.0-rc.1 安装中断，并愿意用已验证的原始备份覆盖当前 app.asar 的情况。
  - 即使 Desktop 正在运行、归档不能重命名，也使用原地覆盖 + 截断 + fsync 恢复；建议重启应用。
  - 默认保留备份；加 --remove-backup 可在成功恢复后删除默认备份。
  - --restore-from 可指定另一份原始备份（例如之前手动保留的备份），该自定义文件不会被删除。
  - 如果目标已经是原始版本，则报告 already-original 且不写入。

退出码: 0 成功或已经干净；1 失败；2 参数错误。`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.baseline !== undefined || opts.json || opts.noBackupCheck) {
    fail('uninstall 不支持 --baseline / --json / --no-backup-check', 'USAGE');
  }
  const archivePath = resolveArchivePath(opts);
  const manifest = loadLocalManifest(BASE_DIR);
  const defaultBackupPath = backupPathFor(archivePath, manifest);
  const restorePath = opts.restoreFrom !== undefined ? path.resolve(opts.restoreFrom) : defaultBackupPath;

  console.log(`DSH wait-timeout reminders — Desktop 卸载/恢复 (${manifest.dshVersion}, ${manifest.platform})`);
  console.log(`目标归档: ${archivePath}`);
  console.log(`恢复来源: ${restorePath}`);
  console.log(`运行环境: ${runtimeDescription()}`);

  if (path.resolve(restorePath) === path.resolve(archivePath)) {
    fail('恢复来源不能与目标归档是同一个文件', 'USAGE');
  }

  if (fs.existsSync(archivePath)) {
    const preflight = classifyArchive(archivePath, manifest);
    console.log(`预检: status=${preflight.status}, size=${preflight.size}, sha256=${preflight.sha256}`);
    if (preflight.status === 'original') {
      console.log('目标归档已经是受支持的原始版本，无需恢复。');
      if (opts.removeBackup && restorePath === defaultBackupPath && fs.existsSync(defaultBackupPath)) {
        verifyBackupFile(defaultBackupPath, manifest);
        fs.unlinkSync(defaultBackupPath);
        console.log(`已删除默认备份: ${defaultBackupPath}`);
      } else if (opts.removeBackup) {
        console.log('提示: 当前恢复来源不是默认备份路径，不会删除任何自定义备份。');
      }
      return;
    }
    if (preflight.status === 'unknown' && !opts.forceRestore) {
      fail(
        `目标归档既不是受支持的已打补丁版本，也不是受支持的原始版本（size=${preflight.size}, sha256=${preflight.sha256}）。`
        + ' 它可能来自 Desktop 升级、其他版本或其他工具；为避免把新版本覆盖成旧的 0.4.0-rc.1，默认拒绝恢复。'
        + ' 如果你确认这是 0.4.0-rc.1 安装中断/损坏留下的归档，并希望用已验证的原始备份覆盖当前 app.asar，请重跑并显式加 --force-restore。',
        'ARCHIVE_VERSION_MISMATCH',
      );
    }
    if (preflight.status === 'unknown') {
      console.log('警告: 目标归档不是受支持的已打补丁版本；已显式指定 --force-restore，将用已验证的原始备份覆盖它。');
    }
  } else {
    console.log('预检: 目标归档当前不存在；若恢复来源有效将从备份创建。');
  }

  const backup = verifyBackupFile(restorePath, manifest);
  console.log(`恢复来源校验通过: size=${backup.size}, sha256=${backup.sha256}（与官方 0.4.0-rc.1 原始归档一致）`);

  const lock = acquireLock(archivePath);
  try {
    let result;
    if (fs.existsSync(archivePath)) {
      const current = classifyArchive(archivePath, manifest);
      if (current.status === 'unknown' && !opts.forceRestore) {
        fail(`归档在操作期间变成了未知内容（size=${current.size}, sha256=${current.sha256}）；未覆盖。请确认版本后重新运行。`, 'ARCHIVE_VERSION_MISMATCH');
      }
      if (current.status === 'original') {
        result = { status: 'already-original', archiveSha256: current.sha256, size: current.size };
      } else {
        result = restoreArchiveInPlace(archivePath, restorePath, manifest.originalArchive);
      }
    } else {
      result = restoreArchiveInPlace(archivePath, restorePath, manifest.originalArchive);
    }
    console.log(`恢复完成: status=${result.status}, size=${result.size}, sha256=${result.archiveSha256}`);
    if (result.archiveSha256 !== manifest.originalArchive.sha256) {
      fail('恢复后的 SHA-256 与原始归档不一致', 'RESTORE_VERIFY_FAILED');
    }
    console.log(`原始备份: ${restorePath} (${backup.sha256})`);

    if (opts.removeBackup) {
      if (restorePath === defaultBackupPath) {
        verifyBackupFile(defaultBackupPath, manifest);
        fs.unlinkSync(defaultBackupPath);
        console.log(`已删除默认备份: ${defaultBackupPath}`);
      } else {
        console.log('提示: 当前使用 --restore-from 自定义恢复来源，不会删除该备份文件。');
      }
    } else {
      console.log('备份已保留，便于再次安装或再次恢复。');
    }
    console.log('请完全退出并重新打开 Desktop。以后若 Desktop 升级写入了新的 app.asar，本工具默认不会覆盖未知归档（哈希保护拒绝），请改用官方安装包恢复。');
  } finally {
    try { lock.release(); } catch (error) { console.error(`警告：无法删除锁文件 ${lock.path}：${error.message}`); }
  }
}

try {
  main();
} catch (error) {
  exitWithError(error);
}
