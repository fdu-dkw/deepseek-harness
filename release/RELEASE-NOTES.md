# Draft release notes — Wait-timeout reminders for Desktop 0.4.0-rc.1

> 状态：**草稿，尚未上传 GitHub Release**。可先用仓库内 zip + `TRY.md` 试用；如果要创建正式 Release，建议标签 `dsh-wait-reminders-0.4.0-rc.1`（或 `v0.4.0-rc.1-wait-reminders.1`，避免与上游标签混淆），标题使用 “Wait-timeout reminders for Desktop 0.4.0-rc.1 (Windows x64)”。

## 下载

- 资产：`dsh-wait-reminders-desktop-0.4.0-rc.1.zip`（74,791 bytes，仅 Windows x64 Desktop 0.4.0-rc.1 补丁工具，不含安装包本体）
- 仓库内位置：`release/dsh-wait-reminders-desktop-0.4.0-rc.1.zip`
- SHA-256：`3633116afc3da70cd75bfd112f64ecd74c298dc84d2b0c816672e02f3b025a07`
- 校验文件：`release/SHA256SUMS`

## 这是什么

`feat/wait-timeout-reminders`（`ef02e42e`）为 `job_output(wait: true)` 与 `wait_agent` 增加默认关闭的分级等待提醒：第 1 次无果等待给温和提醒，第 3 次给更明确的提醒；只是追加到结果上下文的 advisory 文本，不改变等待/超时语义。本资产让外部用户无需从源码构建或全局 Node，即可在 Windows Desktop 0.4.0-rc.1 上安装、验证与回滚，并在 `cordis`、`standard`、`ptc` 三个预设中启用它。

## 安装与回滚

1. 完全退出官方 DeepSeek Harness Desktop 0.4.0-rc.1（Windows x64）。
2. 解压 zip，在解压目录运行 `install.cmd`；自定义安装位置用 `install.cmd --app-dir "D:\Apps\DeepSeek Harness"` 或 `--archive` 指定 `app.asar`。
3. 重新打开 Desktop，新建/继续 `cordis` / `standard` / `ptc` 会话。
4. `verify.cmd` 做只读校验；`uninstall.cmd` 从原始备份恢复。

无需全局 Node：`.cmd` 通过 `DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1` 运行内置模块脚本。原始/补丁后归档必须精确匹配：

- 原始 `app.asar`：248,395,180 bytes，SHA-256 `b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29`
- 安装后 `app.asar`：248,506,672 bytes，SHA-256 `9d977f13bac4bf072801cae73679de89a2d66fd20e45bbab97d6bb8ef2b3e76d`

安装器先验证原版并创建 `app.asar.dsh-wait-reminders.bak`，用原地追加 + 头部差异段更新（不重命名运行中被锁定的归档），写入失败自动从备份回滚；重复安装幂等。验证器检查文件清单、8 个目标、6 处预设配置及 5 个未改文件抽样。升级后的未知归档默认拒绝；仅对 0.4.0-rc.1 中断/损坏残留可用 `uninstall.cmd --force-restore`。

## 已知限制

- 仅支持 **Windows x64 Desktop 0.4.0-rc.1** 的官方 `app.asar`；其他版本、架构与平台会被 SHA-256 校验拒绝，请走源码路径（见 `TRY.md` 路径 B）。
- 不会修改 `minimal` / `chat` / `headless` 配置；不要在一次性 headless profile 中开启提醒。
- Desktop 升级会改动 `app.asar`；升级后请勿强行用旧备份覆盖新版本。
- 提醒文本、tier 阈值可通过源码配置自定义；默认启用仅发生在三个 Desktop 预设法中。
- 自动化测试只在临时副本上进行，未改动真实安装；`wait_agent` 第二档实际文本为 `This wait has now timed out 3 times with no new input.`（下一行 `Repeated waits are not producing a result. ...`）。

## 校验

```powershell
Get-FileHash -Algorithm SHA256 .\dsh-wait-reminders-desktop-0.4.0-rc.1.zip
# 期望: 3633116afc3da70cd75bfd112f64ecd74c298dc84d2b0c816672e02f3b025a07
```

zip 解压后可用其中的 `SHA256SUMS` 核对每个文件；更多说明见 `TRY.md`、`tools/desktop-patch/README.md` 与 `WAIT-TIMEOUT-REMINDERS.md`。
