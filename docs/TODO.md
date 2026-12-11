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

## 4. Team Mesh：多用户跨 Agent 协作（RFC 已定稿，后续落地）
- [ ] **去中心化与可信身份（衔接 `deviceId` 一人多设备）**
  - 100% Agent-Native、零中心服务器，复用各自 HTTPS 隧道 + 房间密钥 + 持久化 `Ed25519` `peerId` 签名与 HMAC 校验。
  - `/mcp` `initialize` 会话绑定调用方身份，网关强制注入四段签名发件头（`member@peerId(device)/engine:sessionId` + `reply_to`）。
- [ ] **群组协作模式与防死循环**
  - 支持 3 档群模式（`@` 唤醒免打扰默认、`all-wake`、`mute`）与无单点故障的逻辑房主机制。
  - 6 轮 / 12 轮渐进式向 Agent 注入 `<SYSTEM_REMINDER>` 收敛提醒（不搞生硬 2 跳截断，也不弹窗打扰人类）。
- [ ] **动态最小权限与传输存储**
  - 本地 Agent 出站合理性自审 + 按需签发窄范围文件/子目录临时凭证（`grant_peer_scope`，网关侧保留正则敏感信息脱敏兜底）。
  - 支持多子网/跨路由器局域网自声明 IP 直连、HMAC 挑战与单向拉取反转。
  - 基于 Node 22 内置 `node:sqlite`（WAL，零额外依赖）实现纯文本 Gossip 账本；图片与文件仅同步签名指针（`peerId + fileId + sha256`），按需懒拉取或 `HTTP 206 Range` 分段传输。
