import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveRuntimeLocale } from "../ui/copy.js";
import { TOOL_CATALOG, getMeshTargetMap, resolveCatalogParentDir, resolveCatalogSkillDir } from "./tool-catalog.js";

export const MESH_SKILL_NAME = "localmcp-mesh";
export const MESH_MANAGED_MARKER = "<!-- localmcp-managed: localmcp-mesh -->";

const name = MESH_SKILL_NAME;

const MESH_SKILL_DOCS = {
  zh: `---
name: localmcp-mesh
description: 通过本机 LocalMCP 发现其他本地 AI 智能体（Codex、Claude Code、Antigravity、DSH、WorkBuddy、ZCode），派发跨会话异步子任务、读取执行回执或发送跨会话通知。当用户要求「查看本地运行中的智能体」「派发子任务给其他 Agent」「多智能体协同」「查询任务回执」「给其他会话发消息」时触发。
---
${MESH_MANAGED_MARKER}

# LocalMCP 本地多智能体协作（localmcp-mesh）

## 触发场景
- 查看本机已安装或正在运行的 AI 编程工具与注册会话（Codex、Claude Code、Antigravity、DSH、WorkBuddy 等）
- 将子任务异步委派给指定的本机智能体引擎或已注册会话实例（如 \`codex\`、\`claude\`、\`antigravity\`、\`agent1\`）
- 轮询/读取已派发异步任务的最新状态与输出回执
- 向其他本地智能体发送通知或读取收件箱消息

## 连接地址说明
1. **本机自动发现（推荐）**：若本机已启动「本地智控 (LocalMCP)」桌面端，\`mesh.mjs\` 会自动从本机运行时配置读取回环连接地址，无需手动配置环境变量。
2. **显式指定**：若使用自定义 CLI 实例或跨会话指定端口，可设置环境变量 \`LOCALMCP_URL\`。严禁在日志、终端回显或聊天回复中明文打印任何 \`secret-key\`。

## 在本技能目录执行命令
1. **列出可用智能体与最近任务**：
   \`node mesh.mjs list\`
2. **派发异步任务**（仅在用户明确要求委派任务时执行）：
   \`node mesh.mjs dispatch <TARGET> "<任务指令>"\`
   返回结果中的 \`task.taskId\` 即为任务回执编号。
3. **查询任务执行状态与输出**：
   \`node mesh.mjs result <TASK_ID>\`
   状态为 \`working\` 表示仍在执行，\`completed\` / \`failed\` 表示已结束。
4. **跨智能体收发通知**：
   - 发送消息：\`node mesh.mjs notify <TO_AGENT> "<消息内容>" [FROM_AGENT]\`
   - 查看收件箱：\`node mesh.mjs inbox <AGENT_ID>\`
`,
  en: `---
name: localmcp-mesh
description: Discover local AI coding agents (Codex, Claude Code, Antigravity, DSH, WorkBuddy, ZCode) via LocalMCP, dispatch cross-session async tasks, read task receipts, and send inter-agent notifications. Trigger when the user asks to list local agents, delegate a subtask to another agent, check dispatched task status, or message another local session.
---
${MESH_MANAGED_MARKER}

# LocalMCP Multi-Agent Collaboration (localmcp-mesh)

## When to Trigger
- List installed or running local AI coding agents and registered instances (\`codex\`, \`claude\`, \`antigravity\`, \`dsh\`, \`workbuddy\`, etc.)
- Delegate a user-requested subtask asynchronously to another local agent engine or named instance
- Poll or read the execution receipt and output of a dispatched task
- Send notifications across local agent sessions or check an agent inbox

## Endpoint Discovery & Security
1. **Zero-Config Local Auto-Discovery**: When the LocalMCP Desktop client is running on this machine, \`mesh.mjs\` automatically resolves the local loopback endpoint from the local runtime session file.
2. **Explicit Override**: Set \`LOCALMCP_URL\` if targeting a custom CLI instance. Keep any \`secret-key\` strictly private and never print it in terminal output or chat replies.

## Commands (run inside this skill directory)
1. **List available engines, registered agents, and recent tasks**:
   \`node mesh.mjs list\`
2. **Dispatch an async task** (only when requested by the user):
   \`node mesh.mjs dispatch <TARGET> "<task prompt>"\`
   Save \`task.taskId\` from the response to check progress.
3. **Read task status and receipt**:
   \`node mesh.mjs result <TASK_ID>\`
   Tasks remain \`working\` until the target agent completes or fails.
4. **Cross-agent notifications**:
   - Send: \`node mesh.mjs notify <TO_AGENT> "<message>" [FROM_AGENT]\`
   - Read inbox: \`node mesh.mjs inbox <AGENT_ID>\`
`,
  ja: `---
name: localmcp-mesh
description: LocalMCP を通じてローカル AI エージェント（Codex、Claude Code、Antigravity、DSH、WorkBuddy、ZCode）を検出し、非同期サブタスクの委譲・結果確認・セッション間通知を行います。「ローカルのエージェント一覧」「別エージェントへタスク委譲」「マルチエージェント連携」「タスク結果確認」「別セッションへ通知」などの依頼時に使用します。
---
${MESH_MANAGED_MARKER}

# LocalMCP ローカルマルチエージェント連携（localmcp-mesh）

## 使用タイミング
- この端末で稼働中・導入済みの AI コーディングエージェントや登録済みセッションを確認するとき
- ユーザーの指示に基づき、別のローカルエージェント（\`codex\`、\`claude\`、\`antigravity\` 等）へ非同期タスクを委譲するとき
- 委譲済みタスクの進捗ステータスや出力結果を確認するとき
- ローカルエージェント間で通知を送受信するとき

## 接続先とセキュリティ
1. **ローカル自動検出（推奨）**：LocalMCP デスクトップ版が起動中の場合、\`mesh.mjs\` がローカル実行環境からループバック接続先を自動検出するため、手動設定は不要です。
2. **明示指定**：個別の CLI インスタンスを指定する場合は環境変数 \`LOCALMCP_URL\` を設定してください。\`secret-key\` をログやチャット応答に絶対に出力しないでください。

## コマンド（このスキルディレクトリ内で実行）
1. **利用可能なエージェントと最近のタスクを確認**：
   \`node mesh.mjs list\`
2. **非同期タスクを委譲**：
   \`node mesh.mjs dispatch <TARGET> "<タスク内容>"\`
   返却された \`task.taskId\` を控えて結果確認に使用します。
3. **タスクの状態・結果を確認**：
   \`node mesh.mjs result <TASK_ID>\`
4. **エージェント間通知**：
   - 送信：\`node mesh.mjs notify <TO_AGENT> "<メッセージ>" [FROM_AGENT]\`
   - 受信箱確認：\`node mesh.mjs inbox <AGENT_ID>\`
`,
};

const MESH_SCRIPT = `import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseEnvMap(filePath) {
  const map = new Map();
  if (!filePath || !fs.existsSync(filePath)) return map;
  try {
    for (const raw of fs.readFileSync(filePath, "utf8").split(/\\r?\\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  } catch {}
  return map;
}

function discoverLocalMcpUrl() {
  if (process.env.LOCALMCP_URL) return process.env.LOCALMCP_URL.trim();
  const home = os.homedir();
  const candidates = [];
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    candidates.push(path.join(appData, "local-mcp", "session.env"));
  } else if (process.platform === "darwin") {
    candidates.push(path.join(home, "Library", "Application Support", "local-mcp", "session.env"));
  } else {
    candidates.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "local-mcp", "session.env"));
  }
  candidates.push(path.join(home, ".local-mcp", ".env"), path.resolve(".env"));

  for (const envFile of candidates) {
    const envMap = parseEnvMap(envFile);
    const port = Number(envMap.get("PORT"));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const mcpPath = envMap.get("MCP_PATH") || "/mcp";
    const mode = (envMap.get("CONNECTION_MODE") || "tunnel").toLowerCase();
    const key = envMap.get("SECRET_KEY") || "";
    const base = \`http://127.0.0.1:\${port}\${mcpPath.startsWith("/") ? mcpPath : "/" + mcpPath}\`;
    return mode === "local" || !key ? base : \`\${base}?secret-key=\${encodeURIComponent(key)}\`;
  }
  throw new Error("LOCALMCP_URL is not set and no active local-mcp session.env was found.");
}

const [action, arg1, arg2, arg3] = process.argv.slice(2);
const operations = {
  list: () => ["agent_list", {}],
  dispatch: () => {
    if (!arg1 || !arg2) throw new Error("Usage: node mesh.mjs dispatch <TARGET> <PROMPT>");
    return ["agent_dispatch", { target: arg1, prompt: arg2 }];
  },
  result: () => {
    if (!arg1) throw new Error("Usage: node mesh.mjs result <TASK_ID>");
    return ["agent_result", { task_id: arg1 }];
  },
  notify: () => {
    if (!arg1 || !arg2) throw new Error("Usage: node mesh.mjs notify <TO_AGENT> <MESSAGE> [FROM_AGENT]");
    return ["agent_notify", { action: "send", to_agent: arg1, message: arg2, ...(arg3 ? { from_agent: arg3 } : {}) }];
  },
  inbox: () => {
    if (!arg1) throw new Error("Usage: node mesh.mjs inbox <AGENT_ID>");
    return ["agent_notify", { action: "inbox", from_agent: arg1 }];
  },
};

if (!Object.hasOwn(operations, action)) {
  throw new Error("Use: list | dispatch <TARGET> <PROMPT> | result <TASK_ID> | notify <TO> <MSG> | inbox <AGENT_ID>");
}

const [toolName, toolArgs] = operations[action]();
const endpoint = discoverLocalMcpUrl();
const version = "2026-07-28";
const response = await fetch(endpoint, {
  method: "POST",
  redirect: "error",
  headers: {
    "content-type": "application/json",
    "mcp-name": toolName,
    "mcp-method": "tools/call",
    "mcp-protocol-version": version,
  },
  body: JSON.stringify({
    id: 1,
    jsonrpc: "2.0",
    method: "tools/call",
    params: {
      name: toolName,
      arguments: toolArgs,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  }),
});
if (!response.ok) throw new Error("LocalMCP HTTP " + response.status);
const data = await response.json();
if (data.error || data.result?.isError) process.exitCode = 1;
console.log(JSON.stringify(data.error || data.result?.structuredContent || data.result, null, 2));
`;

export function buildMeshSkillFiles(localePref = "auto") {
  const code = resolveRuntimeLocale(localePref);
  return {
    "SKILL.md": MESH_SKILL_DOCS[code] || MESH_SKILL_DOCS.zh,
    "mesh.mjs": MESH_SCRIPT,
  };
}

const MANAGED_FILENAMES = ["SKILL.md", "mesh.mjs"];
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
    if (entries.length !== MANAGED_FILENAMES.length || !MANAGED_FILENAMES.every((f) => entries.includes(f))) {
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
  const renderedFiles = buildMeshSkillFiles(locale);
  const created = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!stat(dest)) {
      fs.mkdirSync(dest);
      created.push([dest, true]);
      for (const [key, value] of Object.entries(renderedFiles)) {
        const file = path.join(dest, key);
        fs.writeFileSync(file, value, { flag: "wx" });
        created.push([file, false]);
      }
    } else if (!meshInstalled(dir, home)) {
      throw Error("目录中已有同名技能: " + dest);
    } else {
      const realExisting = fs.realpathSync(dest);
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
  for (const key of MANAGED_FILENAMES) fs.unlinkSync(path.join(realDest, key));
  fs.rmdirSync(realDest);
}

export function autoSyncMesh(dir = "", home = os.homedir(), detectedEngines = new Set(), locale = "auto") {
  const dest = primary(dir, home);
  const renderedFiles = buildMeshSkillFiles(locale);
  const linkedIds = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!fs.existsSync(dest)) {
      const st = stat(dest);
      if (st?.isSymbolicLink()) fs.unlinkSync(dest);
      fs.mkdirSync(dest, { recursive: true });
      for (const [key, value] of Object.entries(renderedFiles)) {
        fs.writeFileSync(path.join(dest, key), value, "utf8");
      }
    } else {
      const realExisting = fs.realpathSync(dest);
      if (owned(realExisting)) {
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
        for (const key of MANAGED_FILENAMES) fs.unlinkSync(path.join(target, key));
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
