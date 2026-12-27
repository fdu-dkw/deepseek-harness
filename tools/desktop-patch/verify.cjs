'use strict';

if (process.versions && process.versions.electron) process.noAsar = true;

const { fail, verifyInstallation } = require('./asar-lite.cjs');
const {
  parseArgs,
  resolveArchivePath,
  loadLocalManifest,
  runtimeDescription,
  exitWithError,
} = require('./cli-common.cjs');

const BASE_DIR = __dirname;

function printHelp() {
  console.log(`DSH wait-timeout reminders Desktop patcher (verify)

用法:
  verify.cmd [--archive <app.asar>] [--app-dir <Desktop 目录>] [--baseline <原版 app.asar>] [--no-backup-check] [--json]
  verify.cmd --help

说明:
  - 只读校验，不会修改归档或备份。
  - 默认要求存在有效的同目录原始备份（app.asar.dsh-wait-reminders.bak），并自动用它做基线对比。
  - 校验归档整体 SHA-256、ASAR 数据区布局、文件清单、8 个目标的内容/大小/integrity、
    三个预设共 6 处 waitReminder.enabled，以及相对原始备份仅有目标条目变化和未改文件抽样一致。
  - --no-backup-check 允许归档没有备份时只检查归档本身（此时无法做基线对比）。
  - --json 输出机器可读报告。

退出码: 0 校验通过；1 校验失败；2 参数错误。`);
}

function buildReport(manifest, result) {
  return {
    ok: true,
    dshVersion: manifest.dshVersion,
    platform: manifest.platform,
    sourceCommit: manifest.sourceCommit,
    archive: result.archivePath,
    archiveSize: result.size,
    archiveSha256: result.sha256,
    headerSize: result.headerSize,
    dataLength: result.dataLength,
    backup: result.backup ? {
      path: result.backup.path,
      size: result.backup.size,
      sha256: result.backup.sha256,
      verified: true,
    } : null,
    baselineSource: result.baselineSource,
    inventory: result.inventory,
    targets: result.targets,
    presets: result.presets.map(preset => ({
      id: preset.id,
      archivePath: preset.archivePath,
      enabled: preset.enabled,
      rows: preset.rows,
    })),
    enabledConfigs: result.enabledConfigs,
    baselineComparison: result.compare ? {
      baseline: result.compare.baseline,
      changedTargets: result.compare.changedTargets,
      onlyTargetHeadersChanged: true,
      untouchedSamples: result.compare.samples,
    } : null,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.restoreFrom !== undefined || opts.removeBackup || opts.forceRestore) {
    fail('verify 是只读命令，不支持 --restore-from / --remove-backup / --force-restore', 'USAGE');
  }
  if (opts.json && opts.help) fail('不能同时使用 --json 和 --help', 'USAGE');
  const archivePath = resolveArchivePath(opts);
  const manifest = loadLocalManifest(BASE_DIR);
  const result = verifyInstallation({
    archivePath,
    manifest,
    baseDir: BASE_DIR,
    baselinePath: opts.baseline ? opts.baseline : null,
    requireBackup: !opts.noBackupCheck,
  });
  const report = buildReport(manifest, result);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`校验通过 — Desktop ${manifest.dshVersion} (${manifest.platform}) wait-timeout reminders`);
  console.log(`运行环境: ${runtimeDescription()}`);
  console.log(`归档: ${report.archive}`);
  console.log(`大小: ${report.archiveSize} bytes`);
  console.log(`SHA-256: ${report.archiveSha256}`);
  console.log(`ASAR 头部: ${report.headerSize} bytes；数据区: ${report.dataLength} bytes；紧密排列且未越界`);
  if (report.backup) {
    console.log(`原始备份: ${report.backup.path}`);
    console.log(`备份 SHA-256: ${report.backup.sha256} (与受支持的原始归档一致)`);
  } else {
    console.log('原始备份: 未检查（--no-backup-check）');
  }
  console.log(`文件清单: ${report.inventory.leafEntries} 个叶条目（packed=${report.inventory.packedFiles}, unpacked=${report.inventory.unpackedFiles}, links=${report.inventory.links}），list SHA-256 ${report.inventory.listSha256}`);
  console.log(`目标条目: ${report.targets.length} 个；每个均校验 size、数据区 offset 内读取、payload 字节、SHA-256 content hash 与逐块 integrity`);
  for (const target of report.targets) {
    console.log(`  ok ${target.archivePath} (${target.size} bytes, ${target.sha256.slice(0, 16)}…)`);
  }
  console.log(`预设配置: ${report.presets.map(preset => `${preset.id}=${preset.enabled}`).join(', ')}；合计 ${report.enabledConfigs} 处 waitReminder.enabled: true（期望 6）`);
  for (const preset of report.presets) {
    console.log(`  ok ${preset.id}: tool-jobs enabled=${preset.rows[0].enabled}, tool-subagent-control enabled=${preset.rows[1].enabled}`);
  }
  if (report.baselineComparison) {
    console.log(`基线对比 (${report.baselineSource === 'backup' ? '同目录原始备份' : '显式 --baseline'}): 仅 ${report.baselineComparison.changedTargets.length} 个目标头部条目发生变化；其余头部条目/文件清单完全一致`);
    console.log(`未改文件抽样: ${report.baselineComparison.untouchedSamples.length}/${report.baselineComparison.untouchedSamples.length} 个字节一致`);
    for (const sample of report.baselineComparison.untouchedSamples) {
      console.log(`  ok ${sample.path} (${sample.size} bytes, ${sample.sha256.slice(0, 16)}…)`);
    }
  } else {
    console.log('基线对比: 未执行（未提供 --baseline，且没有可用的同目录原始备份）');
  }
}

try {
  main();
} catch (error) {
  exitWithError(error);
}
