# 已撤回：Wait-Timeout Reminders（仅保留历史记录）

> [!WARNING]
> **本文档已撤回，请勿安装、部署或按以下步骤操作。** 该功能从未合并上游，也不再维护；默认分支中的 Desktop 安装包与校验文件已经删除。下面的下载链接已失效，内容仅作为撤回前的历史说明保留。源码与讨论见 `feat/wait-timeout-reminders` 和 [Discussion #16738](https://github.com/deepseek-ai/deepseek-harness/discussions/16738)。

**一句话**：给 `job_output(wait: true)` 和 `wait_agent` 增加默认关闭、按 profile/preset 开启的分级“无果等待”提醒——第 1 次无果等待给出温和提醒，第 3 次给出更明确的提醒；它只是追加到工具结果上下文中的 advisory 文本，不终止等待、不改变超时/返回语义，也不会自动改你的配置。

- **这是什么**：DeepSeek Harness fork `fdu-dkw/deepseek-harness` 中的一个可选功能（源码提交 `ef02e42e`，分支 `feat/wait-timeout-reminders`），外加 Windows Desktop 0.4.0-rc.1 的可下载、可验证、可回滚补丁包。
- **这不是什么**：不是 DeepSeek 官方发布，不是默认开启的行为，不修改模型/Provider，不修改 headless 一次性 profile，不承诺兼容其他 Desktop 版本或 macOS/Linux/Web 安装包。
- **适用对象**：
  - **路径 A（最快）**：官方 **Windows x64 DeepSeek Harness Desktop 0.4.0-rc.1**。安装器只接受大小 248,395,180 bytes、SHA-256 为 `b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29` 的原始 `app.asar`。
  - **路径 B（源码开发）**：任意受仓库支持的平台/Web，使用 Node.js 24.22.3+（或 26.13.1+）与仓库固定的 pnpm 11.28.5。
  - 仅在启用提醒的 `cordis`、`standard`、`ptc` 预设中生效；`minimal`、`chat` 与 `headless` 不开启。一次性 headless 宿主在 agent 空闲后退出，启用提醒可能让模型在收走仍在运行的任务前结束轮次，因此不要在那里开启。

## 路径 A：Windows Desktop 一键试用（推荐）

1. **确认版本并关闭应用**：桌面应用必须是官方 Desktop **0.4.0-rc.1（Windows x64）**。先完全退出 Desktop（包括托盘/后台进程）。如果已经升级到其他版本，安装器会拒绝修改。
2. **下载**：从仓库下载 [release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip](release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip) 并解压到任意目录。主分支合并后也可直接访问 <https://github.com/fdu-dkw/deepseek-harness/raw/master/release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip>。zip 约几十 KB，内含安装/验证/卸载脚本、payload、说明与 `SHA256SUMS`；下载校验值见 [release/SHA256SUMS](release/SHA256SUMS)。
3. **安装**：在解压目录打开终端或双击运行：

   ```bat
   install.cmd
   ```

   默认目标为 `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar`。如果 Desktop 在自定义目录：

   ```bat
   install.cmd --app-dir "D:\Apps\DeepSeek Harness"
   ```

   或者直接指定 `app.asar`：

   ```bat
   install.cmd --archive "D:\Apps\DeepSeek Harness\resources\app.asar"
   ```

   - **不需要预先安装全局 Node**：`install.cmd` 会优先用 `DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1` 运行安装脚本；找不到 Desktop 时才回退到 PATH 中的 `node`。自定义的 Desktop 可执行文件可用 `set DSH_DESKTOP_EXE=完整路径\DeepSeek Harness.exe` 指定。
   - 双击结束时默认等待按键；从终端或 CI 自动化运行可先 `set DSH_NO_PAUSE=1`。
   - 安装器会自动建立并 `fsync` 原始备份 `app.asar.dsh-wait-reminders.bak`，然后使用**原地追加数据 + 更新 ASAR 头部差异段**（不重命名运行中被锁定的文件），最后复核整个归档并输出两个 SHA-256。已安装时再次运行会报告已是最新并且不写入。
   - 安装过程中若写入失败会尝试自动回滚；输出 `INSTALL_ROLLED_BACK` 表示已恢复原版。详细安全设计与限制见 [tools/desktop-patch/README.md](tools/desktop-patch/README.md)。
4. **重启并验证**：完全退出并重新打开 Desktop。新建或继续一个使用 **cordis / standard / ptc** 预设的会话；若开着终端可运行只读校验：

   ```bat
   verify.cmd
   ```

   验证通过时会给出 `8/8` 目标、`6/6` 预设启用、仅 8 个目标头部变化、5/5 未改文件抽样一致。
5. **试用等待提醒**：让助手启动一个约 30 秒的后台任务（例如 PowerShell `Start-Sleep -Seconds 30; Write-Output done`），然后让它对同一任务连续调用三次 `job_output(wait:true, timeout_ms:10000)`。第 1 次应在结果后的上下文注入行看到 `This wait ended with the job still running.`；第 3 次应看到带 `(3 waits without a result)` 的升级提醒；任务完成后的终态读取不再提醒并清零计数。详见下方“手动验证”。

> **升级与覆盖**：Desktop 升级会替换/改变 `app.asar`。本工具只识别当前 0.4.0-rc.1 的原始哈希与补丁后哈希；升级后的新归档会被安装、验证和卸载默认拒绝。升级后请使用新版本官方安装包或等待适配新版本的发布，不要强行用旧备份覆盖新版本。

> **出问题/回滚**：运行 `uninstall.cmd` 会核对原始备份哈希后原地恢复原版（默认保留备份）；确认不再需要备份时用 `uninstall.cmd --remove-backup`。若 0.4.0-rc.1 安装过程中被强行中断，目标归档可能成为未知内容，此时在确认它确实属于 0.4.0-rc.1 后用 `uninstall.cmd --force-restore` 从已验证备份恢复；不要对升级后的新版本使用该参数。锁文件残留（`.dsh-wait-reminders.lock`）只应在确认没有安装/卸载进程运行时人工删除。工具不会结束正在运行的 Desktop 进程。

## 路径 B：源码开发试用

前置条件以仓库 [docs/development.md](docs/development.md) 为准：Node.js 24.22.3+（24.x）或 26.13.1+、Git、Corepack 提供的 pnpm 11.28.5；Windows 上若构建完整原生 Computer Use helper 还需要 .NET 10 SDK（不需要该工具时可设 `DSH_SKIP_CUA_HELPER_BUILD=1`）。

```sh
git clone https://github.com/fdu-dkw/deepseek-harness.git
cd deepseek-harness
git checkout feat/wait-timeout-reminders
corepack enable
pnpm install
```

在构建**之前**，编辑以下三个 Web/Desktop 预设文件：

- `packages/bundle/web-app/presets/cordis.patch.yml`
- `packages/bundle/web-app/presets/standard.patch.yml`
- `packages/bundle/web-app/presets/ptc.patch.yml`

对每个文件：给 `tool-jobs` 条目增加 `config.waitReminder.enabled: true`，给已有 `config` 的 `tool-subagent-control` 条目追加同样的 `waitReminder` 配置，保留其他字段不变。例如：

```yaml
          - id: tool-jobs
            name: '@deepseek-ai/dsh-tool-jobs'
            config:
              waitReminder:
                enabled: true
          # ...
          - id: tool-subagent-control
            name: '@deepseek-ai/dsh-tool-subagent-control'
            config:
              interrupt: false
              waitReminder:
                enabled: true
```

不要把这些配置加到 `headless` 或其他一次性 profile 中。若只需要自定义配置，也可以只改你实际使用的长生命周期 preset/配置；默认关闭状态保持不变。

然后构建并启动（命令核对自仓库 `package.json` 与 `docs/development.md`）：

```sh
pnpm run build
```

- **Web**：构建后运行 `pnpm dsh web`（等价于 `pnpm run start:web`，会使用已构建产物并打印带 token 的本地 URL；按界面配置 API key）。开发时希望改源码后自动重建客户端 bundle 可用 `pnpm run dev:web`。
- **Desktop（从源码）**：运行 `pnpm run dev:desktop`（会先构建并启动 Electron；首次可能准备/下载 `primary-runtime`）。已经显式 `pnpm run build` 后也可用 `pnpm run start:desktop` 启动现有产物。
- 如果在构建后才修改预设，请重新运行构建/dev 启动器或重新启动 Desktop，让新的 preset 配置被加载。

> 本交付的完整自动化实测集中在 Windows Desktop 临时副本补丁生命周期；源码路径的启动命令已与仓库脚本和开发指南核对，但未在本次任务中重新执行全量源码构建。功能源码、单元测试与 Agent Note 位于 `feat/wait-timeout-reminders` 提交 `ef02e42e`，背景与设计取舍见 [WAIT-TIMEOUT-REMINDERS.md](WAIT-TIMEOUT-REMINDERS.md)。

## 手动验证（两条路径通用）

### A. `job_output(wait: true)`

在启用了 `waitReminder` 的会话中对助手说：

> 请用后台任务执行 `Start-Sleep -Seconds 30; Write-Output done`（非 Windows 可换 `sleep 30; echo done`），拿到任务 id 后，对同一任务连续调用三次 `job_output(wait: true, timeout_ms: 10000)`；三次都返回后等任务完成，再调用一次 `job_output` 读取结果。请原样展示每次工具结果后的提醒文本。

期望（提醒出现在工具结果之后的上下文注入行，而不是要求模型自己编造）：

1. 第 1 次约 10 秒等待返回任务仍运行（`[status: running]`），上下文出现第一档提醒：`This wait ended with the job still running.`，并包含结束本轮是安全的说明。
2. 第 2 次无果等待**没有**提醒（下一档阈值是 3）。
3. 第 3 次无果等待出现第二档升级提醒：`This wait ended with the job still running (3 waits without a result).`。
4. 任务完成后的终态 `job_output` 不再附提醒，并清除该任务的连续等待计数；等待行为本身没有改变（仍按超时返回，没有被提醒阻断）。

### B. `wait_agent`

对一个至少 20 秒后才返回结果的 subagent 连续调用三次 `wait_agent(timeout_ms: 10000)`。第 1 次超时后应出现 `This wait timed out with no new input.`；第 3 次超时后应出现 `This wait has now timed out 3 times with no new input.`（第二行以 `Repeated waits are not producing a result.` 开头）；收到新输入/结果后计数清零。

提醒计数是进程本地的：插件重载或进程重启后从零开始。只有 `wait: true` 且任务仍活动的 `job_output` 或无新输入的 `wait_agent` 计入连续无果次数。默认 tier 为 `after: 1` 与 `after: 3`，可通过 `waitReminder.tiers` 自定义。

## 回滚

- **Desktop zip 路径**：运行 `uninstall.cmd`（支持 `--archive` / `--app-dir` / `--restore-from`）。脚本核对备份哈希后恢复原始 `app.asar`（SHA-256 回到 `b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29`），重启 Desktop；默认保留备份，`--remove-backup` 可删除。升级后的未知归档默认拒绝覆盖，恢复 0.4.0-rc.1 中断残留时才显式加 `--force-restore`。
- **源码路径**：撤销三个 preset 中的 `waitReminder` 配置（例如 `git restore packages/bundle/web-app/presets/cordis.patch.yml packages/bundle/web-app/presets/standard.patch.yml packages/bundle/web-app/presets/ptc.patch.yml`，或在你的自定义配置中移除），重新构建/重启即可；不涉及系统安装文件。

## 下载、校验与更多资料

- 桌面发布 zip：[release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip](release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip)
- 发布校验和：[release/SHA256SUMS](release/SHA256SUMS)
- 发布说明草稿：[release/RELEASE-NOTES.md](release/RELEASE-NOTES.md)
- 安装器完整说明与安全设计：[tools/desktop-patch/README.md](tools/desktop-patch/README.md)
- 工具目录校验和：[tools/desktop-patch/SHA256SUMS](tools/desktop-patch/SHA256SUMS)
- 功能源码、测试与设计说明：`feat/wait-timeout-reminders`（`ef02e42e`）；背景故事 [WAIT-TIMEOUT-REMINDERS.md](WAIT-TIMEOUT-REMINDERS.md)。

## English (short)

**What**: opt-in wait timeout reminders for `job_output(wait: true)` and `wait_agent` in the `fdu-dkw/deepseek-harness` fork (commit `ef02e42e`). They are advisory context lines after the 1st and 3rd unproductive waits; wait semantics are unchanged, and the feature is disabled by default (the Desktop patch enables it only for `cordis`, `standard`, and `ptc`).

**Fast try (Windows x64 Desktop 0.4.0-rc.1)**: download `release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip`, extract it, quit Desktop completely, run `install.cmd` (or pass `--app-dir` / `--archive` for a custom path), then fully restart Desktop. No global Node.js is needed: the `.cmd` wrapper runs the script through `DeepSeek Harness.exe` with `ELECTRON_RUN_AS_NODE=1`. Run `verify.cmd` to validate and `uninstall.cmd` to roll back. Unrecognized, newer, or modified archives are refused; the installer verifies exact archive SHA-256 values and creates a verified backup first. Only this version/platform is supported; macOS/Linux/Web users should use the source path in `docs/development.md` and enable `waitReminder.enabled: true` in the desired long-lived preset. Do not enable it in one-shot/headless profiles.

**Source try**: checkout `feat/wait-timeout-reminders`, run `corepack enable && pnpm install`, enable `waitReminder` in `packages/bundle/web-app/presets/{cordis,standard,ptc}.patch.yml`, run `pnpm run build`, then `pnpm dsh web` or `pnpm run dev:desktop` (after an explicit build, `pnpm run start:desktop` is also available). Manual test: start a ~30-second background task and call `job_output(wait:true, timeout_ms:10000)` three times; the first and third unproductive waits should show the reminder lines.

> Desktop packaging smoke tests in this branch were performed on temporary copies of the official unpatched `app.asar`, using Node 24.22.3 and the installed Desktop executable's Electron 44.11.5 RunAsNode; no live installation was modified by the test suite.
