# LocalMCP · 本地智控

安全可控的本地无状态 MCP（Model Context Protocol）服务端与跨平台桌面客户端，让 **网页版/手机版 Gemini、ChatGPT、Claude** 以及本机 **Codex、Claude Code、Antigravity、DSH** 通过细粒度权限操控你的 Windows / macOS 电脑——**内置 Cua 后台无障碍引擎（不抢鼠标焦点）与一键公网穿透，免配 Tailscale 与命令行**。

[![CI](https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml) · [![npm](https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli)](https://www.npmjs.com/package/localmcp-cli) · **MIT License** · [下载安装包](#下载) · [快速使用](#快速使用) · [核心能力](#核心能力) · [关于与联系](#关于与联系)

> **English**: Open-source desktop & CLI MCP server for Windows, macOS, and Linux (`npx localmcp-cli`). Connect cloud AI (Gemini Web/App, ChatGPT, Claude) to your local machine in 1 click via built-in Cloudflare/FRP tunnels (or zero-auth localhost mode) — bundling **Cua Driver (`v0.73.1`)** for background accessibility computer-use without hijacking your cursor, granular folder/write/shell switches, and cross-agent dispatch (`Claude Code` / `Codex` / `Antigravity` / `DSH`).
>
> **日本語**: Tailscale や複雑な CLI 設定なしで、Web/アプリ版 Gemini・ChatGPT・Claude から自宅の Windows / macOS を安全に操作できる MIT オープンソースのデスクトップアプリ（CLI版: `npx localmcp-cli`）。ワンクリック HTTPS トンネル発行、フォルダ・権限の GUI スイッチ管理、マウスを奪わないバックグラウンド操作エンジン **Cua Driver** を標準同梱しています。

<br>

<p align="center">
  <img src="docs/screenshots/desktop-win-connected.jpg" width="820" alt="Windows 已连接状态" />
</p>
<p align="center"><sub>Windows · 智能隧道路由已连接（连接密钥默认掩码保护）</sub></p>

<br>

<p align="center">
  <img src="docs/screenshots/desktop-mac-standby.jpg" width="820" alt="macOS 桌面端与菜单栏常驻" />
</p>
<p align="center"><sub>macOS · 原生 Apple Silicon 桌面端与菜单栏常驻</sub></p>

<br>

## 下载

### CLI（命令行）

Node.js 20 及以上可在发布后运行 `npx localmcp-cli`。交互菜单支持中文和英文，使用 `--lang zh` 或 `--lang en` 可指定语言。CLI 端点监听 `127.0.0.1`，本机直连免鉴权。

- 无头启动当前目录的只读服务用 `npx localmcp-cli --read-only --root . --tunnel local --daemon`。
- 容器入口使用 `--foreground`。后台进程的配置、PID 和日志位于 `~/.local-mcp/`。
- 使用 `npx localmcp-cli status`、`url`、`ui`（输出手机遥控网页地址与终端二维码）或 `stop` 管理实例，使用 `--resume` 恢复上次配置。
- `mesh install` 和 `mesh uninstall` 管理本机 Mesh 技能。
- Linux 用户级 systemd 自启建议使用固定安装路径（例如 `npm install -g localmcp-cli`）。保存配置后执行 `localmcp service install`，在用户管理器下次启动时生效。要在用户登录前启动，需要宿主机已为该用户启用 linger。`localmcp service uninstall` 停止并移除该服务。

### 桌面端

安装包由 GitHub Actions 自动构建并附带统一 `SHA256SUMS.txt`，内置 Electron Node 运行时与隧道组件（`cloudflared` / `frpc` / `ssh`），无需额外配置运行环境。

前往 [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest) 下载对应安装包：

| 平台 | 类型 | 产物命名 |
| :--- | :--- | :--- |
| Windows x64 | 安装版（NSIS，中英自适应） | `LocalMCP-<version>-win-x64-setup.exe` |
| Windows x64 | 绿色便携版（ZIP） | `LocalMCP-<version>-win-x64-portable.zip`（内置 `LocalMCP.exe`） |
| macOS Apple Silicon (M1–M4) | 安装镜像（DMG） | `LocalMCP-<version>-mac-arm64.dmg` |

### 数据目录与旧配置无感迁移

- **纯英文无空格数据目录**：
  - Windows 安装版：`%APPDATA%\local-mcp`（便携版保存于同级 `data/`）
  - macOS：`~/Library/Application Support/local-mcp`
- **自动无感迁移**：首次启动若检测到新目录尚无配置、而旧目录（如 `%APPDATA%\MCP 本地控制` 或 macOS 旧目录）存在配置，将自动把 `.env`、FRP 配置、目录白名单与 `GUIDE.md` **只复制不删除**地迁移到新目录，老目录完整保留。
- **macOS 首次启动**：打开 DMG 拖入「应用程序」；如遇未签名提示，在「系统设置 → 隐私与安全性」中点击「仍要打开」。

<br>

## 快速使用

1. 启动 **本地智控（LocalMCP）**，点击中心圆环一键建立连接。默认「智能路由」自动择优建隧道并在断线时切备重连。
2. 点击 **复制连接地址** 粘贴到 ChatGPT、Gemini 等 MCP 客户端；或点击 **手机遥控** 扫码打开内置 **远程工作台（`/ui`）**，在手机上实时查看与操控本机多工具会话。
3. 关闭主窗口默认进入轻量模式：释放前端内存，后台保持 MCP 服务、公网隧道与托盘/菜单栏常驻在线。

<br>

## 核心能力

- **内置在线远程工作台（`/ui` 手机扫码遥控）**：桌面端点击「手机遥控」或命令行执行 `localmcp ui` 即可扫码进入网页工作台，统一聚合本机 **Antigravity、Codex、Claude Code、DSH、OpenCode** 会话进度，支持工具步骤折叠查看、一键停止运行、继续追问、繁忙时自动排队发送与新建任务。
- **内置 Cua 后台桌面无障碍引擎（不抢鼠标与焦点）**：Windows 与 macOS 安装包原生内置 MIT 开源版 `Cua Driver v0.73.1`（默认关闭遥测），提供 `desktop_inspect` 与 `desktop_act` 工具，支持后台读取原生无障碍树、静默点击、输入与快捷键操作，前台正常办公娱乐互不干扰。
- **网页版 / 手机版 AI 独立额度直连本机**：无需折腾 Tailscale Funnel 或公网 IP，点击圆环 1 秒生成加密 HTTPS MCP 地址，直接挂入 Gemini 网页版/手机端、ChatGPT 等云端客户端（不消耗本地 IDE 配额），也支持免鉴权「仅本机」模式。
- **模块化无状态 MCP 2026-07-28 架构（28 个工具）**：服务端拆分为 `src/core/`（配置热载、OAuth 2.1 PKCE / 密钥鉴权与审计、无状态协议封装）、`src/tools/`（文件局部编辑、多文件补丁、分片传输、跨平台 UTF-8 终端、后台无障碍控制、约 300KB 在线无损热更 `self_update` 等 28 个工具）与 `src/agents/`。
- **智能多渠道路由**：支持 Cloudflare 授权固定域名（填前缀自动识别根域名）、自定义 FRP（支持导入 `frpc.toml` / `frpc.ini` 与一键 TCP 测速）、Pinggy、Tunnl.gg、localhost.run 与 Cloudflare Quick，自动择优并断线重连。
- **跨智能体协同中枢（5 个 `agent_*` 工具）**：内置 `agent_list`、`agent_register`、`agent_dispatch`、`agent_result`、`agent_notify`，支持远程调度本机 Antigravity、Codex CLI、Claude Code、Gemini CLI、DSH 与 WorkBuddy，支持五态任务句柄与 push/inbox 双模通知。
- **细粒度热控与代码诊断**：授权目录白名单、文件写入、终端命令、`code_diagnostics`（`tsc` / `ESLint` / `ruff`）、截屏、Cua 后台键鼠自动化、macOS AppleScript 与智能体调度开关实时热生效，高权限调用全量写入本地审计日志。

<br>

## 从源码运行

命令行服务需要 Node.js 20+；桌面端开发与打包（Electron 45）需要 Node.js 22.12+。

```bash
npm ci
npx install-electron
npm run desktop:ui
npm run desktop
```

- 语法与自动化测试：`npm run check && npm test`
- 仅运行无状态命令行服务端：`npm start`（配置项见 [.env.example](.env.example)）
- 本地构建安装包：Windows 执行 `npm run desktop:release`，macOS 执行 `npm run desktop:release-mac`（缺 `electron` / `cloudflared` / `frpc` 时自动按固定版本拉取）

<br>

## CI 与自动发版

全程严格使用公开仓库免费的标准托管 Runner（`ubuntu-latest`、`windows-latest`、`macos-15`）：

- **主干 CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）**：`push` / `PR` 到 `main` 时运行 `npm ci`、`npm run check`、`npm test` 与 `npm run desktop:ui`。
- **双端打包与发版（[.github/workflows/release.yml](.github/workflows/release.yml)）**：
  - `windows-latest` 构建中英自适应 `LocalMCP-<ver>-win-x64-setup.exe` 与便携 ZIP；`macos-15`（Apple Silicon `arm64`）构建 `LocalMCP-<ver>-mac-arm64.dmg`；自动拉取固定版本 `cloudflared`（`2026.11.2`）与 `frpc`（`v0.72.0`）并执行原生可执行校验与隐私文件拦截（禁止打包本地 `GUIDE.md` / `.env`）。
  - 推送 `v*` 标签自动创建/更新 GitHub Release 并附带统一 `SHA256SUMS.txt`；手动执行 **Release -> Run workflow** 默认 `dry_run=true`，仅上传 Actions Artifact 供演练验收。

<br>

## 关于与联系

由 **Tong Li（QuietPhoenix）** 独立设计与维护。工具本体持续开源；如需 MCP / Agent 工具链定制开发、企业私有化接入、桌面与浏览器自动化方案，或有技术交流与团队机会，欢迎联系：

- **QQ 交流群**：`801123215`
- **微信**：`Quiet_Phoenix`（请备注 `LocalMCP`）
- **邮箱**：`tongfeng5861#foxmail.com`（请将 `#` 替换为 `@`）
- **个人博客**：[www.quietphoenix.top](https://www.quietphoenix.top)
- **GitHub**：[@ssesweb](https://github.com/ssesweb)

<p>
  <img src="docs/qq-group-qr.webp" width="168" alt="本地智控 QQ 交流群二维码 (801123215)" />
</p>

<br>

## 安全与许可

带 `secret-key` 的地址等同本机控制权限，仅限本人可信客户端使用。本项目采用 [MIT License](LICENSE) 开源（Copyright © 2026 Tong Li / ssesweb）。
