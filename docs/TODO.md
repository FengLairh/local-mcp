# LocalMCP 待办路线（TODO）

## 1. 移动端应用封装与本地 UI 缓存（Android / iOS）
- [ ] **Phase 1：完整 PWA 支持**
  - 补齐 `manifest.webmanifest`、自适应图标与 iOS `apple-mobile-web-app-capable`。
  - 增加 Service Worker，按静态资源内容指纹将 HTML / CSS / JS / 字体强缓存至手机本地，实现添加到主屏后全屏秒开、只走 API 与流式通道，并在服务端升级时后台静默更新缓存。
- [ ] **Phase 2：Capacitor 原生薄壳（Android APK / iOS IPA）**
  - 复用现有前端静态产物直接打入安装包（离线秒开），优先落地 `mobile/` 工程并接入 GitHub Actions 自动产出 Android APK，保留同套工程出 iOS 包能力。
  - 原生多设备管理：基于 `deviceId`（`win_` / `mac_` / `lnx_`）在本地安全存储（Keystore / Keychain）保存多台设备地址与密钥，支持一键切换设备。
  - 原生扫码配对：调用手机摄像头扫桌面端二维码一键导入设备与密钥。
  - 原生任务通知：长耗时 Agent 任务完成或需人工确认时触发系统级推送提醒。

## 2. 代码瘦身与模块化重构（后续批次）
- [ ] **前端模块拆分**：将 `src/ui/public/app.js` 按域拆入 `src/ui/public/modules/`（状态、API、布局、时间线、输入区、配额、预览），同步拆分 `src/ui/public/styles.css` 并清理冗余覆盖样式。
- [ ] **桌面主进程解耦**：将 `desktop/runtime-manager.cjs` 拆分为 `updater-service.cjs`、`tunnel-service.cjs`、`mcp-process.cjs` 与薄协调层。
- [ ] **测试与文案拆分**：将 `scripts/backend.test.js` 按领域拆到 `scripts/tests/*.test.js` 提升定位效率；将 `src/ui/copy.js` 按语言拆为 `locales/{zh,en,ja}.js`。

## 3. 多端同步与发版（按指令触发）
- [ ] 同步 MacBook Air 本地安装版（`/Applications/LocalMCP.app`）至最新主分支。
- [ ] 准备 `v0.3.0` 正式发版（更新 `version.json` 三语说明、`npm run version:sync`、全量检查与打 tag）。
