<div align="center">

<h1>LocalMCP · 本地智控</h1>

<p><strong>一键把本地电脑接进云端 Gemini / ChatGPT 的开源桌面端</strong></p>

<p>免登录穿透 · Cua 无障碍控制桌面 · 手机扫码遥控 · 细粒度权限锁</p>

<p>
  <a href="https://github.com/ssesweb/local-mcp/releases/latest"><img src="docs/badges/version.svg" alt="version" /></a>
  <img src="docs/badges/platform.svg" alt="platform" />
  <a href="https://www.npmjs.com/package/localmcp-cli"><img src="https://img.shields.io/npm/v/localmcp-cli?label=npx%20localmcp-cli" alt="npx localmcp-cli" /></a>
  <a href="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml"><img src="https://github.com/ssesweb/local-mcp/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="docs/badges/license.svg" alt="MIT License" /></a>
</p>

<p>
  简体中文 | <a href="docs/README_EN.md">English</a> | <a href="docs/README_JA.md">日本語</a> | <a href="https://github.com/ssesweb/local-mcp/releases/latest">版本发布</a> | <a href="https://github.com/ssesweb/local-mcp/issues">问题反馈</a>
</p>

</div>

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

### 桌面端（内置完整运行环境与隧道组件，下载即用）

| 平台 | 类型 | 直接下载 |
| :--- | :--- | :--- |
| Windows x64 | 安装版（一键静默安装） | [LocalMCP-0.1.2-win-x64-setup.exe](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-setup.exe) |
| Windows x64 | 绿色便携版（解压即用） | [LocalMCP-0.1.2-win-x64-portable.zip](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-win-x64-portable.zip) |
| macOS Apple Silicon (M1–M4) | 安装镜像（DMG） | [LocalMCP-0.1.2-mac-arm64.dmg](https://github.com/ssesweb/local-mcp/releases/download/v0.1.2/LocalMCP-0.1.2-mac-arm64.dmg) |

> macOS 首次启动如遇未签名提示，在「系统设置 → 隐私与安全性」点击「仍要打开」即可。历史版本与 `SHA256SUMS.txt` 见 [GitHub Releases](https://github.com/ssesweb/local-mcp/releases/latest)。

### 命令行（CLI）

Node.js 20+ 环境可直接运行 `npx localmcp-cli` 启动服务（执行 `npx localmcp-cli ui` 输出手机扫码遥控地址）。

<br>

## 快速使用

1. 启动 **本地智控（LocalMCP）**，点击中心圆环一键建立加密隧道连接（无需注册登录 Tailscale）。
2. 点击 **复制连接地址** 粘贴至网页版/手机版 Gemini、ChatGPT 等 MCP 客户端；或点击 **手机遥控** 扫码进入内置网页工作台（`/ui`），随时查看、追问或停止本机会话。
3. 关闭主窗口自动转入后台托盘/菜单栏轻量常驻，随时通过独立开关热控目录与操作权限。

<br>

## 默认注入上下文与内置工具

### 连接后默认注入给 AI 的指令（`MCP Instructions`）

客户端连上后会自动向大模型声明以下本机上下文，省去每次对话重复交代环境：

- **本机身份与边界**：当前操作系统、LocalMCP 版本号与已勾选的**授权根目录白名单**。
- **默认操作规范**：修改现有文件优先用 `edit_file` / `apply_patch` 局部替换；读大文件用 `read_file` 分页、二进制与大文件传输用 `transfer_file`；支持 `self_update` 不断连热更；按 Windows PowerShell 7 或 macOS/Linux 原生 Shell 规范执行脚本，删除文件优先移入回收站。
- **本地自定义引导（`GUIDE.md`）**：自动读取并注入你在「连接引导」面板填写的个人规则与常用路径。
- **本机技能库自动索引**：自动扫描并上报 `~/.agents/skills`、`~/.codex/skills`、`~/.claude/skills`、`~/.cursor/skills` 等目录中的本地 Skill 列表，AI 按需调用 `read_file` 读取对应 `SKILL.md`。

### 暴露给 AI 的 28 个受控工具

所有工具均受授权目录白名单与面板权限开关实时管控：

- **文件与补丁（7 个）**
  - `list_directory`：列出目录层级与文件结构
  - `read_file`：按行号或字节偏移分页读取文件
  - `write_file`：新建、覆盖或追加写入文件
  - `edit_file`：精确匹配局部替换或按行号区间修改
  - `apply_patch`：原子应用多文件补丁（支持 Codex / Unified Diff 格式）
  - `transfer_file`：大文件分片读写、复制移动删除及 HTTP 上传下载
  - `search_files`：按文件名通配符或正则表达式检索文件内容
- **终端与诊断（6 个）**
  - `computer_status`：查看本机状态、开启的权限开关、引导规则与本地技能库
  - `code_diagnostics`：对项目目录运行 `tsc`、`ESLint`、`ruff` 并返回结构化诊断
  - `run_shell`：执行跨平台 UTF-8 终端命令或脚本
  - `run_powershell`：执行 Windows PowerShell（优先 `pwsh 7`）脚本
  - `run_command`：免 Shell 直接运行指定可执行程序与参数数组
  - `self_update`：检查新版本并执行约 370KB 在线不断连无损热更新
- **Cua 后台无障碍与桌面控制（10 个）**
  - `desktop_inspect`：后台列出运行中应用、窗口及读取原生无障碍控件树（不抢焦点）
  - `desktop_act`：通过内置 Cua 引擎在后台静默点击、输入、快捷键与批量步进（不抢鼠标）
  - `take_screenshot`：截取当前桌面画面
  - `open_target`：在本机打开指定网址、文件、目录或应用程序
  - `run_applescript`：在 macOS 上执行原生 AppleScript 自动化
  - `get_cursor_position` / `move_mouse` / `mouse_click` / `press_keys` / `type_text`：Windows 屏幕坐标键鼠兜底操作
- **跨智能体协同（5 个）**
  - `agent_list`：发现本机 Antigravity、Codex、Claude Code、DSH 等引擎与活跃会话
  - `agent_register`：注册或续期命名智能体实例与别名
  - `agent_dispatch`：向本机指定编程智能体异步派发任务并返回持久化句柄
  - `agent_result`：非阻塞查询子任务五态进度、分页输出或取消运行中任务
  - `agent_notify`：跨会话实时唤醒推送或本地收件箱留言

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

带 `secret-key` 的地址等同本机控制权限，仅限本人可信客户端使用。本项目采用 [MIT License](LICENSE) 开源（Copyright © 2026 Tong Li / ssesweb），内置及依赖开源组件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
