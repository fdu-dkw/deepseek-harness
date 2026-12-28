# 已撤回：Desktop wait-timeout reminders patcher (Windows x64, 0.4.0-rc.1)

> [!WARNING]
> **已撤回，请勿安装或部署。** 这个工具属于已撤回的等待提醒实验；默认分支中的预构建安装包已经删除，仓库已归档，仅保留源码与记录供追溯。下面为撤回前的原始说明。

这是一个**无需全局 Node、无需 `npm install`、只用 Node 内置模块**的桌面安装/校验/回滚工具包，用于把 fork `fdu-dkw/deepseek-harness` 的 `feat/wait-timeout-reminders` 功能装进官方 **DeepSeek Harness Desktop 0.4.0-rc.1（Windows x64）** 的 `app.asar`。功能本身仍是默认关闭的 `waitReminder`，本工具只在 `cordis`、`standard`、`ptc` 三个预设中为 `tool-jobs` 和 `tool-subagent-control` 打开它。

> 非官方社区补丁；不是 DeepSeek 官方发布物，不提供任何担保。请先阅读支持范围与安全说明，并保留原始备份。

## 支持范围（硬性校验）

| 项目 | 值 |
|---|---|
| 平台 | Windows x64 Desktop 安装包 |
| 版本 | `0.4.0-rc.1`（归档内 `dsh/package.json` 版本也是 `0.4.0-rc.1`） |
| 原始 `app.asar` 大小 | 248,395,180 bytes |
| 原始 `app.asar` SHA-256 | `b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29` |
| 安装后 `app.asar` 大小 | 248,506,672 bytes（头部大小不变，数据区追加 111,492 bytes） |
| 安装后 `app.asar` SHA-256 | `9d977f13bac4bf072801cae73679de89a2d66fd20e45bbab97d6bb8ef2b3e76d` |
| 原始备份默认路径 | `app.asar.dsh-wait-reminders.bak`（与原归档同目录） |

安装器、验证器和卸载器都会核对完整的文件大小与 SHA-256，而不是只看版本号或路径。**其他版本、其他平台、被其他工具改过的归档、或 Desktop 升级后的归档会被拒绝**，不会尝试猜测兼容性。

- macOS / Linux Desktop 与 Web 不使用本工具；它们走仓库源码构建路径（见仓库根目录 `TRY.md`）。
- 本工具不修改 `headless` 一次性 profile；该 profile 不应启用等待提醒（一次性宿主退出后无法接收完成唤醒）。
- 本工具不修改 `minimal` / `chat` 预设；只修改归档中已有的 `cordis`、`standard`、`ptc` 三个预设。
- 只替换 `tool-jobs`、`tool-subagent-control` 的预构建 `lib/index.js`、对应 `src/*.ts`，以及三个预设的 `patch.yml`；不重新打包其他文件。

## 最快使用（从发布 zip）

1. 确认已安装官方 **DeepSeek Harness Desktop 0.4.0-rc.1**，先**完全退出**桌面应用（包括托盘/后台进程）。如果 Desktop 自动升级到了别的版本，本工具会拒绝。
2. 下载仓库 `release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip` 并解压到任意目录（Windows 资源管理器：右键 → 全部解压缩）。可选：用 `release/SHA256SUMS` 或 zip 内的 `SHA256SUMS` 校验下载/解压后的文件。
3. 在解压目录运行安装器：

   ```bat
   install.cmd
   ```

   默认目标路径是 `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar`。如果 Desktop 装在自定义位置：

   ```bat
   install.cmd --app-dir "D:\Apps\DeepSeek Harness"
   ```

   或直接指定归档：

   ```bat
   install.cmd --archive "D:\Apps\DeepSeek Harness\resources\app.asar"
   ```

   - `.cmd` 会优先调用 `DeepSeek Harness.exe`，并临时设置 `ELECTRON_RUN_AS_NODE=1` 来运行 `.cjs`，所以**没有全局 Node 也能安装**；找不到 Desktop 时才回退到 PATH 中的 `node`。
   - 桌面安装路径非默认时，可先 `set DSH_DESKTOP_EXE=完整路径\DeepSeek Harness.exe` 再运行 `.cmd`；这不改变归档默认路径，归档仍用 `--archive` / `--app-dir` 指定。
   - 双击运行时结束会等待按键；从终端/CI 运行可先 `set DSH_NO_PAUSE=1`。
   - 安装期间建议关闭应用（不是所有文件锁都会阻止原地写入，但关闭能避免应用读到半更新状态）；安装器不会自动结束 Desktop 进程。
4. 看到 `安装成功并已通过独立复核` 后，**完全退出并重新打开 Desktop**。若安装时应用开着，必须重启才加载新插件。
5. 可选：运行只读校验：

   ```bat
   verify.cmd
   ```

   也可 `verify.cmd --archive "D:\...\resources\app.asar"`。成功时会输出 8/8 个目标校验、6/6 处预设启用、仅 8 个目标头部变化、5/5 未改文件抽样一致，以及两个 SHA-256。
6. 手动试用等待提醒：新建或继续一个使用 **cordis / standard / ptc** 预设的会话，让助手启动一个约 30 秒的后台任务（Windows 可用 `Start-Sleep -Seconds 30`），然后连续调用三次 `job_output(wait:true, timeout_ms:10000)`：
   - 第 1 次无果等待后，工具结果上下文会出现 `This wait ended with the job still running.`（第一档）；
   - 第 2 次无果等待没有提醒（下一档在 3 次）；
   - 第 3 次无果等待出现 `This wait ended with the job still running (3 waits without a result).`（第二档）；
   - 任务结束后的终态读取会清除该任务计数且不附提醒。
   - `wait_agent` 同理：对一个约 30 秒才返回的 subagent 连续调用 `wait_agent(timeout_ms:10000)`，第 1 次超时看到 `This wait timed out with no new input.`，第 3 次超时看到 `This wait has now timed out 3 times with no new input.`（下一行以 `Repeated waits are not producing a result.` 开头）。提醒是追加到上下文注入行的 advisory 文本，不改变等待语义。

## 回滚 / 卸载

```bat
uninstall.cmd
```

- 默认从同目录 `app.asar.dsh-wait-reminders.bak` 恢复，校验备份必须是原始官方 0.4.0-rc.1，然后**原地覆盖 + 截断 + fsync**恢复，因此即使 Desktop 正在运行、文件不能重命名，也有机会完成（仍建议完全退出后重启）。恢复完成会核对最终 SHA-256 等于原始哈希 `b641e389…`。
- 默认**保留备份**，方便再次安装；要删除默认备份：

  ```bat
  uninstall.cmd --remove-backup
  ```

- 如果你有之前手动保留的原始备份（哈希必须一致），可：

  ```bat
  uninstall.cmd --restore-from "D:\backups\app.asar.original"
  ```

  自定义恢复来源不会被删除。
- **升级保护**：如果目标归档既不是原始版也不是本工具的已打补丁版（例如 Desktop 升级后的新 `app.asar`），`uninstall.cmd` 默认拒绝覆盖，避免把新版本降级。如果目标确实是 0.4.0-rc.1 安装中断/损坏留下的未知内容，且你确认要覆盖，才使用：

  ```bat
  uninstall.cmd --force-restore
  ```

- 如果归档已经是原始版，卸载器报告 `already-original` 且不写入。Desktop 升级后旧的备份文件不会自动删除；确认不再需要后可手动删除，或升级后按新版本重新评估。

## 安全设计与文件布局

安装过程：

1. 读取归档大小与完整 SHA-256，只接受受支持的原始归档或已安装的受支持补丁版；不认识就立即失败且不写任何字节。
2. 取得同目录独占锁 `app.asar.dsh-wait-reminders.lock`；若已有锁（例如另一个进程或异常终止残留）则报 `LOCKED`，不自动删除。确认没有安装/卸载进程后，才可手动删除该锁文件后重试。
3. 首次安装创建并 `fsync` 原始备份 `app.asar.dsh-wait-reminders.bak`（若已存在则必须哈希一致，否则拒绝覆盖）。
4. 在系统临时目录构造候选归档：复制原数据区、把 8 个替换文件按顺序追加到数据区末尾、重写 ASAR JSON 头（保持原头部大小不变，仅更新目标的 `size` / `offset` / `integrity`，其中 `integrity` 为 SHA-256 + 4 MiB 分块哈希）。候选归档完整 `fsync` 后核对目标哈希。
5. 原地更新：向原 `app.asar` 追加新数据、`fsync` 并回读核对；然后只改写头部中发生差异的字节段（本归档为 106 段），再 `fsync`。不调用会在运行中 Desktop 上失败的重命名替换。
6. 写入后核对整个 `app.asar` 的 SHA-256 与受支持补丁版一致，并再次执行完整验证（文件清单、目标提取、预设等）。
7. 若写入过程中失败或写入后校验失败，自动从已校验的原始备份原地回滚，并报告 `INSTALL_ROLLED_BACK`；若回滚也失败，会明确报告并保留原始备份供 `uninstall.cmd --force-restore` 恢复。无论成功/失败都会尝试清理临时目录和锁。

重复运行 `install.cmd`：已安装且哈希一致、备份有效时报告 `已安装 / up-to-date`，不写入任何字节，退出码 0。部分损坏/未知归档不会被“覆盖修复”，而是拒绝安装。

只读验证 `verify.cmd` 检查：

- 完整归档 SHA-256 与大小；
- ASAR 头结构、数据区 [0, dataLength] 越界与紧密排列；
- 文件清单：23,577 个叶条目（21,821 packed、1,756 unpacked、0 link）、4,329 个目录，排序路径列表 SHA-256 `17340c9bef667ea224dd82fdc4b5daa9c0f0ef1ad7bc5bd2c395ae2889001c5a`；
- 8 个目标从数据区实际提取的字节、大小、SHA-256 与逐块 `integrity`；
- 三个预设中恰好 6 处 `waitReminder.enabled: true`（每个预设的 `tool-jobs` 和 `tool-subagent-control` 各一处）；
- 默认使用同目录原始备份做基线：除 8 个目标头字段（`size`/`offset`/`integrity`）外，其他头节点、文件清单未变；并对 5 个确定抽样的未改 packed 文件做原版/补丁版字节对比；
- 默认要求存在有效原始备份；如只检查归档本身可加 `--no-backup-check`（此时无基线对比）。可用 `--json` 获取机器可读结果。

卸载原地恢复若中途失败，备份不受影响，因为写入前已验证备份且恢复来源是只读打开的；再次运行卸载即可继续恢复。备份文件约 237 MiB，请预留磁盘空间。

### 为什么不需要 `@electron/asar`

实现位于 [asar-lite.cjs](asar-lite.cjs)，只用 `node:fs`、`node:path`、`node:crypto`。它按 Electron ASAR 的 Pickle 格式读取/写入头部；用独立安装的 `@electron/asar@3.4.1` 做过交叉验证，能从安装后的归档中正确列出条目并提取 8 个目标且字节一致。安装器不需要任何第三方 npm 包。

### Electron RunAsNode 兼容

DeepSeek Harness Desktop 可执行文件支持 `ELECTRON_RUN_AS_NODE=1` 运行脚本，但 Electron 仍可能把 `*.asar` 路径映射成虚拟目录。脚本在触碰归档前设置 `process.noAsar = true`，使 `fs.stat`/读写作用于真实文件。实测 `DeepSeek Harness.exe`（Electron 44.11.5 RunAsNode / Node 24.22.3）能完成安装、校验、卸载全流程，运行时显示 `Electron 44.11.5 RunAsNode / Node 24.22.3`。

## 仓库工具目录与发布包内容

| 路径 | 作用 |
|---|---|
| `install.cmd` / `install.cjs` | 安装/更新补丁，创建并校验备份、原地写入、安装后验证 |
| `verify.cmd` / `verify.cjs` | 只读验证（默认要求并对比原始备份） |
| `uninstall.cmd` / `uninstall.cjs` | 从已验证的原始备份原地恢复，支持 `--restore-from`、`--remove-backup`、`--force-restore` |
| `asar-lite.cjs` | 纯 Node 内置模块 ASAR 读取、构建、完整性、原地写入与回滚库 |
| `cli-common.cjs` | CLI 参数、默认路径、错误处理 |
| `manifest.json` | 受支持原版/补丁版大小与哈希、文件清单、8 个替换目标与 payload 哈希、预设列表、来源说明 |
| `payload/tool-jobs/...` | 两个插件的 `lib/index.js` 与 `src/index.ts`（来自 `ef02e42e`） |
| `payload/tool-subagent-control/...` | 两个插件的 `lib/index.js`、`src/index.ts`、`src/wait-agent.ts`（来自 `ef02e42e`） |
| `payload/presets/*.patch.yml` | 基于官方 0.4.0-rc.1 归档为 cordis/standard/ptc 开启两处 `waitReminder` 后的完整 YAML |
| `selftest.cjs` | 在临时目录对 `--original` 副本跑完整生命周期；不会修改官方安装 |
| `build-release.cjs` | 维护者用内置模块重建发布 zip、工具目录 `SHA256SUMS` 和 `release/SHA256SUMS`（仅仓库提供，不随运行 zip 分发） |
| `SHA256SUMS` | 本目录运行/构建文件的 SHA-256；zip 内另有一份只覆盖 zip 所含文件的 `SHA256SUMS` |

预构建 `lib/index.js` 的来源：fork 提交 `ef02e42e691a9f658b0cc6d2077d81ef3f6956d3`（`feat/wait-timeout-reminders`）的 Windows 构建产物，大小/哈希分别为 24,038 bytes / `a1b211d6c7a36202b9e6ae458a37633635936029bc4739e6f27e716ac4cca7f4`（tool-jobs）与 16,405 bytes / `14056f1aa9318ef105c8260e037915dabefe6cc4f443ac7ae97b4af5ffe0fdc3`（tool-subagent-control）；随包 `src/*.ts` 与该提交逐字节一致。预设 payload 从官方归档原文做确定性插入（只增加 `waitReminder`/`enabled` 配置），未改写其他配置。

## 校验和与可复现验证

发布下载后，可在 PowerShell 检查 zip：

```powershell
Get-FileHash -Algorithm SHA256 .\release\dsh-wait-reminders-desktop-0.4.0-rc.1.zip
Get-Content .\release\SHA256SUMS
```

zip 解压后的目录中，`SHA256SUMS` 格式为 `sha256<两个空格><相对路径>`，覆盖 zip 内除自身外的全部文件。仓库工具目录的 `SHA256SUMS` 覆盖工具目录内全部运行/构建文件（含 `build-release.cjs`）。

有官方未打补丁的原始 `app.asar`（或它的副本）时，可在仓库中运行自测（只在临时目录操作副本，`--original` 只读）：

```bash
node tools/desktop-patch/selftest.cjs --original /path/to/official/app.asar
```

自测覆盖：干净安装、JSON 验证（8 目标/6 预设/5 抽样）、重复安装幂等、卸载恢复原哈希、`--force-restore` 恢复模拟中断归档、拒绝未知归档、拒绝错误备份、拒绝已有锁、注入头部写入失败自动回滚。自测不会读取或改动真实 Desktop 安装；请务必给 `--original` 传官方原始文件而不是当前已打补丁的 live `app.asar`。

维护者重建发布物：

```bash
node tools/desktop-patch/build-release.cjs
```

它会按固定 ZIP 时间戳生成可复现的 `release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip`，并更新工具目录 `SHA256SUMS` 与 `release/SHA256SUMS`。

## 边界与已知限制

- 仅针对 Windows x64 Desktop `0.4.0-rc.1` 的这个 `app.asar`；未对其他安装器架构、安装渠道或未来版本做兼容承诺，均会因哈希不匹配被拒绝。
- Desktop 升级会替换/改变 `app.asar`；升级后不要强行用旧备份覆盖新版本（默认升级保护会拒绝）。请重新安装官方 Desktop 或等待适配新版本的发布。
- Desktop 安装新版本后，旧 `app.asar.dsh-wait-reminders.bak` 可能仍在 `resources` 目录；它不会被安装器误用。确认不需要后可手动删除。
- 运行中热更新能力来自已验证的原地追加+头部更新方式；但**加载新插件必须完整重启 Desktop**。安装期间应用若正好在读取归档，可能出现瞬时读取错误；建议先退出应用。
- 本工具不修改或控制模型行为；提醒是否出现仍由启用的 `waitReminder` 配置和对应工具调用决定。`cordis/standard/ptc` 三个预设之外的 profile 不会被开启。
- 所有实测均在 Windows 临时副本上完成，未对真实安装进行脚本测试；Electron 44.11.5 RunAsNode 和 Node 24.22.3 已实测。更旧 Node 版本未作为支持范围声明；请通过 `.cmd` 或 Node 24.22.3+ 运行。
