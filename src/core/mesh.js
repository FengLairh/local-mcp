import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRuntimeLocale } from "../ui/copy.js";
import { TOOL_CATALOG, getMeshTargetMap, resolveCatalogParentDir, resolveCatalogSkillDir } from "./tool-catalog.js";

export const MESH_SKILL_NAME = "localmcp-mesh";
export const MESH_MANAGED_MARKER = "<!-- localmcp-managed: localmcp-mesh -->";

const name = MESH_SKILL_NAME;

function renderMeshCommandPrefix(skillDir = "") {
  if (!skillDir) return "node mesh.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "mesh.mjs");
  return `node "${scriptPath}"`;
}

function renderZCodeWatchCommandPrefix(skillDir = "") {
  if (!skillDir) return "node zcode-inbox-watch.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "zcode-inbox-watch.mjs");
  return `node "${scriptPath}"`;
}

function renderMeshWatchCommandPrefix(skillDir = "") {
  if (!skillDir) return "node mesh-inbox-watch.mjs";
  const scriptPath = path.join(path.resolve(skillDir), "mesh-inbox-watch.mjs");
  return `node "${scriptPath}"`;
}

function renderMeshSkillDocs(
  cmd,
  watchCmd = "node zcode-inbox-watch.mjs",
  meshWatchCmd = "node mesh-inbox-watch.mjs"
) {
  return {
    zh: `---
name: localmcp-mesh
description: 通过本机 LocalMCP 动态探测在线本地 AI 智能体与活跃会话能力，按实时能力向已有会话连发消息、派发跨会话异步任务、读取执行回执或操作收件箱。当用户要求「查看本地运行中的智能体」「给其他会话发消息」「多智能体协同」「派发子任务」「查询任务回执」时触发。
---
${MESH_MANAGED_MARKER}

# LocalMCP 本地多智能体协作（localmcp-mesh）

## 核心原则：先动态自省，再选择通道
1. 不要猜测本机安装了哪些智能体或支持哪种推送能力；每次协同前**先运行 \`list\` 动态探测**。
2. 从 \`list\` 返回的 \`engines\` 与 \`discoveredSessions\` 读取实时通道与能力字段（按「原生实时 > 就绪 CLI > 桌面 CUA」优先路由）：
   - \`activationMode\`（细粒度状态枚举）：
     - \`native_live\`：原生实时服务或活会话 \`*_inbox\` 已在线（如 \`agentapi\`、\`dsh_http\`、\`opencode_http\`、\`zcode_inbox\`、\`claude_inbox\`），优先无焦点直发。
     - \`cli_ready\`：CLI 已安装且凭据/模型就绪（\`cliReady: true\`），默认优先调用 CLI 后台执行/续跑，不因桌面窗口开启而抢焦点。
     - \`desktop_ui_ready\`：无可用 CLI 但桌面/目标窗口已打开（\`windowDetected: true\`），走 CUA 前台注入。
     - \`needs_desktop_open\`：仅桌面版已安装（\`desktopInstalled: true\`）且窗口未打开，必须提示用户手动打开对应桌面版。
     - \`needs_cli_login\`：CLI 已安装但尚未登录/配置（\`available: false\`），按 \`nextStep\` 完成登录后调用。
     - \`not_installed\`：CLI 与桌面版均未安装。
   - \`cliInstalled\` / \`cliReady\` / \`desktopInstalled\` / \`desktopRunning\`：区分 CLI 与桌面程序安装/运行事实。
   - \`foregroundPush: true\` / \`queueSupported: true\`：支持前台直推或原生连续排队（\`send\`）。
   - \`supportsPush: false\` 且 \`available: false\`：不要盲目派发；按 \`issue\` / \`nextStep\` 引导前置操作或改走已注册 \`inbox\` / LocalMCP \`/ui\`。

## 连接与安全
- 无需 \`cd\`，直接用下方绝对路径命令运行；\`mesh.mjs\` 会自动从本机 \`session.env\` 发现 LocalMCP 回环端点（也可通过 \`LOCALMCP_URL\` 显式覆盖）。
- 严禁在日志、终端或回复中打印任何 \`secret-key\`。

## 命令速查（无需 cd）
1. **动态探测引擎、会话与实时能力**：
   \`${cmd} list [--engine <name>] [--limit <n>]\`
2. **向已有会话直接连发/追问消息**（支持 \`<engine>:<sessionId>\`、UUID 或已注册 agent）：
   \`${cmd} send <SESSION_OR_TARGET> "<消息>" [--title "<标题>"] [--cwd "<目录>"] [--from <agent>] [--no-as-user]\`
3. **派发新任务或追踪式子任务**：
   \`${cmd} dispatch <TARGET> "<任务指令>" [--engine <e>] [--cwd "<目录>"] [--title "<标题>"] [--wait <sec>] [--from <agent>]\`
4. **查询 / 取消异步任务**：
   - 查状态与输出：\`${cmd} result <TASK_ID> [--cursor <n>]\`
   - 取消执行：\`${cmd} cancel <TASK_ID> ["<原因>"]\`
5. **注册身份与收件箱兜底**：
   - 注册：\`${cmd} register <AGENT_ID> [--engine <e>] [--target-id <id>] [--mode push|inbox] [--workspace "<目录>"] [--role <r>]\`
   - 发送通知：\`${cmd} notify <TO_AGENT> "<消息>" [--from <agent>] [--title "<标题>"] [--task-id <id>]\`
   - 查看收件箱：\`${cmd} inbox <AGENT_ID> [--all]\`

## ZCode / Claude Code 活会话前台唤醒（\`zcode_inbox\` / \`claude_inbox\`）
- ZCode 桌面端与 Claude Code CLI 均不暴露外部控制端口；如需让外部智能体实时唤醒并连续排队到某条运行中的会话，**目标会话需先用后台 Shell（\`run_in_background\`）挂起监听**：
  - ZCode：\`${watchCmd} --session <ZCODE_SESSION_ID>\`
  - Claude Code：\`${meshWatchCmd} --engine claude --session <CLAUDE_SESSION_ID>\`
- 收到一批消息后监听进程会打印 JSON 并退出，触发宿主后台任务完成通知自动开启新一轮；处理完后请重新挂起监听。未挂监听时将自动回退到 CUA / CLI 续跑。
- 注意：通过独立 \`zcode_cli\` 新建的会话**不会实时出现在已打开的 ZCode 桌面端侧边栏**，且独立命令行需先完成 \`zcode login bigmodel\` 登录。
`,
    en: `---
name: localmcp-mesh
description: Dynamically introspect online local AI agents, active sessions, and live push/queue capabilities via LocalMCP, then send follow-ups to existing sessions, dispatch async tasks, read receipts, or use agent inboxes. Trigger when the user asks to inspect local agents, message another session, delegate subtasks, or check task receipts.
---
${MESH_MANAGED_MARKER}

# LocalMCP Multi-Agent Collaboration (localmcp-mesh)

## Core Rule: Introspect First, Route by Live Capability
1. Never assume a fixed list of local coding tools or IPC capabilities; **always run \`list\` first** to introspect live engines and active sessions.
2. Inspect \`engines\` and \`discoveredSessions\` capability fields before choosing a command (routing order: \`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`):
   - \`activationMode\`:
     - \`native_live\`: native live RPC or armed \`*_inbox\` online (\`agentapi\`, \`dsh_http\`, \`opencode_http\`, \`zcode_inbox\`, \`claude_inbox\`).
     - \`cli_ready\`: CLI installed with valid credentials/config (\`cliReady: true\`); preferred over CUA so background CLI calls do not steal focus even when a desktop window is open.
     - \`desktop_ui_ready\`: no ready CLI, but desktop/target window is open (\`windowDetected: true\`) for CUA foreground delivery.
     - \`needs_desktop_open\`: desktop app installed (\`desktopInstalled: true\`) with no CLI; user must manually open the desktop app first.
     - \`needs_cli_login\`: CLI installed without login/model config (\`available: false\`); follow \`nextStep\` to sign in.
     - \`not_installed\`: neither CLI nor desktop app is installed.
   - \`cliInstalled\` / \`cliReady\` / \`desktopInstalled\` / \`desktopRunning\`: exact installation and runtime facts per channel.
   - \`foregroundPush: true\` / \`queueSupported: true\`: live foreground delivery or native thread queueing supported via \`send\`.
   - \`supportsPush: false\` and \`available: false\`: follow \`issue\` / \`nextStep\` remediation or route through registered \`inbox\` / LocalMCP \`/ui\`.

## Endpoint Discovery & Security
- Run directly from any directory without \`cd\`; \`mesh.mjs\` auto-discovers the local loopback endpoint from \`session.env\` (or \`LOCALMCP_URL\` override).
- Never print or expose any \`secret-key\` in terminal output, logs, or chat replies.

## Commands (no \`cd\` required)
1. **Introspect engines, sessions, and capabilities**:
   \`${cmd} list [--engine <name>] [--limit <n>]\`
2. **Send a follow-up to an existing session** (\`<engine>:<sessionId>\`, UUID, or registered agent):
   \`${cmd} send <SESSION_OR_TARGET> "<message>" [--title "<title>"] [--cwd "<dir>"] [--from <agent>] [--no-as-user]\`
3. **Dispatch a new or tracked async task**:
   \`${cmd} dispatch <TARGET> "<prompt>" [--engine <e>] [--cwd "<dir>"] [--title "<title>"] [--wait <sec>] [--from <agent>]\`
4. **Check or cancel an async task**:
   - Read receipt: \`${cmd} result <TASK_ID> [--cursor <n>]\`
   - Cancel task: \`${cmd} cancel <TASK_ID> ["<reason>"]\`
5. **Register identity & inbox fallback**:
   - Register: \`${cmd} register <AGENT_ID> [--engine <e>] [--target-id <id>] [--mode push|inbox] [--workspace "<dir>"] [--role <r>]\`
   - Notify: \`${cmd} notify <TO_AGENT> "<message>" [--from <agent>] [--title "<title>"] [--task-id <id>]\`
   - Read inbox: \`${cmd} inbox <AGENT_ID> [--all]\`

## ZCode / Claude Code Live Session Wakeup (\`zcode_inbox\` / \`claude_inbox\`)
- Neither ZCode Desktop nor Claude Code CLI exposes an external local control port. To allow external agents to wake and queue messages into an active session, **the target session must first arm the watcher with background Shell (\`run_in_background\`)**:
  - ZCode: \`${watchCmd} --session <ZCODE_SESSION_ID>\`
  - Claude Code: \`${meshWatchCmd} --engine claude --session <CLAUDE_SESSION_ID>\`
- When messages arrive, the watcher prints them as JSON lines and exits to trigger the host's native background-task completion wakeup. Re-arm the watcher after handling each batch; unarmed sessions fall back to CUA / CLI resume.
- Note: Sessions created via standalone \`zcode_cli\` **do not appear live in an already-open ZCode Desktop sidebar**, and the standalone CLI requires \`zcode login bigmodel\` first.
`,
    ja: `---
name: localmcp-mesh
description: LocalMCP を通じて稼働中のローカル AI エージェント・セッション・リアルタイム送信能力を動的に検出し、既存セッションへの連続送信、非同期タスク委譲、結果確認、受信箱操作を行います。「ローカルのエージェント一覧」「別セッションへ送信」「マルチエージェント連携」「タスク結果確認」などの依頼時に使用します。
---
${MESH_MANAGED_MARKER}

# LocalMCP ローカルマルチエージェント連携（localmcp-mesh）

## 基本方針：先に動的検出し、能力に応じて送信経路を選択
1. 固定のツール一覧を前提にせず、**まず \`list\` を実行して稼働中のエンジン・セッションと能力を動的確認**してください。
2. \`engines\` と \`discoveredSessions\` のチャネル・能力フィールドを確認して経路を選択します（優先順：\`native_live\` > \`cli_ready\` > \`desktop_ui_ready\`）：
   - \`activationMode\`：
     - \`native_live\`：ネイティブライブ RPC または監視中 \`*_inbox\` が稼働中（\`agentapi\` / \`dsh_http\` / \`opencode_http\` / \`zcode_inbox\` / \`claude_inbox\`）。
     - \`cli_ready\`：CLI 導入済みかつ認証・設定完了（\`cliReady: true\`）。ウィンドウが開いていてもフォーカスを奪わない CLI 呼び出しを優先します。
     - \`desktop_ui_ready\`：CLI 不可でウィンドウが開いており（\`windowDetected: true\`）、CUA フォアグラウンド送信に対応。
     - \`needs_desktop_open\`：デスクトップ版のみ導入済み（\`desktopInstalled: true\`）で未起動。先に手動でデスクトップ版を開く必要があります。
     - \`needs_cli_login\`：CLI 導入済み・未ログイン/未設定（\`available: false\`）。\`nextStep\` に従ってログインしてください。
     - \`not_installed\`：CLI・デスクトップ版ともに未導入。
   - \`cliInstalled\` / \`cliReady\` / \`desktopInstalled\` / \`desktopRunning\`：チャネル別の導入・稼働状態。
   - \`foregroundPush: true\` / \`queueSupported: true\`：フォアグラウンド送信または連続キュー投入（\`send\`）に対応。
   - \`supportsPush: false\` かつ \`available: false\`：\`issue\` / \`nextStep\` に従って準備するか、登録済み \`inbox\` / LocalMCP \`/ui\` を使用します。

## 接続先とセキュリティ
- \`cd\` 不要で下の絶対パスコマンドをそのまま実行できます。\`mesh.mjs\` はローカルの \`session.env\`（または \`LOCALMCP_URL\`）から自動検出します。
- \`secret-key\` をログやチャット応答に絶対に出力しないでください。

## コマンド一覧（\`cd\` 不要）
1. **エンジン・セッション・能力を動的検出**：
   \`${cmd} list [--engine <name>] [--limit <n>]\`
2. **既存セッションへ直接送信・連続追問**（\`<engine>:<sessionId>\` / UUID / 登録済み agent）：
   \`${cmd} send <SESSION_OR_TARGET> "<メッセージ>" [--title "<タイトル>"] [--cwd "<ディレクトリ>"] [--from <agent>] [--no-as-user]\`
3. **非同期タスクを委譲**：
   \`${cmd} dispatch <TARGET> "<タスク内容>" [--engine <e>] [--cwd "<ディレクトリ>"] [--title "<タイトル>"] [--wait <sec>] [--from <agent>]\`
4. **タスクの確認・キャンセル**：
   - 状態確認：\`${cmd} result <TASK_ID> [--cursor <n>]\`
   - キャンセル：\`${cmd} cancel <TASK_ID> ["<理由>"]\`
5. **エージェント登録と受信箱**：
   - 登録：\`${cmd} register <AGENT_ID> [--engine <e>] [--target-id <id>] [--mode push|inbox] [--workspace "<ディレクトリ>"] [--role <r>]\`
   - 通知送信：\`${cmd} notify <TO_AGENT> "<メッセージ>" [--from <agent>] [--title "<タイトル>"] [--task-id <id>]\`
   - 受信箱確認：\`${cmd} inbox <AGENT_ID> [--all]\`

## ZCode / Claude Code ライブセッション起動（\`zcode_inbox\` / \`claude_inbox\`）
- ZCode デスクトップおよび Claude Code CLI は外部制御ポートを公開していません。稼働中のセッションを外部からリアルタイム起動・キュー投入するには、**対象セッション内でバックグラウンド Shell（\`run_in_background\`）を使って監視プロセスを待機させてください**：
  - ZCode：\`${watchCmd} --session <ZCODE_SESSION_ID>\`
  - Claude Code：\`${meshWatchCmd} --engine claude --session <CLAUDE_SESSION_ID>\`
- メッセージ到着時に監視プロセスが JSON を出力して終了し、ホストのバックグラウンド完了通知で自動的に次ターンが起動されます。処理後は再度監視を待機させてください。未待機時は CUA / CLI 再開へフォールバックします。
- 注意：独立 \`zcode_cli\` で作成したセッションは**既に開いている ZCode デスクトップのサイドバーにはリアルタイム表示されません**。また独立 CLI の利用には事前の \`zcode login bigmodel\` が必要です。
`,
  };
}

const MESH_SCRIPT = `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function parseEnvMap(filePath) {
  const map = new Map();
  if (!filePath || !fs.existsSync(filePath)) return map;
  try {
    for (const raw of fs.readFileSync(filePath, "utf8").split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      map.set(key, val);
    }
  } catch {}
  return map;
}

function redactSecrets(text, secretKey = "") {
  let out = String(text ?? "");
  if (secretKey) {
    out = out.split(secretKey).join("[REDACTED]");
    out = out.split(encodeURIComponent(secretKey)).join("[REDACTED]");
  }
  out = out.replace(/([?&]secret-key=)[^&\\s"']+/gi, "$1[REDACTED]");
  out = out.replace(/(x-secret-key\\s*[:=]\\s*)\\S+/gi, "$1[REDACTED]");
  return out;
}

function isPidAliveLocal(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch {
    return false;
  }
}

function probeTcpReachable(urlStr, timeoutMs = 450) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve(false);
      return;
    }
    const host = parsed.hostname;
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (!isLoopback) {
      resolve(true);
      return;
    }
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false);
      return;
    }
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    const sock = net.createConnection({ host: host === "localhost" ? "127.0.0.1" : host, port });
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

function readCliPidTarget(home) {
  try {
    const pidFile = path.join(home, ".local-mcp", "cli.pid.json");
    if (fs.existsSync(pidFile)) {
      const info = JSON.parse(fs.readFileSync(pidFile, "utf8"));
      if (info && typeof info.url === "string" && info.url && (!info.pid || isPidAliveLocal(info.pid))) {
        return { url: info.url, secretKey: String(info.key || "") };
      }
    }
  } catch {}
  return null;
}

function collectLocalMcpCandidates() {
  if (process.env.LOCALMCP_URL) {
    const raw = process.env.LOCALMCP_URL.trim();
    const parsed = new URL(raw);
    const key = parsed.searchParams.get("secret-key") || process.env.LOCALMCP_SECRET_KEY || "";
    parsed.searchParams.delete("secret-key");
    return [{ url: parsed.toString(), secretKey: key, explicit: true }];
  }
  const home = os.homedir();
  const targets = [];
  const seen = new Set();
  const pushTarget = (t) => {
    if (!t || !t.url || seen.has(t.url)) return;
    seen.add(t.url);
    targets.push(t);
  };

  const envFiles = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    envFiles.push(
      path.join(appData, "local-mcp", ".mcp-artifacts", "quick-session.env"),
      path.join(appData, "local-mcp", "session.env"),
      path.join(appData, "LocalMCP", ".mcp-artifacts", "quick-session.env"),
      path.join(localAppData, "local-mcp", ".mcp-artifacts", "quick-session.env")
    );
  } else if (process.platform === "darwin") {
    const macDir = path.join(home, "Library", "Application Support", "local-mcp");
    envFiles.push(
      path.join(macDir, ".mcp-artifacts", "quick-session.env"),
      path.join(macDir, "session.env")
    );
  } else {
    const linuxDir = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "local-mcp");
    envFiles.push(
      path.join(linuxDir, ".mcp-artifacts", "quick-session.env"),
      path.join(linuxDir, "session.env")
    );
  }
  envFiles.push(path.join(home, ".local-mcp", ".env"), path.resolve(".env"));

  for (const envFile of envFiles) {
    const envMap = parseEnvMap(envFile);
    const port = Number(envMap.get("PORT"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const mcpPath = envMap.get("MCP_PATH") || "/mcp";
    const mode = (envMap.get("CONNECTION_MODE") || "tunnel").toLowerCase();
    const key = mode === "local" ? "" : envMap.get("SECRET_KEY") || "";
    const base = \`http://127.0.0.1:\${port}\${mcpPath.startsWith("/") ? mcpPath : "/" + mcpPath}\`;
    pushTarget({ url: base, secretKey: key });
  }

  pushTarget(readCliPidTarget(home));
  return targets;
}

function findHeadlessCliEntry(home) {
  const envBin = String(process.env.LOCALMCP_CLI_BIN || "").trim();
  if (envBin) {
    if (fs.existsSync(envBin)) {
      return /\\.(?:c|m)?js$/i.test(envBin)
        ? { cmd: process.execPath, prefixArgs: [envBin] }
        : { cmd: envBin, prefixArgs: [] };
    }
    return null;
  }

  const jsCandidates = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const hotActive = path.join(appData, "local-mcp", ".mcp-artifacts", "hot-update", "active.json");
    try {
      if (fs.existsSync(hotActive)) {
        const meta = JSON.parse(fs.readFileSync(hotActive, "utf8"));
        if (meta?.dir) jsCandidates.push(path.join(meta.dir, "bin", "cli.js"));
      }
    } catch {}
    jsCandidates.push(
      path.join(localAppData, "Programs", "LocalMCP", "resources", "app", "bin", "cli.js"),
      path.join(localAppData, "Programs", "LocalMCP", "resources", "app.asar", "bin", "cli.js")
    );
  } else if (process.platform === "darwin") {
    jsCandidates.push("/Applications/LocalMCP.app/Contents/Resources/app/bin/cli.js");
  }
  for (const candidate of jsCandidates) {
    if (candidate && fs.existsSync(candidate)) {
      return { cmd: process.execPath, prefixArgs: [candidate] };
    }
  }

  const binNames = process.platform === "win32"
    ? ["localmcp.cmd", "localmcp-cli.cmd", "localmcp.exe", "localmcp"]
    : ["localmcp", "localmcp-cli"];
  const pathDirs = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of binNames) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) {
        return { cmd: full, prefixArgs: [] };
      }
    }
  }
  return null;
}

async function tryStartHeadlessDaemon(home, cwdArg) {
  if (process.env.LOCALMCP_NO_AUTOSTART === "1") return null;
  const cli = findHeadlessCliEntry(home);
  if (!cli) return null;
  const rootDir = path.resolve(cwdArg || home || process.cwd());
  const args = [...cli.prefixArgs, "start", "--full-control", "--tunnel", "local", "--daemon", "--root", rootDir];
  const res = spawnSync(cli.cmd, args, {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
    shell: process.platform === "win32" && /\\.(?:cmd|bat)$/i.test(cli.cmd),
    env: { ...process.env },
  });
  if (res.status !== 0) {
    const existing = readCliPidTarget(home);
    if (existing && await probeTcpReachable(existing.url)) return existing;
    return null;
  }
  const pidTarget = readCliPidTarget(home);
  if (pidTarget && await probeTcpReachable(pidTarget.url)) return pidTarget;
  const urlMatch = String(res.stdout || "").match(/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp/);
  if (urlMatch && await probeTcpReachable(urlMatch[0])) {
    return { url: urlMatch[0], secretKey: "" };
  }
  return null;
}

async function discoverLocalMcpTarget(cwdArg = "") {
  const candidates = collectLocalMcpCandidates();
  for (const candidate of candidates) {
    if (candidate.explicit) return candidate;
    if (await probeTcpReachable(candidate.url)) return candidate;
  }
  if (!process.env.LOCALMCP_URL) {
    const started = await tryStartHeadlessDaemon(os.homedir(), cwdArg);
    if (started) return started;
  }
  return null;
}

function tryDirectZCodeInboxFallback(toolName, toolArgs) {
  if (toolName !== "agent_notify" || toolArgs?.action !== "send") return null;
  const rawTo = String(toolArgs.to_agent || "").trim();
  const explicitEngine = String(toolArgs.engine || "").trim().toLowerCase();
  const isZCode = /^zcode:/i.test(rawTo) || explicitEngine === "zcode";
  const isClaude = /^claude:/i.test(rawTo) || explicitEngine === "claude";
  if (!isZCode && !isClaude) return null;
  const engine = isClaude ? "claude" : "zcode";
  const baseDir = path.dirname(fileURLToPath(import.meta.url));
  const meshSendScript = path.join(baseDir, "mesh-inbox-send.mjs");
  const legacySendScript = path.join(baseDir, "zcode-inbox-send.mjs");
  const sendScript =
    engine === "claude"
      ? fs.existsSync(meshSendScript)
        ? meshSendScript
        : ""
      : fs.existsSync(legacySendScript)
      ? legacySendScript
      : fs.existsSync(meshSendScript)
      ? meshSendScript
      : "";
  if (!sendScript) return null;
  const args = [
    sendScript,
    ...(sendScript === meshSendScript ? ["--engine", engine] : []),
    "--to",
    rawTo,
    "--from",
    String(toolArgs.from_agent || "mesh-direct"),
    "--title",
    String(toolArgs.title || "Agent Notification"),
    "--body",
    String(toolArgs.message || ""),
    "--wait",
    "10",
  ];
  const res = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 15_000, windowsHide: true });
  if (res.status === 0) {
    let receipt = {};
    try { receipt = JSON.parse(String(res.stdout || "").trim()); } catch {}
    return {
      ok: true,
      action: "send",
      toAgent: rawTo,
      delivery: "push",
      transport: engine + "_inbox",
      foregroundVisible: true,
      directFallback: true,
      ...receipt,
    };
  }
  return {
    ok: false,
    directFallbackError: String(res.stderr || res.stdout || "").trim() || (path.basename(sendScript) + " exited with " + res.status),
  };
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const boolFlags = new Set(["no-as-user", "headless", "all", "no-mark-read"]);
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 2) {
        const k = token.slice(2, eq);
        flags[k] = token.slice(eq + 1);
      } else {
        const k = token.slice(2);
        if (boolFlags.has(k)) {
          flags[k] = true;
        } else if (i + 1 < argv.length) {
          flags[k] = argv[++i];
        } else {
          flags[k] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function parseIntOpt(value, name) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(\`Invalid integer for --\${name}: \${value}\`);
  return n;
}

function buildToolRequest(argv) {
  const action = argv[0];
  const { positionals, flags } = parseArgs(argv.slice(1));
  const [p1, p2, p3] = positionals;

  switch (action) {
    case "list": {
      const args = { include_sessions: true };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      if (flags.from) args.from_agent = String(flags.from);
      return ["agent_list", args];
    }
    case "send": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs send <SESSION_OR_TARGET> <MSG> [--title <t>] [--cwd <dir>] [--from <agent>] [--no-as-user] [--engine <e>]");
      }
      const args = {
        action: "send",
        to_agent: p1,
        message: p2,
        as_user: !flags["no-as-user"],
      };
      if (flags.title) args.title = String(flags.title);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags.from) args.from_agent = String(flags.from);
      if (flags.engine) args.engine = String(flags.engine);
      return ["agent_notify", args];
    }
    case "dispatch": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs dispatch <TARGET> <PROMPT> [--engine <e>] [--cwd <dir>] [--title <t>] [--wait <sec>] [--from <agent>]");
      }
      const args = { target: p1, prompt: p2 };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags.title) args.title = String(flags.title);
      if (flags.wait !== undefined) args.wait_seconds = parseIntOpt(flags.wait, "wait");
      if (flags.from) args.from_agent = String(flags.from);
      if (flags["no-as-user"]) args.as_user = false;
      if (flags.headless) args.headless = true;
      return ["agent_dispatch", args];
    }
    case "result": {
      if (!p1) throw new Error("Usage: node mesh.mjs result <TASK_ID> [--cursor <n>]");
      const args = { task_id: p1, action: "get" };
      if (flags.cursor !== undefined) args.output_cursor = parseIntOpt(flags.cursor, "cursor");
      if (flags["max-chars"] !== undefined) args.max_chars = parseIntOpt(flags["max-chars"], "max-chars");
      if (flags.from) args.from_agent = String(flags.from);
      return ["agent_result", args];
    }
    case "cancel": {
      if (!p1) throw new Error("Usage: node mesh.mjs cancel <TASK_ID> [REASON]");
      const args = { task_id: p1, action: "cancel" };
      if (p2) args.message = p2;
      if (flags.from) args.from_agent = String(flags.from);
      return ["agent_result", args];
    }
    case "register": {
      if (!p1) {
        throw new Error("Usage: node mesh.mjs register <AGENT_ID> [--engine <e>] [--target-id <id>] [--mode push|inbox] [--workspace <dir>] [--role <r>]");
      }
      const args = { agent_id: p1 };
      if (flags.engine) args.engine = String(flags.engine);
      if (flags["target-id"]) args.target_id = String(flags["target-id"]);
      if (flags.mode) args.delivery_mode = String(flags.mode);
      if (flags.workspace) args.workspace = String(flags.workspace);
      if (flags.role) args.role = String(flags.role);
      if (flags.from) args.from_agent = String(flags.from);
      return ["agent_register", args];
    }
    case "notify": {
      if (!p1 || !p2) {
        throw new Error("Usage: node mesh.mjs notify <TO_AGENT> <MSG> [--from <agent>] [--title <t>] [--task-id <id>]");
      }
      const args = { action: "send", to_agent: p1, message: p2 };
      const fromAgent = flags.from || p3;
      if (fromAgent) args.from_agent = String(fromAgent);
      if (flags.title) args.title = String(flags.title);
      if (flags["task-id"]) args.task_id = String(flags["task-id"]);
      if (flags.engine) args.engine = String(flags.engine);
      if (flags.cwd) args.cwd = String(flags.cwd);
      if (flags["no-as-user"]) args.as_user = false;
      return ["agent_notify", args];
    }
    case "inbox": {
      if (!p1) throw new Error("Usage: node mesh.mjs inbox <AGENT_ID> [--all]");
      const args = { action: "inbox", from_agent: p1 };
      if (flags.all) args.include_read = true;
      if (flags["no-mark-read"]) args.mark_read = false;
      if (flags.limit !== undefined) args.limit = parseIntOpt(flags.limit, "limit");
      return ["agent_notify", args];
    }
    default:
      throw new Error("Use: list | send | dispatch | result | cancel | register | notify | inbox");
  }
}

let activeSecret = "";
try {
  const [toolName, toolArgs] = buildToolRequest(process.argv.slice(2));
  const target = await discoverLocalMcpTarget(toolArgs?.cwd || "");
  if (!target) {
    const direct = tryDirectZCodeInboxFallback(toolName, toolArgs);
    if (direct?.ok) {
      console.log(JSON.stringify(direct, null, 2));
      process.exit(0);
    }
    const extra = direct?.directFallbackError ? " Direct inbox fallback failed: " + direct.directFallbackError : "";
    const notRunningPayload = {
      ok: false,
      issue: "not_running",
      error: "No running LocalMCP Desktop or headless CLI daemon found and auto-start was unavailable." + extra,
      nextStep:
        "LocalMCP 服务未运行且自动拉起失败。请先启动 LocalMCP 桌面端，或在终端运行无头服务：npx @local-mcp/cli start --full-control --tunnel local --daemon（或运行本机 localmcp start --full-control --tunnel local --daemon）。",
    };
    console.error(redactSecrets(JSON.stringify(notRunningPayload, null, 2), activeSecret));
    process.exit(1);
  }
  activeSecret = target.secretKey;
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (target.secretKey) {
    headers["x-secret-key"] = target.secretKey;
  }
  let response;
  try {
    response = await fetch(target.url, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name: toolName,
          arguments: toolArgs,
        },
      }),
    });
  } catch (fetchErr) {
    const fetchMsg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
    const errPayload = {
      ok: false,
      issue: "not_running",
      error: "Failed to reach LocalMCP endpoint (" + target.url + "): " + fetchMsg,
      nextStep:
        "LocalMCP 本地服务当前不可达。请检查 LocalMCP 桌面端是否正在运行，或在终端执行：npx @local-mcp/cli start --full-control --tunnel local --daemon。",
    };
    console.error(redactSecrets(JSON.stringify(errPayload, null, 2), activeSecret));
    process.exit(1);
  }
  if (!response.ok) throw new Error("LocalMCP HTTP " + response.status);
  const data = await response.json();
  if (data.error || data.result?.isError) process.exitCode = 1;
  const output = JSON.stringify(data.error || data.result?.structuredContent || data.result, null, 2);
  console.log(redactSecrets(output, activeSecret));
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(redactSecrets(msg, activeSecret));
  process.exitCode = 1;
}
`;

const ZCODE_INBOX_WATCH_SCRIPT = fs.readFileSync(
  new URL("../agents/zcode-inbox-watch.mjs", import.meta.url),
  "utf8"
);
const ZCODE_INBOX_SEND_SCRIPT = fs.readFileSync(
  new URL("../agents/zcode-inbox-send.mjs", import.meta.url),
  "utf8"
);
const MESH_INBOX_WATCH_SCRIPT = fs.readFileSync(
  new URL("../agents/mesh-inbox-watch.mjs", import.meta.url),
  "utf8"
);
const MESH_INBOX_SEND_SCRIPT = fs.readFileSync(
  new URL("../agents/mesh-inbox-send.mjs", import.meta.url),
  "utf8"
);

export function buildMeshSkillFiles(localePref = "auto", { skillDir = "" } = {}) {
  const code = resolveRuntimeLocale(localePref);
  const docs = renderMeshSkillDocs(
    renderMeshCommandPrefix(skillDir),
    renderZCodeWatchCommandPrefix(skillDir),
    renderMeshWatchCommandPrefix(skillDir)
  );
  return {
    "SKILL.md": docs[code] || docs.zh,
    "mesh.mjs": MESH_SCRIPT,
    "zcode-inbox-watch.mjs": ZCODE_INBOX_WATCH_SCRIPT,
    "zcode-inbox-send.mjs": ZCODE_INBOX_SEND_SCRIPT,
    "mesh-inbox-watch.mjs": MESH_INBOX_WATCH_SCRIPT,
    "mesh-inbox-send.mjs": MESH_INBOX_SEND_SCRIPT,
  };
}

const REQUIRED_MANAGED_FILENAMES = ["SKILL.md", "mesh.mjs"];
const MANAGED_FILENAMES = [
  "SKILL.md",
  "mesh.mjs",
  "zcode-inbox-watch.mjs",
  "zcode-inbox-send.mjs",
  "mesh-inbox-watch.mjs",
  "mesh-inbox-send.mjs",
];
const LEGACY_EN_HEADER = "description: Discover local agents, dispatch a requested task and read its receipt through LocalMCP.";

const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const primary = (dir, home) => path.resolve(dir || path.join(home, ".agents", "skills"), name);

function owned(dir) {
  const st = stat(dir);
  if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  const skillFile = path.join(dir, "SKILL.md");
  const scriptFile = path.join(dir, "mesh.mjs");
  if (!stat(skillFile)?.isFile() || !stat(scriptFile)?.isFile()) return false;
  try {
    const entries = fs.readdirSync(dir);
    if (
      !REQUIRED_MANAGED_FILENAMES.every((f) => entries.includes(f)) ||
      !entries.every((f) => MANAGED_FILENAMES.includes(f))
    ) {
      return false;
    }
    const md = fs.readFileSync(skillFile, "utf8");
    return md.includes(MESH_MANAGED_MARKER) || md.includes(LEGACY_EN_HEADER);
  } catch {
    return false;
  }
}

function same(a, b) {
  try {
    return path.relative(fs.realpathSync(a), fs.realpathSync(b)) === "";
  } catch {
    return false;
  }
}

export function meshInstalled(dir, home = os.homedir()) {
  const dest = primary(dir, home);
  if (owned(dest)) return true;
  try {
    if (fs.existsSync(dest)) {
      const realDest = fs.realpathSync(dest);
      return owned(realDest);
    }
  } catch {}
  return false;
}

export function installMesh(dir, selection = [], home = os.homedir(), locale = "auto") {
  const dest = primary(dir, home);
  const targetMap = getMeshTargetMap(home);
  if (selection.some((id) => !targetMap.has(id))) throw Error("Unknown mesh target");
  const created = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!stat(dest)) {
      fs.mkdirSync(dest);
      created.push([dest, true]);
      const realCreated = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realCreated });
      for (const [key, value] of Object.entries(renderedFiles)) {
        const file = path.join(dest, key);
        fs.writeFileSync(file, value, { flag: "wx" });
        created.push([file, false]);
      }
    } else if (!meshInstalled(dir, home)) {
      throw Error("目录中已有同名技能: " + dest);
    } else {
      const realExisting = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realExisting });
      for (const [key, value] of Object.entries(renderedFiles)) {
        fs.writeFileSync(path.join(realExisting, key), value, "utf8");
      }
    }
    const realDest = fs.realpathSync(dest);
    for (const id of new Set(selection)) {
      const parent = targetMap.get(id);
      fs.mkdirSync(parent, { recursive: true });
      if (same(parent, path.dirname(realDest))) continue;
      const link = path.join(parent, name);
      if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, realDest)) continue;
      fs.symlinkSync(realDest, link, process.platform === "win32" ? "junction" : "dir");
      created.push([link, false]);
    }
  } catch (error) {
    for (const [file, directory] of created.reverse()) {
      try {
        if (directory) fs.rmdirSync(file);
        else fs.unlinkSync(file);
      } catch {}
    }
    throw error;
  }
}

export function uninstallMesh(dir, home = os.homedir()) {
  const dest = primary(dir, home);
  const realDest = fs.existsSync(dest) ? fs.realpathSync(dest) : dest;
  if (!owned(realDest)) {
    throw Error("技能目录内容已变化: " + dest);
  }
  const targetMap = getMeshTargetMap(home);
  for (const parent of targetMap.values()) {
    const link = path.join(parent, name);
    if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, realDest)) {
      fs.unlinkSync(link);
    }
  }
  for (const key of MANAGED_FILENAMES) {
    const fp = path.join(realDest, key);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  }
  fs.rmdirSync(realDest);
}

export function autoSyncMesh(dir = "", home = os.homedir(), detectedEngines = new Set(), locale = "auto") {
  const dest = primary(dir, home);
  const linkedIds = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      const st = stat(dest);
      if (st?.isSymbolicLink()) fs.unlinkSync(dest);
      fs.mkdirSync(dest, { recursive: true });
      const realCreated = fs.realpathSync(dest);
      const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realCreated });
      for (const [key, value] of Object.entries(renderedFiles)) {
        fs.writeFileSync(path.join(dest, key), value, "utf8");
      }
    } else {
      const realExisting = fs.realpathSync(dest);
      if (owned(realExisting)) {
        const renderedFiles = buildMeshSkillFiles(locale, { skillDir: realExisting });
        for (const [key, value] of Object.entries(renderedFiles)) {
          const fp = path.join(realExisting, key);
          if (!fs.existsSync(fp) || fs.readFileSync(fp, "utf8") !== value) {
            fs.writeFileSync(fp, value, "utf8");
          }
        }
      } else {
        return { ok: false, skipped: true, linkedIds };
      }
    }

    const realDest = fs.realpathSync(dest);
    const realDestParent = path.dirname(realDest);

    for (const entry of TOOL_CATALOG) {
      if (!entry.meshTarget) continue;
      const parentDir = resolveCatalogParentDir(entry, home);
      const skillDir = resolveCatalogSkillDir(entry, home);
      const isInstalled =
        fs.existsSync(parentDir) ||
        fs.existsSync(skillDir) ||
        Boolean(entry.engine && detectedEngines?.has?.(entry.engine));
      if (!isInstalled) continue;

      try {
        fs.mkdirSync(skillDir, { recursive: true });
        if (same(skillDir, realDestParent)) {
          linkedIds.push(entry.id);
          continue;
        }
        const link = path.join(skillDir, name);
        const linkStat = stat(link);
        if (linkStat?.isSymbolicLink()) {
          if (fs.existsSync(link) && same(link, realDest)) {
            linkedIds.push(entry.id);
            continue;
          }
          if (!fs.existsSync(link)) {
            fs.unlinkSync(link);
          } else {
            continue;
          }
        } else if (linkStat) {
          if (owned(link)) {
            linkedIds.push(entry.id);
          }
          continue;
        }
        fs.symlinkSync(realDest, link, process.platform === "win32" ? "junction" : "dir");
        linkedIds.push(entry.id);
      } catch {}
    }

    return { ok: true, primarySkillPath: realDest, linkedIds };
  } catch {
    return { ok: false, linkedIds };
  }
}

export function cleanupOwnedMeshEverywhere(dir = "", home = os.homedir()) {
  const candidateSkillDirs = new Set([
    path.resolve(dir || path.join(home, ".agents", "skills")),
    ...TOOL_CATALOG.map((entry) => resolveCatalogSkillDir(entry, home)),
  ]);

  const realPrimaryCandidate = (() => {
    const p = primary(dir, home);
    try {
      return fs.existsSync(p) ? fs.realpathSync(p) : p;
    } catch {
      return p;
    }
  })();

  let removed = 0;
  for (const skillDir of candidateSkillDirs) {
    const target = path.join(skillDir, name);
    const st = stat(target);
    if (!st) continue;
    try {
      if (st.isSymbolicLink()) {
        const broken = !fs.existsSync(target);
        if (broken || same(target, realPrimaryCandidate) || owned(fs.realpathSync(target))) {
          fs.unlinkSync(target);
          removed += 1;
        }
      }
    } catch {}
  }

  for (const skillDir of candidateSkillDirs) {
    const target = path.join(skillDir, name);
    const st = stat(target);
    if (!st || st.isSymbolicLink()) continue;
    try {
      if (owned(target)) {
        for (const key of MANAGED_FILENAMES) {
          const fp = path.join(target, key);
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        fs.rmdirSync(target);
        removed += 1;
      }
    } catch {}
  }

  return { removed };
}

const COMMON_SKILL_REL_DIRS = [
  [".agents", "skills"],
  [".codex", "skills"],
  [".claude", "skills"],
  [".cursor", "skills"],
  [".dsh", "skills"],
  [".gemini", "skills"],
  [".gemini", "config", "skills"],
  [".gemini", "antigravity", "skills"],
  [".windsurf", "skills"],
  [".codeium", "windsurf", "skills"],
  [".zcode", "skills"],
  [".workbuddy", "skills"],
  [".config", "opencode", "skills"],
];

const MANAGED_MARKER_PREFIX = "<!-- localmcp-managed:";
const KNOWN_MANAGED_SKILL_NAMES = new Set(["localmcp-mesh", "localmcp-calendar"]);
const LOCALMCP_TARGET_RE = /(?:^|[\\/])(?:localmcp-[^\\/]+|local-mcp|localmcp)(?:[\\/]|$)/i;

function normalizeDedupKey(filePath) {
  const resolved = path.resolve(filePath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isManagedSkillDir(dirPath) {
  const st = stat(dirPath);
  if (!st?.isDirectory() || st.isSymbolicLink()) return false;
  if (owned(dirPath)) return true;
  const skillFile = path.join(dirPath, "SKILL.md");
  if (!stat(skillFile)?.isFile()) return false;
  try {
    const md = fs.readFileSync(skillFile, "utf8");
    return md.includes(MANAGED_MARKER_PREFIX);
  } catch {
    return false;
  }
}

function isManagedSkillLink(linkPath, entryName) {
  const st = stat(linkPath);
  if (!st?.isSymbolicLink()) return false;
  let rawTarget = "";
  try {
    rawTarget = fs.readlinkSync(linkPath);
  } catch {}
  if (fs.existsSync(linkPath)) {
    try {
      const realTarget = fs.realpathSync(linkPath);
      if (isManagedSkillDir(realTarget)) return true;
      if (LOCALMCP_TARGET_RE.test(realTarget)) {
        const targetMd = path.join(realTarget, "SKILL.md");
        if (!stat(targetMd)?.isFile()) return KNOWN_MANAGED_SKILL_NAMES.has(entryName);
        const md = fs.readFileSync(targetMd, "utf8");
        return md.includes(MANAGED_MARKER_PREFIX) || md.includes(LEGACY_EN_HEADER);
      }
    } catch {}
    return false;
  }
  if (KNOWN_MANAGED_SKILL_NAMES.has(entryName)) return true;
  return Boolean(rawTarget && LOCALMCP_TARGET_RE.test(rawTarget));
}

function removeSymlinkOrJunction(targetPath) {
  try {
    fs.unlinkSync(targetPath);
  } catch {
    fs.rmdirSync(targetPath);
  }
}

export function cleanupAllManagedSkillsEverywhere(primarySkillDir = "", homedir = os.homedir()) {
  const candidateMap = new Map();
  const addDir = (dirPath) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    const key = normalizeDedupKey(resolved);
    if (!candidateMap.has(key)) {
      candidateMap.set(key, resolved);
    }
  };

  if (primarySkillDir) {
    addDir(primarySkillDir);
  }
  for (const entry of TOOL_CATALOG) {
    addDir(resolveCatalogSkillDir(entry, homedir));
  }
  for (const rel of COMMON_SKILL_REL_DIRS) {
    addDir(path.join(homedir, ...rel));
  }

  const candidateSkillDirs = Array.from(candidateMap.values());
  const removedPaths = [];
  const removedKeys = new Set();
  const recordRemoved = (targetPath) => {
    const key = normalizeDedupKey(targetPath);
    if (!removedKeys.has(key)) {
      removedKeys.add(key);
      removedPaths.push(targetPath);
    }
  };

  for (const skillDir of candidateSkillDirs) {
    let entries = [];
    try {
      if (!fs.existsSync(skillDir)) continue;
      entries = fs.readdirSync(skillDir);
    } catch {
      continue;
    }
    for (const entryName of entries) {
      const target = path.join(skillDir, entryName);
      try {
        if (isManagedSkillLink(target, entryName)) {
          removeSymlinkOrJunction(target);
          recordRemoved(target);
        }
      } catch {}
    }
  }

  for (const skillDir of candidateSkillDirs) {
    let entries = [];
    try {
      if (!fs.existsSync(skillDir)) continue;
      entries = fs.readdirSync(skillDir);
    } catch {
      continue;
    }
    for (const entryName of entries) {
      const target = path.join(skillDir, entryName);
      try {
        if (isManagedSkillDir(target)) {
          fs.rmSync(target, { recursive: true, force: true });
          recordRemoved(target);
        }
      } catch {}
    }
  }

  return {
    removedCount: removedPaths.length,
    removedPaths,
  };
}
