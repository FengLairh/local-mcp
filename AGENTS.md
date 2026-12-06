# AGENTS.md

本文件定义 LocalMCP（本地智控）仓库的工程架构、界面实现准则、双轨更新机制与验证流程。所有规则均采用正向指令表述，直接说明目标形态与执行标准。

## 1. 仓库结构与职责边界

- `src/server.js`：无状态 MCP 服务端入口，提供 28 个受控本地工具、权限热重载、审计日志轮转，以及同端口挂载的在线远程工作台路由（`/ui` 与 `/api/ui/*`）。
- `src/ui/`：在线远程工作台模块：
  - `src/ui/copy.js`：桌面端与网页端共用的唯一定稿中文文案源。
  - `src/ui/qr.js`：纯算法零依赖二维码 SVG 与终端半块字符渲染器。
  - `src/ui/sessions.js`：本地多引擎会话发现、解析、追问续跑、消息排队与停止执行调度器（支持 Antigravity、Codex、Claude Code、DSH、OpenCode、Gemini CLI）。
  - `src/ui/api.js` 与 `src/ui/public/`：基于 HttpOnly 会话凭证的远程工作台接口与前端静态资源。
- `desktop/`：跨平台 Electron 桌面客户端：
  - `desktop/main.cjs` 与 `desktop/preload.cjs`：主进程窗口生命周期、系统托盘与前端安全桥接。
  - `desktop/runtime-manager.cjs`：后端进程守护、智能公网隧道调度（Tunnl.gg、localhost.run、Cloudflare、FRP）、设置持久化与在线更新管理。
  - `desktop/hot-updater.cjs`：运行时 ABI 计算、增量热更新包校验、版本目录清理与原地热切换引导。
  - `desktop/renderer-src/`：桌面端界面源码，构建产物输出至 `desktop/renderer-dist/`。
- `bin/cli.js` 与 `scripts/pack-npm.js`：命令行入口（含 `localmcp ui` 扫码命令）与 `localmcp-cli` 发布打包脚本。

## 2. 界面与文案实现准则

- **统一机能工业设计**：桌面端与在线 `/ui` 远程工作台共享同一套终末地（`终末地 · 浅`）与罗德岛 PRTS（`罗德岛 · 暗`）机能工业视觉语言，详情以 `DESIGN.md` 为准。
- **暗色暖金高亮**：暗色模式统一使用暖金色（`#dfb053`，配深色前景字 `#16130d`）呈现主操作按钮、选中态边框、状态指示点与进度高亮。
- **先定文案后写组件**：新增或修改界面文案时，先在 `src/ui/copy.js` 定死精炼直白的中文词条，再由桌面端与 `/ui` 引用。
- **标题自解释与零冗余副文**：页面标题、表单标签、开关项与操作按钮保持单行直白自解释；次级文本仅用于展示动态业务状态值（如当前绑定域名、版本号、目录数量、规则条数）。
- **字号基准**：桌面端与 `/ui` 全部可见文字字号保持 `13px` 及以上。

## 3. 单人单机双轨静默更新机制（增量热更新 + 免向导底座更新）

- **增量热更新路径（日常迭代）**：纯 JavaScript 逻辑与界面调整通过 `LocalMCP-<version>-app-patch.zip`（约 370KB）下发；清理历史补丁目录时始终保留当前生效版本、上一回滚版本，以及 `process.env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE` 指向的当前活跃窗口桥接目录；原地热切换时动态遍历绑定 `RuntimeManager.prototype` 的全部实例方法。
- **底座静默升级路径（原生二进制或运行时变更）**：新增或升级 `resources/bin/` 原生二进制组件（`cua-driver`、`cloudflared`、`frpc`、`ssh`）、变更生产依赖或升级 Electron 主版本时，同步递增 `desktop/hot-updater.cjs` 中 `computeRuntimeAbi` 的代际标识（当前为 `b3`），由客户端一键静默完成升级并在重启后自动恢复原有连接状态（`reconnect-after-update.json`）：
  - **Windows 单用户免弹窗模式**：NSIS 安装包配置 `oneClick: true`、`perMachine: false` 并通过 `desktop/nsis-installer.nsh` 固定安装至当前用户目录 `%LOCALAPPDATA%\Programs\LocalMCP`；应用内点击更新后由隐藏后台脚本等待旧进程退出、以 `/S` 纯静默参数覆盖安装并自动重启，首次迁入用户目录时自动静默清理历史 `Program Files` 残留目录并保留桌面与开始菜单快捷方式。
  - **macOS 原地包替换模式**：构建阶段同时产出首次安装所用的 `.dmg` 与应用内更新所用的 `.app.zip`（`ditto --sequesterRsrc --keepParent`）；应用内点击更新后后台自动拉取 `.zip`，通过 `ditto -x -k` 解压、`xattr -cr` 清除隔离属性、原子替换当前 `.app` 包（含备份回滚）并通过 `open -a` 自动重启。

## 4. 打包不变量与验证流程

- **依赖与体积**：`package.json` 的生产 `dependencies` 保持精简的 5 个核心运行时包（`@modelcontextprotocol/sdk`、`dotenv`、`uuid`、`zod`、`ajv`）；`localmcp-cli` 发布包顶层目录保持为 `["LICENSE", "README.md", "bin", "package.json", "src"]`。
- **修改验证步骤**：
  1. 修改桌面端前端源码后执行 `npm run desktop:ui` 生成最新静态产物。
  2. 执行 `npm run check` 完成全仓语法检查。
  3. 执行 `npm test`（在桌面热更新会话内运行时先清空环境变量 `LOCAL_MCP_BUNDLED_APP_DIR` 与 `LOCAL_MCP_HOT_OVERRIDE_ACTIVE`）通过全部后端与 CLI 自动化测试。
- **提交与发布约定**：日常代码与文档提交使用中文 Conventional Commits 格式推送至 `main` 分支（触发 CI 校验）；正式发版时同步更新 `package.json` 与 `version.json` 版本号并推送 `v*` 标签触发多端构建与发布。
