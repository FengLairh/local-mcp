import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { childEnvironment } from "../core/config.js";
import { mapEffortForAgy, normalizeEffortToken } from "./model-catalog.js";
import {
  isBrowserAppWindow,
  launchProjectIdeWindow,
  listAllDesktopWindows,
  matchDesktopWindow,
  pushViaCua,
} from "./cua-push.js";
import {
  ensureClaudeProjectRegistered,
  ensureCodexProjectRegistered,
  findMatchingDshWorkspaceId,
  readAntigravityWorkspaceMap,
  resolveAntigravityProjectId,
  toAntigravityWorkspaceUri,
  toStandardFileUri,
} from "./projects.js";
import { sanitizeSensitiveText } from "./store.js";
import {
  deliverEngineInboxMessage,
  deliverZCodeInboxMessage,
  listArmedEngineSessions,
  listArmedZCodeSessions,
  readArmedEngineSession,
  readArmedZCodeSession,
  resolveEngineInboxRoot,
  resolveZCodeInboxRoot,
} from "./zcode-inbox.js";
import {
  ISSUE_CODES,
  applyAvailabilityToProbe,
  createStructuredError,
  evaluateEngineAvailability,
  findExecutableOnPath,
  findNvmAndNpmGlobalDirs,
  inspectClaudeAuth,
  inspectCodexAuth,
  inspectDshAuth,
  inspectGeminiAuth,
  inspectOpenCodeAuth,
  inspectWorkBuddyAuth,
  inspectZCodeCliAuth,
  resolveExecutableWithOrigin,
} from "./availability.js";
import { ACP_AGENT_CATALOG, detectAcpAgent } from "./acp-registry.js";
import { createAcpProvider } from "./acp-runner.js";
import { isPidAlive, killProcessTree, resolveCliInvocation } from "./process-utils.js";

export { isPidAlive, killProcessTree };

const execFileAsync = promisify(execFile);
const PLATFORM = os.platform();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_FIND_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function isUuid(value) {
  return UUID_RE.test(String(value ?? "").trim());
}

let cachedBinDirs = null;
let cachedBinDirsPathEnv = "";

function commonBinDirs() {
  const rawPath = String(process.env.PATH || "");
  if (cachedBinDirs && cachedBinDirsPathEnv === rawPath) {
    return cachedBinDirs;
  }
  const home = os.homedir();
  const pathDirs = rawPath
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);

  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const envManagerDirs = [
    process.env.NVM_SYMLINK || "",
    process.env.NVM_HOME || "",
    process.env.FNM_MULTISHELL_PATH || "",
    process.env.VOLTA_HOME ? path.join(process.env.VOLTA_HOME, "bin") : "",
    process.env.PNPM_HOME || "",
  ].filter(Boolean);

  const extra =
    PLATFORM === "win32"
      ? [
          ...envManagerDirs,
          path.join(localAppData, "agy", "bin"),
          path.join(localAppData, "Programs", "antigravity", "resources", "bin"),
          path.join(localAppData, "Programs", "antigravity", "bin"),
          path.join(appData, "npm"),
          path.join(localAppData, "Volta", "bin"),
          path.join(localAppData, "pnpm"),
          path.join(home, ".local", "bin"),
          path.join(home, ".codex", "bin"),
          path.join(home, ".opencode", "bin"),
        ]
      : [
          ...envManagerDirs,
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".local", "bin"),
          path.join(home, ".npm-global", "bin"),
          path.join(home, ".opencode", "bin"),
          "/Applications/Antigravity.app/Contents/Resources/bin",
          "/Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin",
        ];

  cachedBinDirsPathEnv = rawPath;
  cachedBinDirs = Array.from(new Set([...pathDirs, ...extra]));
  return cachedBinDirs;
}

function findExecutable(baseNames, extraCandidates = []) {
  for (const cand of extraCandidates) {
    if (cand && existsSync(cand)) return cand;
  }
  const exts = PLATFORM === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = Array.from(new Set([...commonBinDirs(), ...findNvmAndNpmGlobalDirs()]));
  for (const dir of dirs) {
    for (const base of baseNames) {
      for (const ext of exts) {
        const full = path.join(dir, base.endsWith(ext) ? base : `${base}${ext}`);
        if (existsSync(full)) return full;
      }
    }
  }
  return "";
}

function findNewestGlobFile(rootDir, prefix, relParts = []) {
  if (!rootDir || !existsSync(rootDir)) return "";
  try {
    const entries = readdirSync(rootDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (!prefix || d.name.toLowerCase().startsWith(prefix.toLowerCase())))
      .sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      const candidate = path.join(rootDir, entry.name, ...relParts);
      if (existsSync(candidate)) return candidate;
    }
  } catch {}
  return "";
}

export function findBundledCodexCandidates({
  platform = PLATFORM,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const list = [];
  if (platform === "win32") {
    const progFiles = env.ProgramFiles || "C:\\Program Files";
    const msixCodex = findNewestGlobFile(path.join(progFiles, "WindowsApps"), "OpenAI.Codex_", ["app", "resources", "codex.exe"]);
    if (msixCodex) list.push(msixCodex);
    list.push(
      path.join(localAppData, "Programs", "Codex", "resources", "codex.exe"),
      path.join(localAppData, "Microsoft", "WindowsApps", "codex.exe")
    );
  } else if (platform === "darwin") {
    list.push("/Applications/Codex.app/Contents/Resources/codex");
  }
  return list.filter(Boolean);
}

export function findBundledClaudeCandidates({
  platform = PLATFORM,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const appData = env.APPDATA || path.join(home, "AppData", "Roaming");
  const list = [];
  if (platform === "win32") {
    const vmBin = findNewestGlobFile(path.join(appData, "Claude", "claude-code"), "", ["claude.exe"]);
    if (vmBin) list.push(vmBin);
    list.push(path.join(home, ".claude", "local", "claude.exe"));
  } else if (platform === "darwin") {
    const macVm = findNewestGlobFile(path.join(home, "Library", "Application Support", "Claude", "claude-code"), "", ["claude"]);
    if (macVm) list.push(macVm);
    list.push(path.join(home, ".claude", "local", "claude"));
  } else {
    list.push(path.join(home, ".claude", "local", "claude"));
  }
  return list.filter(Boolean);
}

export function findBundledZCodeCandidates({
  platform = PLATFORM,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const progFiles = env.ProgramFiles || "C:\\Program Files";
  if (platform === "win32") {
    return [
      path.join(home, ".zcode", "cli-shim", "entry.cjs"),
      path.join(progFiles, "ZCode", "resources", "glm", "zcode.cjs"),
      path.join(localAppData, "Programs", "ZCode", "resources", "glm", "zcode.cjs"),
    ];
  }
  if (platform === "darwin") {
    return [
      path.join(home, ".zcode", "cli-shim", "entry.cjs"),
      "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
    ];
  }
  return [path.join(home, ".zcode", "cli-shim", "entry.cjs")];
}

export function findBundledDshCandidates({
  platform = PLATFORM,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  if (platform === "win32") {
    return [path.join(localAppData, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd")];
  }
  if (platform === "darwin") {
    return ["/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"];
  }
  return [];
}

export function findBundledAppExecutable(engine, { platform = PLATFORM, home = os.homedir(), env = process.env } = {}) {
  const localAppData = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const progFiles = env.ProgramFiles || "C:\\Program Files";
  const map = {
    antigravity: platform === "win32"
      ? [path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"), path.join(progFiles, "Antigravity", "Antigravity.exe")]
      : platform === "darwin"
      ? ["/Applications/Antigravity.app"]
      : [],
    codex: platform === "win32"
      ? [findNewestGlobFile(path.join(progFiles, "WindowsApps"), "OpenAI.Codex_", ["app", "Codex.exe"]), path.join(localAppData, "Programs", "Codex", "Codex.exe")]
      : platform === "darwin"
      ? ["/Applications/Codex.app"]
      : [],
    dsh: platform === "win32"
      ? [path.join(localAppData, "Programs", "DeepSeek Harness", "DeepSeek Harness.exe"), path.join(progFiles, "DeepSeek Harness", "DeepSeek Harness.exe")]
      : platform === "darwin"
      ? ["/Applications/DeepSeek Harness.app"]
      : [],
    claude: platform === "win32"
      ? [findNewestGlobFile(path.join(progFiles, "WindowsApps"), "Claude_", ["app", "claude.exe"]), path.join(localAppData, "AnthropicClaude", "claude.exe")]
      : platform === "darwin"
      ? ["/Applications/Claude.app"]
      : [],
    workbuddy: platform === "win32"
      ? [path.join(progFiles, "WorkBuddy", "WorkBuddy.exe"), path.join(localAppData, "Programs", "WorkBuddy", "WorkBuddy.exe")]
      : platform === "darwin"
      ? ["/Applications/WorkBuddy.app"]
      : [],
    zcode: platform === "win32"
      ? [path.join(progFiles, "ZCode", "ZCode.exe"), path.join(localAppData, "Programs", "ZCode", "ZCode.exe")]
      : platform === "darwin"
      ? ["/Applications/ZCode.app"]
      : [],
    cursor: platform === "win32"
      ? [path.join(localAppData, "Programs", "cursor", "resources", "app", "bin", "cursor.cmd"), path.join(localAppData, "Programs", "cursor", "Cursor.exe"), path.join(progFiles, "Cursor", "Cursor.exe")]
      : platform === "darwin"
      ? ["/Applications/Cursor.app/Contents/Resources/app/bin/cursor", "/Applications/Cursor.app"]
      : [],
    windsurf: platform === "win32"
      ? [path.join(localAppData, "Programs", "Windsurf", "resources", "app", "bin", "windsurf.cmd"), path.join(localAppData, "Programs", "Windsurf", "Windsurf.exe"), path.join(progFiles, "Windsurf", "Windsurf.exe")]
      : platform === "darwin"
      ? ["/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf", "/Applications/Windsurf.app"]
      : [],
    opencode: platform === "win32"
      ? [path.join(localAppData, "Programs", "OpenCode", "OpenCode.exe")]
      : platform === "darwin"
      ? ["/Applications/OpenCode.app", "/Applications/OpenCode.app/Contents/Resources/bin/opencode"]
      : [],
  };
  for (const p of map[engine] || []) {
    if (p && existsSync(p)) return p;
  }
  return "";
}

const MAC_STANDALONE_CLI_HINTS = Object.freeze({
  codex: "npm i -g @openai/codex",
  claude: "npm i -g @anthropic-ai/claude-code",
  gemini: "npm i -g @google/gemini-cli",
  opencode: "npm i -g opencode-ai",
  antigravity: "安装独立 agy CLI 或先手动打开 Antigravity.app",
  dsh: "先手动打开 DeepSeek Harness.app 或将独立 dsh CLI 加入 PATH",
  workbuddy: "先手动打开 WorkBuddy.app 或安装独立 codebuddy CLI",
  zcode: "先手动打开 ZCode.app 或使用 zcode_inbox 通道",
});

export function extractMacAppBundlePath(targetPath) {
  const raw = String(targetPath || "").trim();
  if (!raw) return "";
  const normalized = raw.replace(/\\/g, "/");
  const idx = normalized.toLowerCase().indexOf(".app/");
  if (idx > 0) {
    return normalized.slice(0, idx + 4);
  }
  if (/\.app$/i.test(normalized)) {
    return normalized;
  }
  return "";
}

export function inspectMacAppQuarantine(
  binPath,
  { platform = PLATFORM, execFileSyncFn = execFileSync } = {}
) {
  if (platform !== "darwin" || !binPath) {
    return { quarantined: false, appBundlePath: "", matchedPath: "", attrValue: "" };
  }
  const appBundlePath = extractMacAppBundlePath(binPath);
  if (!appBundlePath) {
    return { quarantined: false, appBundlePath: "", matchedPath: "", attrValue: "" };
  }
  const targets = Array.from(new Set([appBundlePath, String(binPath).trim()].filter(Boolean)));
  for (const target of targets) {
    try {
      const out = execFileSyncFn("/usr/bin/xattr", ["-p", "com.apple.quarantine", target], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const attrValue = String(out ?? "").trim();
      if (attrValue) {
        return {
          quarantined: true,
          appBundlePath,
          matchedPath: target,
          attrValue,
        };
      }
    } catch {
      // No com.apple.quarantine xattr on this path; check next target.
    }
  }
  return { quarantined: false, appBundlePath, matchedPath: "", attrValue: "" };
}

export function createMacQuarantineError({ engine = "", bin = "", appBundlePath = "" } = {}) {
  const resolvedBundle = appBundlePath || extractMacAppBundlePath(bin) || "/Applications";
  const quotedBundle = /\s/.test(resolvedBundle) ? `"${resolvedBundle}"` : resolvedBundle;
  const xattrCmd = `xattr -r -d com.apple.quarantine ${quotedBundle}`;
  const cliHint = MAC_STANDALONE_CLI_HINTS[String(engine || "").toLowerCase()] || "";
  const cliAction = cliHint
    ? /^npm\s/i.test(cliHint)
      ? `或安装独立 CLI（${cliHint}）`
      : `或${cliHint}`
    : "";
  const nextStep = `请先在终端运行 \`${xattrCmd}\` 解除 macOS 隔离标记${cliAction}后重试。`;
  const engineLabel = engine || "agent";
  const message = `macOS Gatekeeper quarantine (com.apple.quarantine) blocked executing ${engineLabel} bundled binary inside ${resolvedBundle}. ${nextStep}`;
  return createStructuredError(message, {
    engine: engineLabel,
    issue: ISSUE_CODES.QUARANTINED,
    nextStep,
  });
}

async function guardMacAppQuarantine({
  engine,
  bin,
  checkQuarantine,
  winState = null,
  cuaClient = undefined,
  message = "",
  title = "",
  allowCuaFallback = false,
}) {
  if (!bin) return { blocked: false, cuaResult: null };
  const checker = typeof checkQuarantine === "function" ? checkQuarantine : inspectMacAppQuarantine;
  const res = checker(bin);
  if (!res?.quarantined) {
    return { blocked: false, cuaResult: null };
  }
  const appBundlePath = res.appBundlePath || extractMacAppBundlePath(bin);
  if (allowCuaFallback && winState && message) {
    await winState.refresh();
    if (winState.get().detected) {
      const cuaResult = await pushViaCua({ engine, message, title, cuaClient });
      return { blocked: true, cuaResult };
    }
  }
  throw createMacQuarantineError({ engine, bin, appBundlePath });
}

function createWindowProbeState(engine, { cuaClient } = {}) {
  let cached = { detected: false, title: "", pid: 0, isBrowser: false };
  return {
    get() {
      return cached;
    },
    async refresh({ force = false } = {}) {
      try {
        const windows = await listAllDesktopWindows({ cuaClient, force });
        const win = matchDesktopWindow(engine, windows);
        cached = win
          ? {
              detected: true,
              title: String(win.title || ""),
              pid: Number(win.pid) || 0,
              isBrowser: isBrowserAppWindow(win),
            }
          : { detected: false, title: "", pid: 0, isBrowser: false };
      } catch {
        cached = { detected: false, title: "", pid: 0, isBrowser: false };
      }
      return cached;
    },
  };
}

function resolveAntigravityDaemonDir(homeDir = os.homedir()) {
  return path.join(homeDir || os.homedir(), ".gemini", "antigravity", "daemon");
}

function resolveAntigravityBrainDir(homeDir = os.homedir()) {
  return path.join(homeDir || os.homedir(), ".gemini", "antigravity", "brain");
}

export function readAntigravityDefaultPlanModel(homeDir = os.homedir()) {
  const statePath = path.join(homeDir, ".gemini", "antigravity", "antigravity_state.pbtxt");
  if (!existsSync(statePath)) return "";
  try {
    const raw = readFileSync(statePath, "utf8");
    const match = raw.match(/^\s*last_selected_agent_model\s*:\s*(MODEL_[A-Z0-9_]+)\s*$/m);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function findActiveAntigravityHub(daemonDirOverride = "") {
  const daemonDir = daemonDirOverride || resolveAntigravityDaemonDir();
  if (!existsSync(daemonDir)) return null;
  let files = [];
  try {
    files = readdirSync(daemonDir)
      .filter((name) => /^hub_.*\.json$/i.test(name))
      .map((name) => {
        const full = path.join(daemonDir, name);
        return { full, mtimeMs: statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch {
    return null;
  }

  for (const item of files) {
    try {
      const data = JSON.parse(readFileSync(item.full, "utf8"));
      const pid = Number(data?.pid);
      const httpPort = Number(data?.httpPort);
      const csrfToken = String(data?.csrfToken || "");
      if (isPidAlive(pid) && httpPort > 0 && csrfToken) {
        return { pid, httpPort, csrfToken };
      }
    } catch {
      continue;
    }
  }
  return null;
}

const DEFAULT_STALE_REPLY_WAIT_WINDOW_MS = 120_000;

export function buildAgentApiEnv(hub) {
  const env = childEnvironment();
  for (const key of Object.keys(env)) {
    if (/^ANTIGRAVITY_/i.test(key)) {
      delete env[key];
    }
  }
  env.ANTIGRAVITY_LS_ADDRESS = `127.0.0.1:${hub.httpPort}`;
  env.ANTIGRAVITY_CSRF_TOKEN = hub.csrfToken;
  return env;
}

function fingerprintTranscriptEntry(entry) {
  if (!entry || typeof entry !== "object") return "";
  return JSON.stringify({
    type: entry.type || "",
    status: entry.status || "",
    timestamp: entry.timestamp || entry.created_at || entry.time || "",
    content: sanitizeSensitiveText(entry.content || ""),
    toolCalls: Array.isArray(entry.tool_calls)
      ? entry.tool_calls.map((tc) => ({ id: tc?.id || "", name: tc?.name || "" }))
      : [],
  });
}

function readTranscriptTail(conversationId, maxLines = 12, brainDir = resolveAntigravityBrainDir()) {
  const compactPath = path.join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
  const fullPath = path.join(brainDir, conversationId, ".system_generated", "logs", "transcript_full.jsonl");
  const target = existsSync(compactPath) ? compactPath : existsSync(fullPath) ? fullPath : "";
  if (!target) {
    return {
      entries: [],
      mtimeMs: 0,
      size: 0,
      lineCount: 0,
      tailFingerprint: "",
      plannerLineIndex: -1,
      plannerFingerprint: "",
    };
  }

  try {
    const st = statSync(target);
    const raw = readFileSync(target, "utf8");
    const allLines = raw.split(/\r?\n/).filter(Boolean);
    const lineCount = allLines.length;
    const startIdx = Math.max(0, lineCount - maxLines);
    const lines = allLines.slice(startIdx);
    const entries = [];
    let plannerLineIndex = -1;
    let plannerEntry = null;
    for (let i = 0; i < lines.length; i += 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        entries.push(parsed);
        if (parsed?.type === "PLANNER_RESPONSE") {
          plannerLineIndex = startIdx + i;
          plannerEntry = parsed;
        }
      } catch {
        continue;
      }
    }
    const lastEntry = entries.length ? entries[entries.length - 1] : null;
    return {
      entries,
      mtimeMs: st.mtimeMs,
      size: st.size,
      lineCount,
      tailFingerprint: fingerprintTranscriptEntry(lastEntry),
      plannerLineIndex,
      plannerFingerprint: fingerprintTranscriptEntry(plannerEntry),
    };
  } catch {
    return {
      entries: [],
      mtimeMs: 0,
      size: 0,
      lineCount: 0,
      tailFingerprint: "",
      plannerLineIndex: -1,
      plannerFingerprint: "",
    };
  }
}

function inferAntigravityState(entries, mtimeMs, nowMs = Date.now()) {
  if (!entries.length) {
    return { status: "working", summary: "", inputRequests: null };
  }
  const last = entries[entries.length - 1];
  const ageMs = nowMs - mtimeMs;
  const lastPlanner = [...entries].reverse().find((e) => e.type === "PLANNER_RESPONSE");
  const contentPreview = sanitizeSensitiveText(lastPlanner?.content || last?.content || "").trim();

  if (last.type === "PLANNER_RESPONSE") {
    const toolCalls = Array.isArray(last.tool_calls) ? last.tool_calls : [];
    const askCall = toolCalls.find((tc) => tc?.name === "ask_question");
    if (askCall) {
      return {
        status: "input_required",
        summary: contentPreview.slice(0, 600) || "Waiting for user input via ask_question.",
        inputRequests: {
          ask_question: {
            kind: "question",
            prompt: contentPreview.slice(0, 600) || "Agent requested user input.",
          },
        },
      };
    }
    if (toolCalls.length === 0 && last.status === "DONE") {
      return {
        status: "completed",
        summary: contentPreview.slice(0, 2000),
        inputRequests: null,
      };
    }
  }

  if (ageMs > 180_000 && lastPlanner && (!Array.isArray(lastPlanner.tool_calls) || lastPlanner.tool_calls.length === 0)) {
    return {
      status: "completed",
      summary: contentPreview.slice(0, 2000),
      inputRequests: null,
    };
  }

  return {
    status: "working",
    summary: contentPreview.slice(0, 600) || `Last step: ${last.type || "running"}`,
    inputRequests: null,
  };
}

function captureTranscriptBaseline(conversationId, brainDir = resolveAntigravityBrainDir(), nowMs = Date.now()) {
  if (!conversationId) {
    return {
      dispatchedAtMs: nowMs,
      baselineMtimeMs: 0,
      baselineSize: 0,
      baselineLineCount: 0,
      baselineSummary: "",
      baselineTailFingerprint: "",
      baselinePlannerLineIndex: -1,
      baselinePlannerFingerprint: "",
    };
  }
  const tail = readTranscriptTail(conversationId, 16, brainDir);
  const inferred = inferAntigravityState(tail.entries, tail.mtimeMs, nowMs);
  return {
    dispatchedAtMs: nowMs,
    baselineMtimeMs: tail.mtimeMs,
    baselineSize: tail.size,
    baselineLineCount: tail.lineCount,
    baselineSummary: inferred.summary || "",
    baselineTailFingerprint: tail.tailFingerprint || "",
    baselinePlannerLineIndex: tail.plannerLineIndex,
    baselinePlannerFingerprint: tail.plannerFingerprint || "",
  };
}

function hasDispatchBaseline(task) {
  if (!task || typeof task !== "object") return false;
  return (
    Number.isFinite(task.dispatchedAtMs) ||
    Number.isFinite(task.baselineMtimeMs) ||
    Number.isFinite(task.baselineLineCount) ||
    typeof task.baselineSummary === "string" ||
    typeof task.baselineTailFingerprint === "string" ||
    typeof task.baselinePlannerFingerprint === "string"
  );
}

function isTranscriptStillAtBaseline(tail, inferred, task, nowMs, waitWindowMs = DEFAULT_STALE_REPLY_WAIT_WINDOW_MS) {
  if (!hasDispatchBaseline(task)) return false;

  const baselineMtimeMs = Number.isFinite(task.baselineMtimeMs) ? Number(task.baselineMtimeMs) : 0;
  const baselineSize = Number.isFinite(task.baselineSize) ? Number(task.baselineSize) : 0;
  const baselineLineCount = Number.isFinite(task.baselineLineCount) ? Number(task.baselineLineCount) : 0;
  const baselineSummary = typeof task.baselineSummary === "string" ? task.baselineSummary : "";
  const baselineTailFingerprint =
    typeof task.baselineTailFingerprint === "string" ? task.baselineTailFingerprint : "";
  const baselinePlannerFingerprint =
    typeof task.baselinePlannerFingerprint === "string" ? task.baselinePlannerFingerprint : "";
  const dispatchedAtMs = Number.isFinite(task.dispatchedAtMs)
    ? Number(task.dispatchedAtMs)
    : Date.parse(task.createdAt || "") || 0;

  const hadExistingTranscript =
    baselineMtimeMs > 0 ||
    baselineLineCount > 0 ||
    baselineSize > 0 ||
    Boolean(baselineTailFingerprint) ||
    Boolean(baselinePlannerFingerprint) ||
    Boolean(baselineSummary);

  if (!hadExistingTranscript) {
    return tail.entries.length === 0;
  }

  if (tail.entries.length === 0) {
    return true;
  }

  const hasNewPlannerLine = baselineLineCount > 0 && tail.plannerLineIndex >= baselineLineCount;
  const tailChanged = Boolean(baselineTailFingerprint) && tail.tailFingerprint !== baselineTailFingerprint;
  const plannerChanged =
    Boolean(baselinePlannerFingerprint) && tail.plannerFingerprint !== baselinePlannerFingerprint;
  const summaryChanged = Boolean(baselineSummary) && inferred.summary !== baselineSummary;

  if (hasNewPlannerLine) {
    return false;
  }

  if (baselineLineCount > 0 && tail.lineCount > baselineLineCount && !hasNewPlannerLine) {
    return true;
  }

  const exactContentUnchanged =
    baselineLineCount > 0 &&
    tail.lineCount === baselineLineCount &&
    (baselineSize <= 0 || tail.size === baselineSize) &&
    (!baselineTailFingerprint || !tailChanged) &&
    (!baselinePlannerFingerprint || !plannerChanged) &&
    (!baselineSummary || !summaryChanged);

  if (exactContentUnchanged) {
    return true;
  }

  if (tail.mtimeMs <= baselineMtimeMs && !plannerChanged && !summaryChanged && !tailChanged) {
    return true;
  }

  const elapsedMs = dispatchedAtMs > 0 ? Math.max(0, nowMs - dispatchedAtMs) : 0;
  const replyUnchanged =
    (!baselinePlannerFingerprint || !plannerChanged) &&
    (!baselineTailFingerprint || !tailChanged) &&
    (!baselineSummary || !summaryChanged);

  if (replyUnchanged && elapsedMs < waitWindowMs) {
    return true;
  }

  return false;
}

export function createAntigravityAdapter({
  findLsExe: findLsExeOverride,
  findAgyCli: findAgyCliOverride,
  findActiveHub: findActiveHubOverride,
  brainDir: brainDirOverride,
  homeDir: homeDirOverride,
  execAgentApi: execAgentApiOverride,
  fetchImpl: fetchOverride,
  spawnCli: spawnCliOverride,
  now: nowOverride,
  staleReplyWaitWindowMs = DEFAULT_STALE_REPLY_WAIT_WINDOW_MS,
  cuaClient,
  checkQuarantine,
} = {}) {
  const winState = createWindowProbeState("antigravity", { cuaClient });
  const getNow = typeof nowOverride === "function" ? nowOverride : () => Date.now();
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const resolvedHomeDir = homeDirOverride || os.homedir();
  const resolveDaemonDir = () => resolveAntigravityDaemonDir(resolvedHomeDir);
  const resolveBrainDir = () => brainDirOverride || resolveAntigravityBrainDir(resolvedHomeDir);
  const findActiveHub = () =>
    typeof findActiveHubOverride === "function" ? findActiveHubOverride() : findActiveAntigravityHub(resolveDaemonDir());
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const findLsExe = () => {
    if (typeof findLsExeOverride === "function") return findLsExeOverride();
    const home = os.homedir();
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const extras =
      PLATFORM === "win32"
        ? [path.join(localAppData, "Programs", "antigravity", "resources", "bin", "language_server.exe")]
        : [
            "/Applications/Antigravity.app/Contents/Resources/bin/language_server",
            "/Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server",
          ];
    return findExecutable(["language_server"], extras);
  };

  const findAgyCli = () => {
    if (typeof findAgyCliOverride === "function") return findAgyCliOverride();
    const home = os.homedir();
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    const extras = [
      process.env.AGY_BIN || "",
      ...(PLATFORM === "win32"
        ? [path.join(localAppData, "agy", "bin", "agy.exe")]
        : [path.join(home, ".local", "bin", "agy"), "/opt/homebrew/bin/agy", "/usr/local/bin/agy"]),
    ];
    return findExecutable(["agy"], extras);
  };

  const parseAgyStreamLine = (line, state) => {
    const trimmed = String(line || "").trim();
    if (!trimmed) return;
    try {
      const obj = JSON.parse(trimmed);
      const sid =
        obj.conversation_id ||
        obj.conversationId ||
        obj.session_id ||
        obj.sessionId ||
        obj.result?.conversation_id ||
        obj.step_update?.conversation_id;
      if (typeof sid === "string" && sid.trim()) {
        state.sessionId = sid.trim();
      }
      if (typeof obj.result === "string" && obj.result.trim()) {
        state.finalMessage = obj.result;
      } else if (typeof obj.result?.response === "string" && obj.result.response.trim()) {
        state.finalMessage = obj.result.response;
      } else if (typeof obj.step_update?.text_delta === "string" && obj.step_update.text_delta) {
        state.finalMessage = `${state.finalMessage || ""}${obj.step_update.text_delta}`;
      } else if (typeof obj.text === "string" && obj.text) {
        state.finalMessage = obj.type === "delta" ? `${state.finalMessage}${obj.text}` : obj.text;
      } else if (typeof obj.delta === "string" && obj.delta) {
        state.finalMessage = `${state.finalMessage}${obj.delta}`;
      } else if (typeof obj.message?.content === "string" && obj.message.content) {
        state.finalMessage = obj.message.content;
      } else if (Array.isArray(obj.message?.content)) {
        const joined = obj.message.content
          .map((item) => (typeof item === "string" ? item : item?.text || ""))
          .filter(Boolean)
          .join("\n");
        if (joined) state.finalMessage = joined;
      }
    } catch {
      const uuidHit = trimmed.match(UUID_FIND_RE);
      if (uuidHit && !state.sessionId) state.sessionId = uuidHit[0];
      if (!state.finalMessage) state.finalMessage = trimmed;
    }
  };

  const buildAgyArgs = ({ prompt, model = "", effort = "", profile = "", mode = "", conversationId = "", cwd = "" }) => {
    const resolvedMode = ["accept-edits", "plan"].includes(mode)
      ? mode
      : ["accept-edits", "plan"].includes(profile)
      ? profile
      : "accept-edits";
    const args = ["--output-format", "stream-json", "--mode", resolvedMode];
    if (resolvedMode !== "plan") {
      args.push("--dangerously-skip-permissions");
    }
    if (cwd && !conversationId) args.push("--add-dir", cwd);
    if (model) args.push("--model", model);
    const agyEffort = mapEffortForAgy(effort);
    if (agyEffort) args.push("--effort", agyEffort);
    if (conversationId) args.push("--conversation", conversationId);
    args.push("-p", prompt);
    return args;
  };

  const callConnectRpc = async (hub, method, payload = {}, timeoutMs = 15_000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await runFetch(`http://127.0.0.1:${hub.httpPort}/exa.language_server_pb.LanguageServerService/${method}`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-codeium-csrf-token": hub.csrfToken,
          "connect-protocol-version": "1",
        },
        body: JSON.stringify(payload || {}),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`ConnectRPC ${method} HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      return await res.json().catch(() => ({}));
    } finally {
      clearTimeout(timer);
    }
  };

  const callConversationRpc = async (hub, method, payload = {}, timeoutMs = 20_000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await runFetch(`http://127.0.0.1:${hub.httpPort}/product.v1.ConversationService/${method}`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-antigravity-csrf-token": hub.csrfToken,
          "connect-protocol-version": "1",
        },
        body: JSON.stringify(payload || {}),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        throw new Error(`ConversationService ${method} HTTP ${res.status}: ${errBody.slice(0, 200)}`);
      }
      return await res.json().catch(() => ({}));
    } finally {
      clearTimeout(timer);
    }
  };

  const runAgentApi = async (args, timeoutMs = 20_000) => {
    const lsExe = findLsExe();
    if (!lsExe) {
      throw new Error("Antigravity language_server binary not found on this machine.");
    }
    const hub = findActiveHub();
    if (!hub) {
      throw new Error("Antigravity is not running (no active daemon hub found).");
    }
    await guardMacAppQuarantine({ engine: "antigravity", bin: lsExe, checkQuarantine, allowCuaFallback: false });
    const env = buildAgentApiEnv(hub);
    const runner = execAgentApiOverride || ((file, execArgs, opts) => execFileAsync(file, execArgs, opts));
    const { stdout, stderr } = await runner(lsExe, ["agentapi", ...args], {
      env,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }).catch((err) => {
      const detail = sanitizeSensitiveText(String(err?.stderr || err?.stdout || err?.message || "").replaceAll(hub.csrfToken, "[REDACTED]"))
        .trim()
        .slice(0, 240);
      throw new Error(detail ? `Agent API request failed: ${detail}` : "Agent API request failed.");
    });
    return {
      stdout: sanitizeSensitiveText(String(stdout || "").replaceAll(hub.csrfToken, "[REDACTED]")),
      stderr: sanitizeSensitiveText(String(stderr || "").replaceAll(hub.csrfToken, "[REDACTED]")),
    };
  };

  return {
    name: "antigravity",
    supportsPush: true,
    usesCustomSpawnCli: typeof spawnCliOverride === "function",

    captureBaseline(targetId) {
      return captureTranscriptBaseline(targetId, resolveBrainDir(), getNow());
    },

    async refreshProbe(opts) {
      await winState.refresh(opts);
    },

    probe() {
      const lsExe = findLsExe();
      const agyCli = findAgyCli();
      const desktopExe = lsExe || findBundledAppExecutable("antigravity");
      const hub = lsExe ? findActiveHub() : null;
      const agentApiReady = Boolean(lsExe && hub);
      const win = winState.get();
      const windowDetected = Boolean(agentApiReady || win.detected);
      const desktopInstalled = Boolean(desktopExe || windowDetected);
      const desktopRunning = Boolean(hub || win.detected);
      const available = Boolean(agentApiReady || agyCli || windowDetected);
      const transport = agentApiReady ? "agentapi" : agyCli ? "agy_cli" : windowDetected ? "cua_ui" : "none";
      const baseProbe = {
        engine: "antigravity",
        available,
        installed: Boolean(desktopExe || agyCli || windowDetected),
        running: desktopRunning,
        cliInstalled: Boolean(agyCli),
        cliReady: Boolean(agyCli),
        desktopInstalled,
        desktopRunning,
        supportsPush: available,
        foregroundPush: Boolean(agentApiReady || windowDetected),
        queueSupported: agentApiReady,
        bundledBin: Boolean(lsExe || agyCli),
        windowDetected,
        hasAgyCli: Boolean(agyCli),
        executable: agentApiReady ? lsExe : agyCli || desktopExe || "",
        dataDir: resolveDaemonDir(),
        transport,
        foregroundHint: agentApiReady
          ? "Live foreground push via Antigravity desktop agentapi"
          : agyCli
          ? "Background headless execution via agy CLI (desktop daemon not running)"
          : desktopInstalled
          ? "Antigravity installed; start desktop app to enable foreground push"
          : "Antigravity not installed",
        detail: agentApiReady && agyCli
          ? "Antigravity desktop agentapi (foreground) & agy CLI ready"
          : agentApiReady
          ? "Active Antigravity desktop daemon ready (agentapi)"
          : agyCli
          ? "Antigravity agy CLI ready (headless fallback)"
          : desktopInstalled
          ? "Antigravity installed but daemon not running"
          : "Antigravity not installed",
      };
      const onPath = agyCli ? Boolean(findExecutableOnPath(["agy"])) : true;
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath,
        cliEntry: agyCli || "",
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },

    listSessions({ limit = 10 } = {}) {
      const brainDir = resolveBrainDir();
      if (!existsSync(brainDir)) return [];
      const agentApiReady = Boolean(findLsExe() && findActiveHub());
      const agyCli = findAgyCli();
      const pushReady = Boolean(agentApiReady || agyCli);
      let dirs = [];
      try {
        dirs = readdirSync(brainDir)
          .filter((name) => isUuid(name))
          .map((name) => {
            const full = path.join(brainDir, name);
            const st = statSync(full);
            return { id: name, full, mtimeMs: st.mtimeMs, isDir: st.isDirectory() };
          })
          .filter((d) => d.isDir)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, Math.max(1, Math.min(Number(limit) || 10, 30)));
      } catch {
        return [];
      }

      const nowMs = getNow();
      const wsMap = readAntigravityWorkspaceMap(path.dirname(brainDir));
      return dirs.map((d) => {
        const { entries, mtimeMs } = readTranscriptTail(d.id, 8, brainDir);
        const inferred = inferAntigravityState(entries, mtimeMs || d.mtimeMs, nowMs);
        const busyState = inferred.status === "working" ? "busy" : inferred.status === "input_required" ? "waiting" : "idle";
        const wsInfo = wsMap.get(d.id);
        return {
          id: `antigravity:${d.id}`,
          agentId: `ag:${d.id.slice(0, 8)}`,
          sessionId: d.id,
          engine: "antigravity",
          ...(wsInfo?.cwd ? { cwd: wsInfo.cwd, projectName: wsInfo.projectName } : {}),
          status: busyState,
          supportsPush: pushReady,
          foregroundPush: agentApiReady,
          queueSupported: agentApiReady,
          transport: agentApiReady ? "agentapi" : agyCli ? "agy_cli" : "none",
          updatedAt: new Date(mtimeMs || d.mtimeMs).toISOString(),
          preview: inferred.summary.slice(0, 140),
        };
      });
    },

    listSessionIds({ limit = 200 } = {}) {
      const brainDir = resolveBrainDir();
      if (!existsSync(brainDir)) return [];
      const maxItems = Math.max(1, Math.min(Number(limit) || 200, 500));
      try {
        return readdirSync(brainDir)
          .filter((name) => isUuid(name))
          .map((name) => {
            const full = path.join(brainDir, name);
            try {
              const st = statSync(full);
              return st.isDirectory()
                ? {
                    id: `antigravity:${name}`,
                    sessionId: name,
                    engine: "antigravity",
                    updatedAt: new Date(st.mtimeMs).toISOString(),
                    mtimeMs: st.mtimeMs,
                  }
                : null;
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .sort((a, b) => b.mtimeMs - a.mtimeMs)
          .slice(0, maxItems)
          .map(({ mtimeMs: _ignored, ...rest }) => rest);
      } catch {
        return [];
      }
    },

    async registerWorkspace(projectDir) {
      const activeHub = findActiveHub();
      if (!activeHub || !projectDir) return null;
      const resolvedDir = existsSync(projectDir) ? realpathSync.native?.(projectDir) || realpathSync(projectDir) : path.resolve(projectDir);
      const stdUri = toStandardFileUri(resolvedDir);
      const ok = await callConnectRpc(activeHub, "AddTrackedWorkspace", { workspace: resolvedDir })
        .then(() => true)
        .catch(() =>
          callConnectRpc(activeHub, "AddTrackedWorkspace", { workspace: stdUri })
            .then(() => true)
            .catch(() => false)
        );
      return ok ? { ok: true, workspace: resolvedDir } : null;
    },

    async dispatch({ prompt, cwd, title = "MCP Agent Task", model = "", effort = "", profile = "", mode = "", headless = false, taskId, store }) {
      const lsExe = findLsExe();
      const activeHub = findActiveHub();
      const agentApiReady = Boolean(lsExe && activeHub);
      const agyCli = findAgyCli();

      const startProjectScopedForeground = async () => {
        if (cwd && activeHub) {
          const resolvedDir = existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd);
          const agyUri = toAntigravityWorkspaceUri(resolvedDir);
          const stdUri = toStandardFileUri(resolvedDir);
          const rawModel = String(model || "").trim();
          const projectId = resolveAntigravityProjectId(resolvedDir, resolvedHomeDir);

          // Tier 1: Antigravity 2.0 official ConversationService/CreateConversation (binds projectId + model atomically).
          if (projectId) {
            try {
              const convRes = await callConversationRpc(
                activeHub,
                "CreateConversation",
                {
                  projectId,
                  title: title || "MCP Agent Task",
                  model: rawModel || "pro",
                  prompt: [{ text: prompt }],
                },
                20_000
              );
              const convId = String(convRes?.conversation?.id || "").trim();
              if (convId) {
                return {
                  sessionId: convId,
                  projectId,
                  workspaceUri: agyUri,
                  cwd: resolvedDir,
                  status: "working",
                  statusMessage: `Antigravity project conversation started (${convId.slice(0, 8)})`,
                  remoteStopSupported: false,
                  transport: "agentapi_connectrpc",
                  foregroundVisible: true,
                };
              }
            } catch {
              // Fall through to legacy StartCascade or agentapi CLI if ConversationService is unavailable.
            }
          }

          // Tier 2: Legacy StartCascade + SendUserCascadeMessage only when a valid MODEL_* planModel is available.
          // Never send bare SendUserCascadeMessage without plannerConfig.planModel because it returns async HTTP 200
          // and then fails executor construction 1ms later with "plan model not specified".
          const enumPlanModel = /^MODEL_[A-Z0-9_]+$/.test(rawModel)
            ? rawModel
            : !rawModel
            ? readAntigravityDefaultPlanModel(resolvedHomeDir)
            : "";

          if (enumPlanModel) {
            try {
              await callConnectRpc(activeHub, "AddTrackedWorkspace", { workspace: resolvedDir }).catch(() =>
                callConnectRpc(activeHub, "AddTrackedWorkspace", { workspace: stdUri }).catch(() => null)
              );
              const startPayload = {
                source: "CORTEX_TRAJECTORY_SOURCE_INTERACTIVE_CASCADE",
                workspaceUris: [agyUri],
                overrideWorkspaceUris: [agyUri],
                metadata: { ideName: "antigravity" },
                requestedModel: { model: enumPlanModel },
              };
              const startRes = await callConnectRpc(activeHub, "StartCascade", startPayload, 15_000);
              const cascadeId = String(startRes?.cascadeId || "").trim();
              if (cascadeId) {
                try {
                  await callConnectRpc(
                    activeHub,
                    "SendUserCascadeMessage",
                    {
                      cascadeId,
                      items: [{ text: prompt }],
                      metadata: { ideName: "antigravity" },
                      cascadeConfig: {
                        plannerConfig: {
                          planModel: enumPlanModel,
                        },
                      },
                    },
                    20_000
                  );
                } catch {
                  try {
                    await runAgentApi(
                      [
                        "send-message",
                        `--title=${title || "MCP Agent Task"}`,
                        "--as-user",
                        `--model=${rawModel || "pro"}`,
                        cascadeId,
                        prompt,
                      ],
                      20_000
                    );
                  } catch {
                    await runAgentApi(
                      ["send-message", `--title=${title || "MCP Agent Task"}`, cascadeId, prompt],
                      20_000
                    );
                  }
                }
                return {
                  sessionId: cascadeId,
                  workspaceUri: agyUri,
                  cwd: resolvedDir,
                  status: "working",
                  statusMessage: `Antigravity project conversation started (${cascadeId.slice(0, 8)})`,
                  remoteStopSupported: false,
                  transport: "agentapi_connectrpc",
                  foregroundVisible: true,
                };
              }
            } catch {
              // Fall through to agentapi CLI new-conversation if direct ConnectRPC is rejected.
            }
          }
        }

        const args = ["new-conversation", `--title=${title || "MCP Agent Task"}`];
        if (model) args.push(`--model=${model}`);
        if (profile) args.push(`--profile=${profile}`);
        args.push(prompt);
        const { stdout, stderr } = await runAgentApi(args, 25_000);
        const combined = `${stdout}\n${stderr}`.trim();
        const match = combined.match(UUID_FIND_RE);
        const sessionId = match ? match[0] : "";
        if (!sessionId) {
          throw new Error(`Antigravity new-conversation did not return a conversation ID: ${combined.slice(0, 240)}`);
        }
        return {
          sessionId,
          status: "working",
          statusMessage: `Antigravity foreground conversation started (${sessionId.slice(0, 8)})`,
          remoteStopSupported: false,
          transport: "agentapi",
          foregroundVisible: true,
          initialOutput: combined,
        };
      };

      if (!headless && agentApiReady) {
        try {
          return await startProjectScopedForeground();
        } catch (err) {
          if (!agyCli) throw err;
        }
      }

      if (agyCli && taskId && store) {
        await guardMacAppQuarantine({ engine: "antigravity", bin: agyCli, checkQuarantine, allowCuaFallback: false });
        const targetCwd = cwd || process.cwd();
        const args = buildAgyArgs({ prompt, model, effort, profile, mode, cwd: targetCwd });
        const child = runSpawnCli({
          bin: agyCli,
          args,
          cwd: targetCwd,
          taskId,
          store,
          parseLine: parseAgyStreamLine,
        });
        return {
          pid: child.pid || null,
          status: "working",
          statusMessage: "Antigravity agy CLI task started",
          remoteStopSupported: true,
          transport: "agy_cli",
          foregroundVisible: false,
        };
      }

      if (!agentApiReady) {
        throw new Error("Antigravity desktop daemon is not running and agy CLI is unavailable.");
      }

      return await startProjectScopedForeground();
    },

    async inspect(task) {
      if (task.pid) {
        if (isPidAlive(task.pid)) {
          return { status: "working", statusMessage: "Antigravity agy CLI is running" };
        }
        const nowMs = getNow();
        const tail = task.sessionId ? readTranscriptTail(task.sessionId, 16, resolveBrainDir()) : { entries: [], mtimeMs: 0 };
        const inferred = inferAntigravityState(tail.entries || [], tail.mtimeMs || 0, nowMs);
        if (
          task.sessionId &&
          inferred.status === "completed" &&
          !isTranscriptStillAtBaseline(tail, inferred, task, nowMs, staleReplyWaitWindowMs)
        ) {
          return {
            status: "completed",
            pid: null,
            statusMessage: "Antigravity CLI turn completed",
            result: { summary: inferred.summary, sessionId: task.sessionId },
          };
        }
        return {
          status: "failed",
          pid: null,
          statusMessage: "Antigravity CLI process exited before completion",
          error: { code: -32000, message: "Antigravity CLI process is no longer running." },
        };
      }
      if (!task.sessionId) {
        return { status: task.status, statusMessage: task.statusMessage };
      }
      let metadataText = "";
      try {
        const { stdout } = await runAgentApi(["get-conversation-metadata", task.sessionId], 10_000);
        metadataText = stdout.trim();
      } catch {
        // Fallback purely to transcript if metadata call fails transiently.
      }
      const nowMs = getNow();
      const tail = readTranscriptTail(task.sessionId, 16, resolveBrainDir());
      const inferred = inferAntigravityState(tail.entries, tail.mtimeMs, nowMs);

      if (isTranscriptStillAtBaseline(tail, inferred, task, nowMs, staleReplyWaitWindowMs)) {
        return {
          status: "working",
          statusMessage: "Waiting for Antigravity session to start new turn",
        };
      }

      const runningHint = /"running"\s*:\s*true|STATUS_RUNNING|in_progress/i.test(metadataText);
      let status = inferred.status;
      if (runningHint && status === "completed") {
        status = "working";
      }

      if (status === "completed") {
        return {
          status: "completed",
          statusMessage: "Antigravity turn completed",
          result: {
            summary: inferred.summary,
            sessionId: task.sessionId,
          },
        };
      }
      if (status === "input_required") {
        return {
          status: "input_required",
          statusMessage: inferred.summary.slice(0, 200) || "Waiting for user input",
          inputRequests: inferred.inputRequests,
        };
      }
      return {
        status: "working",
        statusMessage: inferred.summary.slice(0, 200) || "Antigravity conversation is running",
      };
    },

    async pushMessage({
      targetId,
      title = "External Notification",
      message,
      cwd = "",
      model = "",
      effort = "",
      asUser = true,
      headless = false,
      taskId = null,
      store = null,
    }) {
      const cleanTargetId = String(targetId || "").trim();
      if (!cleanTargetId) {
        await winState.refresh();
        if (winState.get().detected && cuaClient) {
          return await pushViaCua({ engine: "antigravity", message, title, cuaClient });
        }
        throw createStructuredError("Antigravity pushMessage requires a full UUID conversation ID (got '<empty>').", {
          engine: "antigravity",
          issue: "invalid_session_id",
          nextStep:
            "Run agent_list (include_sessions=true) to retrieve the full sessionId UUID, or pass a unique ag:<shortId> prefix via agent_dispatch / agent_notify.",
        });
      }
      if (!isUuid(cleanTargetId)) {
        throw createStructuredError(
          `Antigravity pushMessage requires a full UUID conversation ID (got '${cleanTargetId}').`,
          {
            engine: "antigravity",
            issue: "invalid_session_id",
            nextStep:
              "Run agent_list (include_sessions=true) to retrieve the full sessionId UUID, or pass a unique ag:<shortId> prefix via agent_dispatch / agent_notify.",
          }
        );
      }

      const baseline = captureTranscriptBaseline(cleanTargetId, resolveBrainDir(), getNow());
      const agentApiReady = Boolean(findLsExe() && findActiveHub());
      const agyCli = findAgyCli();

      const sendViaAgentApi = async () => {
        const cleanTitle = title || "External Notification";
        const wantAsUser = asUser !== false;
        if (wantAsUser) {
          const asUserArgs = ["send-message", `--title=${cleanTitle}`, "--as-user"];
          if (model) asUserArgs.push(`--model=${model}`);
          asUserArgs.push(cleanTargetId, message);
          try {
            const { stdout, stderr } = await runAgentApi(asUserArgs, 20_000);
            return {
              delivered: true,
              transport: "agentapi",
              foregroundVisible: true,
              asUser: true,
              output: `${stdout}\n${stderr}`.trim().slice(0, 400),
              baseline,
            };
          } catch {
            // Older language_server or non-sidecar context may reject --as-user; retry without it.
          }
        }
        const { stdout, stderr } = await runAgentApi(
          ["send-message", `--title=${cleanTitle}`, cleanTargetId, message],
          20_000
        );
        return {
          delivered: true,
          transport: "agentapi",
          foregroundVisible: true,
          asUser: false,
          output: `${stdout}\n${stderr}`.trim().slice(0, 400),
          baseline,
        };
      };

      if (!headless && cleanTargetId && agentApiReady) {
        try {
          return await sendViaAgentApi();
        } catch (err) {
          if (err?.issue === ISSUE_CODES.QUARANTINED && !agyCli) {
            await winState.refresh();
            if (winState.get().detected) {
              return await pushViaCua({ engine: "antigravity", message, title, cuaClient });
            }
            throw err;
          }
          if (!agyCli) throw err;
        }
      }

      if (agyCli && cleanTargetId) {
        const guard = await guardMacAppQuarantine({
          engine: "antigravity",
          bin: agyCli,
          checkQuarantine,
          winState,
          cuaClient,
          message,
          title,
          allowCuaFallback: true,
        });
        if (guard.cuaResult) return guard.cuaResult;
        const payload = title ? `[${title}]\n${message}` : message;
        const args = buildAgyArgs({ prompt: payload, model, effort, conversationId: cleanTargetId });
        const child = runSpawnCli({
          bin: agyCli,
          args,
          cwd: cwd || process.cwd(),
          taskId: taskId && store ? taskId : null,
          store: taskId && store ? store : null,
          parseLine: parseAgyStreamLine,
        });
        if (child?.pid) {
          return {
            delivered: true,
            transport: "agy_cli",
            foregroundVisible: false,
            pid: child.pid,
            output: `Dispatched follow-up via agy CLI (pid=${child.pid})`,
            baseline,
          };
        }
        throw new Error("Antigravity agy CLI failed to spawn.");
      }

      return sendViaAgentApi();
    },

    async cancel(task, reason = "") {
      if (task.pid) {
        const killed = await killProcessTree(task.pid);
        return { processKilled: killed, remoteStopSupported: true };
      }
      if (task.sessionId && reason) {
        await runAgentApi(
          ["send-message", "--title=Task Cancelled", task.sessionId, `[Cancelled] ${reason}`],
          10_000
        ).catch(() => {});
      }
      return {
        processKilled: false,
        remoteStopSupported: false,
      };
    },
  };
}

async function execCliCommand(bin, args, { cwd, timeoutMs = 20_000, env } = {}) {
  const resolved = resolveCliInvocation(bin, args, childEnvironment(env));
  const { stdout, stderr } = await execFileAsync(resolved.bin, resolved.args, {
    cwd: cwd || process.cwd(),
    env: resolved.env,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    stdout: sanitizeSensitiveText(String(stdout || "")),
    stderr: sanitizeSensitiveText(String(stderr || "")),
  };
}

function spawnAsyncCli({ bin, args, cwd, env, taskId, store, parseLine, parseStderr = false, wholeDocument = false, onDone }) {
  const resolved = resolveCliInvocation(bin, args, childEnvironment(env));
  const child = spawn(resolved.bin, resolved.args, {
    cwd: cwd || process.cwd(),
    shell: false,
    detached: PLATFORM !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: resolved.env,
  });

  if (!taskId) {
    child.stdout?.resume();
    child.stderr?.resume();
    child.on("error", () => {});
    return child;
  }
  store.updateTask(taskId, { pid: child.pid || null, status: "working" });

  let stdoutBuf = "";
  let stderrBuf = "";
  const state = { sessionId: "", finalMessage: "", abortError: "" };
  let aborted = false;

  const checkAbort = () => {
    if (aborted || !state.abortError) return false;
    aborted = true;
    const msg = sanitizeSensitiveText(state.abortError).trim();
    const cur = store.getTask(taskId);
    if (cur && cur.status !== "cancelled") {
      store.updateTask(taskId, {
        status: "failed",
        statusMessage: msg,
        sessionId: state.sessionId || cur.sessionId,
        pid: null,
        error: { code: -32000, message: msg },
      });
    }
    try { child.kill(); } catch {}
    if (child.pid) {
      void killProcessTree(child.pid).catch(() => {});
    }
    return true;
  };

  const handleStdout = (text) => {
    if (aborted) return;
    stdoutBuf += text;
    if (wholeDocument) return;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (parseLine) parseLine(line, state, "stdout");
      if (checkAbort()) return;
    }
    if (state.sessionId) {
      const cur = store.getTask(taskId);
      if (cur && !cur.sessionId) {
        store.updateTask(taskId, { sessionId: state.sessionId });
      }
    }
  };

  const handleStderr = (text) => {
    if (aborted || !parseStderr || !parseLine) return;
    stderrBuf += text;
    const lines = stderrBuf.split(/\r?\n/);
    stderrBuf = lines.pop() ?? "";
    for (const line of lines) {
      parseLine(line, state, "stderr");
      if (checkAbort()) return;
    }
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", handleStdout);
  if (parseStderr && parseLine) {
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", handleStderr);
  } else {
    child.stderr?.resume();
  }

  child.once("error", (err) => {
    if (aborted) return;
    store.updateTask(taskId, {
      status: "failed",
      statusMessage: err.message,
      error: { code: -32000, message: err.message },
      pid: null,
    });
  });

  child.once("close", (code) => {
    if (!aborted && stdoutBuf.trim() && parseLine) {
      parseLine(stdoutBuf.trim(), state, "stdout");
    }
    if (!aborted && parseStderr && stderrBuf.trim() && parseLine) {
      parseLine(stderrBuf.trim(), state, "stderr");
    }
    if (checkAbort()) {
      if (onDone) onDone(code);
      return;
    }
    const latest = store.getTask(taskId);
    if (!latest || latest.status === "cancelled" || latest.status === "failed") {
      if (onDone) onDone(code);
      return;
    }
    if (code === 0) {
      const message = sanitizeSensitiveText(state.finalMessage || "").trim();
      if (message) store.appendTaskOutput(taskId, message);
      const summary = message.slice(-2000);
      store.updateTask(taskId, {
        status: "completed",
        statusMessage: "CLI agent completed",
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        result: {
          summary,
          exitCode: 0,
          sessionId: state.sessionId || latest.sessionId || undefined,
        },
      });
    } else {
      const errMsg = `CLI exited with code ${code ?? 1}`;
      store.updateTask(taskId, {
        status: "failed",
        statusMessage: errMsg,
        sessionId: state.sessionId || latest.sessionId,
        pid: null,
        error: { code: -32000, message: errMsg, data: { exitCode: code ?? 1 } },
      });
    }
    if (onDone) onDone(code);
  });

  return child;
}

export function createCodexAdapter({
  findBin: findBinOverride,
  execCli: execCliOverride,
  spawnCli: spawnCliOverride,
  probeQueue: probeQueueOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("codex", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveCodexBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["codex"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(
      ["codex"],
      [
        ...findBundledCodexCandidates({ home: effectiveHome, env: effectiveEnv }),
        path.join(effectiveHome, ".codex", "bin", PLATFORM === "win32" ? "codex.exe" : "codex"),
      ],
      { env: effectiveEnv, home: effectiveHome }
    );
  };
  const findBin = () => resolveCodexBin().path;
  const runExecCli = typeof execCliOverride === "function" ? execCliOverride : execCliCommand;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  let cachedQueueBin = "";
  let cachedQueueSupport = false;
  const detectQueueSupport = (bin) => {
    if (!bin) return false;
    if (cachedQueueBin === bin) return cachedQueueSupport;
    let supported = false;
    if (typeof probeQueueOverride === "function") {
      supported = Boolean(probeQueueOverride(bin));
    } else {
      try {
        const resolved = resolveCliInvocation(bin, ["queue", "--help"], childEnvironment(effectiveEnv));
        const out = execFileSync(resolved.bin, resolved.args, {
          encoding: "utf8",
          timeout: 2500,
          windowsHide: true,
          env: resolved.env,
          stdio: ["ignore", "pipe", "pipe"],
        });
        supported = /--thread/i.test(String(out || "")) && /--message/i.test(String(out || ""));
      } catch {
        supported = false;
      }
    }
    cachedQueueBin = bin;
    cachedQueueSupport = supported;
    return supported;
  };

  const parseCodexLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (obj.thread_id) state.sessionId = String(obj.thread_id);
      if (obj.item?.type === "agent_message" && obj.item?.text) {
        state.finalMessage = String(obj.item.text);
      } else if (typeof obj.message === "string") {
        state.finalMessage = obj.message;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "codex",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveCodexBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("codex", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(effectiveHome, ".codex");
      const cachedQueue = bin && cachedQueueBin === bin ? cachedQueueSupport : null;
      const queueReady = cachedQueue === null ? Boolean(bin) : cachedQueue;
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const codexAuth = bin ? inspectCodexAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && codexAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || windowDetected);
      const transport = cliReady
        ? queueReady
          ? "codex_queue"
          : "codex_exec_resume"
        : windowDetected
        ? "cua_ui"
        : bin
        ? queueReady
          ? "codex_queue"
          : "codex_exec_resume"
        : "none";
      const available = Boolean(cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "codex",
        available,
        installed: Boolean(bin || desktopExe || windowDetected),
        running: windowDetected,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning: windowDetected,
        supportsPush: available,
        foregroundPush: Boolean((cliReady && queueReady) || windowDetected),
        queueSupported: Boolean(cliReady && queueReady),
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: cliReady
          ? queueReady
            ? windowDetected
              ? "Codex CLI native thread queue ready (Desktop window also open)"
              : "Native thread queue via codex queue --resume (falls back to codex exec resume)"
            : "Background resume via codex exec resume"
          : windowDetected
          ? "Codex Desktop window open (CUA foreground available)"
          : desktopInstalled
          ? "Open Codex Desktop app (or install/login @openai/codex CLI)"
          : "Codex CLI not installed",
        executable: bin || desktopExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail:
          transport === "cua_ui"
            ? "Codex Desktop window ready (CUA UI)"
            : bin
            ? queueReady
              ? `Codex CLI detected with native queue (${path.basename(bin)})`
              : `Codex CLI detected (${path.basename(bin)})`
            : desktopExe
            ? "Codex Desktop installed (open window to enable CUA UI)"
            : "Codex CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        codexAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, effort = "", title = "", foreground = false, taskId, store }) {
      const bin = findBin();
      const cliAuthed = Boolean(bin && inspectCodexAuth({ home: effectiveHome, env: effectiveEnv }).loggedIn);
      if (foreground || !bin || !cliAuthed) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "codex", message: prompt, title, cwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "codex", bin, checkQuarantine, allowCuaFallback: false });
      const resolvedCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      if (resolvedCwd) ensureCodexProjectRegistered(resolvedCwd, effectiveHome, { env: effectiveEnv });
      const args = ["exec", "--json", "--skip-git-repo-check"];
      if (model) args.push("-m", model);
      const cleanEffort = normalizeEffortToken(effort);
      if (cleanEffort) args.push("-c", `model_reasoning_effort=${JSON.stringify(cleanEffort)}`);
      if (resolvedCwd) args.push("-C", resolvedCwd);
      args.push(prompt);
      const child = runSpawnCli({ bin, args, cwd: resolvedCwd || cwd, env: effectiveEnv, taskId, store, parseLine: parseCodexLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Codex CLI task started",
        remoteStopSupported: true,
        transport: "codex_exec",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, model = "", effort = "", foreground = false, taskId, store }) {
      const bin = findBin();
      const cliAuthed = Boolean(bin && inspectCodexAuth({ home: effectiveHome, env: effectiveEnv }).loggedIn);
      if (foreground || !bin || !targetId || !cliAuthed) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !targetId || !cliAuthed)) {
          return await pushViaCua({ engine: "codex", message, title, cwd, cuaClient });
        }
      }
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "codex",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;

      const cleanEffort = normalizeEffortToken(effort);
      if (detectQueueSupport(bin)) {
        const queueArgs = ["queue", "--thread", targetId, "--message", message, "--resume"];
        if (model) queueArgs.push("-c", `model=${JSON.stringify(model)}`);
        if (cleanEffort) queueArgs.push("-c", `model_reasoning_effort=${JSON.stringify(cleanEffort)}`);
        if (cwd) queueArgs.push("-C", cwd);
        try {
          const { stdout, stderr } = await runExecCli(bin, queueArgs, { cwd, timeoutMs: 15_000, env: effectiveEnv });
          const output = `${stdout}\n${stderr}`.trim().slice(0, 400);
          if (taskId && store) {
            store.updateTask(taskId, {
              status: "working",
              statusMessage: "Queued message to Codex thread",
              remoteStopSupported: false,
            });
          }
          return {
            delivered: true,
            transport: "codex_queue",
            foregroundVisible: true,
            queued: true,
            output: output || `Queued message for Codex thread ${targetId}`,
          };
        } catch {
          // Gracefully degrade to codex exec resume if queue fails or is unsupported.
        }
      }

      const args = ["exec", "resume", "--skip-git-repo-check"];
      if (model) args.push("-m", model);
      if (cleanEffort) args.push("-c", `model_reasoning_effort=${JSON.stringify(cleanEffort)}`);
      args.push(targetId, "--json", message);
      const child = runSpawnCli({ bin, args, cwd, env: effectiveEnv, taskId, store, parseLine: parseCodexLine });
      return {
        delivered: true,
        transport: "codex_exec_resume",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Codex process exited unexpectedly",
          error: { code: -32000, message: "Codex process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: Boolean(task.pid) };
    },
  };
}

export function createClaudeAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  cuaClient,
  inboxRoot,
  inboxWaitMs,
  env: envOverride,
  homeDir: homeDirOverride,
  authStatusFn,
  checkQuarantine,
} = {}) {
  const winState = createWindowProbeState("claude", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveClaudeBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["claude"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(
      ["claude"],
      findBundledClaudeCandidates({ home: effectiveHome, env: effectiveEnv }),
      { env: effectiveEnv, home: effectiveHome, allowEverything: true }
    );
  };
  const findBin = () => resolveClaudeBin().path;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const skipImplicitInboxScan =
    !inboxRoot &&
    !process.env.LOCALMCP_MESH_INBOX_ROOT &&
    (typeof findBinOverride === "function" || typeof spawnCliOverride === "function");
  const getArmedSessions = () => (skipImplicitInboxScan ? [] : listArmedEngineSessions("claude", { inboxRoot }));
  const getArmedSession = (sid) => (skipImplicitInboxScan ? null : readArmedEngineSession("claude", sid, { inboxRoot }));

  const checkClaudeErrorText = (rawText, state) => {
    const text = String(rawText || "").trim();
    if (!text) return;
    if (/connectors are disabled because\s+anthropic_api_key/i.test(text)) return;
    if (
      /not logged in|please run\s+[`'"]?claude login[`'"]?|invalid api key|invalid x-api-key|authentication_error|oauth token.*expired|unauthorized/i.test(
        text
      )
    ) {
      state.abortError = "Claude Code CLI 未登录或凭据无效，请先执行 claude login 或检查 ANTHROPIC_API_KEY。";
      return;
    }
    if (/\b429\b|rate[ _-]?limit|too many requests|overloaded_error/i.test(text)) {
      state.rateLimitCount = (state.rateLimitCount || 0) + 1;
      if (state.rateLimitCount >= 3) {
        state.abortError = "Claude Code CLI 触发上游限流（429），已快速中止。";
      }
    }
  };

  const parseClaudeLine = (line, state) => {
    const trimmed = String(line || "").trim();
    if (!trimmed) return;
    if (trimmed.startsWith("{")) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj.session_id) state.sessionId = String(obj.session_id);
        if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
          const textParts = obj.message.content
            .filter((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim())
            .map((b) => b.text);
          if (textParts.length) {
            state.finalMessage = textParts.join("\n");
          }
        }
        if (obj.type === "result") {
          if (typeof obj.result === "string") {
            state.finalMessage = obj.result;
          }
          if (obj.is_error === true) {
            checkClaudeErrorText(obj.result || obj.error || obj.message || "", state);
          }
        } else if (obj.type === "error" || obj.error) {
          const errMsg =
            typeof obj.error === "string"
              ? obj.error
              : obj.error?.message || obj.message || JSON.stringify(obj.error || obj);
          checkClaudeErrorText(errMsg, state);
        }
        return;
      } catch {
        // Non-JSON line.
      }
    }
    checkClaudeErrorText(trimmed, state);
  };

  return {
    name: "claude",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveClaudeBin();
      const bin = binRes.path;
      const desktopExe = typeof findBinOverride === "function" ? "" : findBundledAppExecutable("claude", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(effectiveHome, ".claude");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const armed = getArmedSessions();
      const inboxArmed = armed.length > 0;
      const claudeAuth = bin
        ? inspectClaudeAuth({
            bin,
            home: effectiveHome,
            env: effectiveEnv,
            authStatusFn,
            skipLiveAuthCommand: typeof authStatusFn !== "function",
          })
        : undefined;
      const cliReady = Boolean(bin && claudeAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || windowDetected);
      const available = Boolean(inboxArmed || bin || windowDetected);
      const transport = inboxArmed
        ? "claude_inbox"
        : cliReady
        ? "claude_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "claude_cli"
        : "none";
      const baseProbe = {
        engine: "claude",
        available,
        installed: Boolean(inboxArmed || bin || desktopExe || windowDetected),
        running: inboxArmed || windowDetected,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning: windowDetected,
        supportsPush: available,
        foregroundPush: inboxArmed || windowDetected,
        queueSupported: inboxArmed,
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        armedSessions: armed.map((s) => s.session),
        inboxRoot: resolveEngineInboxRoot("claude", inboxRoot),
        foregroundHint: inboxArmed
          ? `Claude Code live inbox armed (${armed.length} session${armed.length > 1 ? "s" : ""}, native wakeup & queue ready)`
          : cliReady
          ? windowDetected
            ? "Claude Code CLI ready (Desktop window also open; pass foreground=true for CUA)"
            : "Background resume via claude --resume (or arm mesh-inbox-watch.mjs --engine claude for live wakeup)"
          : windowDetected
          ? "Claude Desktop window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open Claude Desktop app (or install/login Claude Code CLI)"
          : "Claude Code CLI not installed",
        executable: bin || desktopExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: inboxArmed
          ? `Claude Code live inbox active (${armed.length} armed session${armed.length > 1 ? "s" : ""})`
          : cliReady
          ? `Claude Code CLI ready (${path.basename(bin)})`
          : transport === "cua_ui"
          ? "Claude Desktop window ready (CUA UI)"
          : bin
          ? `Claude Code CLI detected (${path.basename(bin)})`
          : desktopExe
          ? "Claude Desktop installed (open window or install Claude Code CLI)"
          : "Claude Code CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        claudeAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, effort = "", title = "", foreground = false, taskId, store }) {
      const bin = findBin();
      const normalizedCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const cliAuthed = Boolean(
        bin &&
          inspectClaudeAuth({
            bin,
            home: effectiveHome,
            env: effectiveEnv,
            authStatusFn,
            skipLiveAuthCommand: typeof authStatusFn !== "function",
          }).loggedIn
      );
      if (foreground || !bin || !cliAuthed) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "claude", message: prompt, title, cwd: normalizedCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "claude", bin, checkQuarantine, allowCuaFallback: false });
      if (normalizedCwd) ensureClaudeProjectRegistered(normalizedCwd, effectiveHome);
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      if (model) args.push("--model", model);
      const cleanEffort = normalizeEffortToken(effort);
      if (cleanEffort) args.push("--effort", cleanEffort);
      const child = runSpawnCli({ bin, args, cwd: normalizedCwd || cwd, taskId, store, parseLine: parseClaudeLine, parseStderr: true });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Claude Code CLI task started",
        remoteStopSupported: true,
        transport: "claude_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, model = "", effort = "", fromAgent = "local-mcp", foreground = false, taskId, store }) {
      // L1: Claude Code live inbox wakeup (when target session has armed mesh-inbox-watch.mjs --engine claude)
      let armedTarget = targetId ? getArmedSession(targetId) : null;
      if (!armedTarget && !targetId) {
        const armedList = getArmedSessions();
        if (armedList.length > 0) {
          const normCwd = cwd ? path.resolve(cwd).toLowerCase() : "";
          armedTarget =
            (normCwd && armedList.find((s) => s.workspace && path.resolve(s.workspace).toLowerCase() === normCwd)) ||
            armedList[0];
        }
      }
      if (armedTarget) {
        const res = await deliverEngineInboxMessage("claude", {
          sessionId: armedTarget.session,
          from: fromAgent || "local-mcp",
          title: title || "Agent Notification",
          body: message,
          inboxRoot,
          waitMs: Number.isFinite(Number(inboxWaitMs)) ? Number(inboxWaitMs) : 12_000,
        });
        if (res.ok) {
          return {
            delivered: true,
            transport: "claude_inbox",
            foregroundVisible: true,
            queueSupported: true,
            sessionId: res.sessionId,
            messageId: res.id,
            deliveryStatus: res.status,
            watcherPid: res.watcherPid,
            output:
              res.status === "delivered"
                ? `Delivered to live Claude Code session ${res.sessionId} via claude_inbox (watcher PID ${res.watcherPid} woken).`
                : `Queued for live Claude Code session ${res.sessionId} via claude_inbox (watcher PID ${res.watcherPid}).`,
          };
        }
      }

      const bin = findBin();
      const cliAuthed = Boolean(
        bin &&
          inspectClaudeAuth({
            bin,
            home: effectiveHome,
            env: effectiveEnv,
            authStatusFn,
            skipLiveAuthCommand: typeof authStatusFn !== "function",
          }).loggedIn
      );
      if (foreground || !bin || !cliAuthed || !targetId) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !cliAuthed || !targetId)) {
          return await pushViaCua({ engine: "claude", message, title, cuaClient });
        }
      }
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "claude",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["-p", message, "--resume", targetId, "--output-format", "stream-json", "--verbose"];
      if (model) args.push("--model", model);
      const cleanEffort = normalizeEffortToken(effort);
      if (cleanEffort) args.push("--effort", cleanEffort);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine, parseStderr: true });
      return {
        delivered: true,
        transport: "claude_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Claude Code process exited unexpectedly",
          error: { code: -32000, message: "Claude Code process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createGeminiCliAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("gemini", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveGeminiBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["gemini"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(["gemini"], [], { env: effectiveEnv, home: effectiveHome });
  };
  const findBin = () => resolveGeminiBin().path;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const parseGeminiLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (typeof obj.response === "string") state.finalMessage = obj.response;
      if (obj.session_id) state.sessionId = String(obj.session_id);
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "gemini",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveGeminiBin();
      const bin = binRes.path;
      const dataDir = path.join(effectiveHome, ".gemini");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const browserWindowDetected = Boolean(windowDetected && win.isBrowser);
      const desktopRunning = Boolean(windowDetected && !win.isBrowser);
      const desktopInstalled = desktopRunning;
      const geminiAuth = bin ? inspectGeminiAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && geminiAuth?.loggedIn);
      const transport = cliReady
        ? "gemini_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "gemini_cli"
        : "none";
      const available = Boolean(cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "gemini",
        available,
        installed: Boolean(bin || desktopInstalled),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        browserWindowDetected,
        supportsPush: available,
        foregroundPush: windowDetected,
        queueSupported: false,
        bundledBin: Boolean(bin),
        windowDetected,
        transport,
        foregroundHint: cliReady
          ? "Background resume via gemini --resume"
          : browserWindowDetected
          ? "Gemini browser tab open (CUA foreground push only; @google/gemini-cli not installed)"
          : desktopRunning
          ? "Gemini window ready (CUA UI)"
          : "Gemini CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail:
          transport === "cua_ui"
            ? browserWindowDetected
              ? "Gemini browser tab open (CUA UI; Gemini CLI not installed)"
              : "Gemini window ready (CUA UI)"
            : bin
            ? `Gemini CLI detected (${path.basename(bin)})`
            : "Gemini CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        geminiAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, foreground = false, title = "", taskId, store }) {
      const bin = findBin();
      const normalizedCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      if (foreground || !bin) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "gemini", message: prompt, title, cwd: normalizedCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("Gemini CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "gemini", bin, checkQuarantine, allowCuaFallback: false });
      const args = ["-p", prompt, "--output-format", "json"];
      if (model) args.push("-m", model);
      const child = runSpawnCli({ bin, args, cwd: normalizedCwd || cwd, taskId, store, parseLine: parseGeminiLine, wholeDocument: true });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Gemini CLI task started",
        remoteStopSupported: true,
        transport: "gemini_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Gemini CLI is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "gemini",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["--resume", targetId, "-p", message, "--output-format", "json"];
      if (model) args.push("-m", model);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseGeminiLine, wholeDocument: true });
      return {
        delivered: true,
        transport: "gemini_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "Gemini CLI process exited unexpectedly",
          error: { code: -32000, message: "Gemini CLI process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createOpenCodeAdapter({
  findBin: findBinOverride,
  fetchImpl: fetchOverride,
  spawnCli: spawnCliOverride,
  serverUrls: serverUrlsOverride,
  probeServer: probeServerOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("opencode", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveOpenCodeBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["opencode"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    const extra = [
      path.join(effectiveHome, ".opencode", "bin", PLATFORM === "win32" ? "opencode.exe" : "opencode"),
      ...(PLATFORM === "darwin" ? ["/Applications/OpenCode.app/Contents/Resources/bin/opencode"] : []),
    ];
    return resolveExecutableWithOrigin(["opencode"], extra, { env: effectiveEnv, home: effectiveHome });
  };
  const findBin = () => resolveOpenCodeBin().path;
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  const candidateUrls = () => {
    if (Array.isArray(serverUrlsOverride)) return serverUrlsOverride.filter(Boolean);
    const envUrl = String(effectiveEnv.OPENCODE_SERVER_URL || effectiveEnv.OPENCODE_URL || "").trim();
    const list = [];
    if (envUrl) list.push(envUrl.replace(/\/+$/, ""));
    list.push("http://127.0.0.1:4096", "http://127.0.0.1:4097");
    return Array.from(new Set(list));
  };

  let cachedServerUrl = "";
  let cachedServerAt = 0;

  const probeServerUrl = async ({ force = false } = {}) => {
    if (typeof probeServerOverride === "function") {
      const url = await probeServerOverride();
      cachedServerUrl = url ? String(url).replace(/\/+$/, "") : "";
      cachedServerAt = Date.now();
      return cachedServerUrl;
    }
    const now = Date.now();
    if (!force && now - cachedServerAt < 5000) return cachedServerUrl;
    for (const base of candidateUrls()) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 700);
      try {
        const res = await runFetch(`${base}/session`, {
          method: "GET",
          signal: controller.signal,
          headers: { accept: "application/json" },
        });
        if (res.ok) {
          cachedServerUrl = base;
          cachedServerAt = Date.now();
          return cachedServerUrl;
        }
      } catch {
        // Not listening or unreachable.
      } finally {
        clearTimeout(timer);
      }
    }
    cachedServerUrl = "";
    cachedServerAt = Date.now();
    return "";
  };

  const parseOpenCodeLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      const sid = obj.sessionID || obj.sessionId || obj.session_id || obj.id;
      if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
      if (typeof obj.text === "string" && obj.text) {
        state.finalMessage = obj.text;
      } else if (typeof obj.part?.text === "string" && obj.part.text) {
        state.finalMessage = `${state.finalMessage || ""}${obj.part.text}`;
      } else if (typeof obj.result === "string" && obj.result) {
        state.finalMessage = obj.result;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "opencode",
    supportsPush: true,
    async refreshProbe(opts = {}) {
      await Promise.all([probeServerUrl({ force: true }), winState.refresh(opts)]);
    },
    probe() {
      const binRes = resolveOpenCodeBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("opencode", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(effectiveHome, ".local", "share", "opencode");
      const envUrl = String(effectiveEnv.OPENCODE_SERVER_URL || effectiveEnv.OPENCODE_URL || "").trim().replace(/\/+$/, "");
      const activeUrl = cachedServerUrl || (cachedServerAt === 0 ? envUrl : "");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const opencodeAuth = !activeUrl && bin ? inspectOpenCodeAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && opencodeAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || activeUrl || windowDetected);
      const desktopRunning = Boolean(activeUrl || windowDetected);
      const transport = activeUrl
        ? "opencode_http"
        : cliReady
        ? "opencode_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "opencode_cli"
        : "none";
      const available = Boolean(activeUrl || cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "opencode",
        available,
        installed: Boolean(bin || desktopExe || activeUrl || windowDetected),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        supportsPush: available,
        foregroundPush: desktopRunning,
        queueSupported: Boolean(activeUrl),
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: activeUrl
          ? `Live foreground push via OpenCode HTTP server (${activeUrl})`
          : cliReady
          ? "Background execution via opencode run (start opencode serve/web for live foreground push)"
          : windowDetected
          ? "OpenCode Desktop window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open OpenCode Desktop app (or install/login opencode-ai CLI)"
          : "OpenCode not installed",
        executable: bin || desktopExe || activeUrl || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: activeUrl
          ? `OpenCode server active at ${activeUrl}`
          : transport === "cua_ui"
          ? "OpenCode Desktop window ready (CUA UI)"
          : bin
          ? `OpenCode CLI detected (${path.basename(bin)})`
          : desktopExe
          ? "OpenCode Desktop installed (open window or install opencode CLI)"
          : "OpenCode not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        opencodeAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async registerWorkspace(projectDir) {
      const targetCwd = projectDir ? path.resolve(projectDir) : "";
      if (!targetCwd) return null;
      const server = await probeDshServer();
      if (!server) return null;
      const wsListRes = await callDshRpc(server, "workspace/list", { _request: {} }, runFetch).catch(() => null);
      const remoteWorkspaces = Array.isArray(wsListRes?.items)
        ? wsListRes.items
        : Array.isArray(wsListRes?.workspaces)
        ? wsListRes.workspaces
        : [];
      let workspaceId = findMatchingDshWorkspaceId(targetCwd, {
        dshHome: resolvedDshHome,
        remoteWorkspaces,
      });
      if (workspaceId) {
        return { ok: true, alreadyPresent: true, updated: false, workspaceId };
      }
      const wsRes = await callDshRpc(server, "workspace/create", { request: { path: targetCwd } }, runFetch).catch(() => null);
      workspaceId = String(wsRes?.workspace?.workspaceId || "").trim();
      return workspaceId ? { ok: true, alreadyPresent: false, updated: true, workspaceId } : null;
    },
    async dispatch({ prompt, cwd, model = "", title = "", foreground = false, taskId, store }) {
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const activeUrl = await probeServerUrl();
      const ocModelObj =
        model && model.includes("/")
          ? { providerID: model.split("/")[0], modelID: model.split("/").slice(1).join("/") }
          : undefined;
      if (!foreground && activeUrl) {
        try {
          const dirQuery = targetCwd ? `?directory=${encodeURIComponent(targetCwd)}` : "";
          const ocHeaders = {
            "content-type": "application/json",
            accept: "application/json",
            ...(targetCwd ? { "x-opencode-directory": targetCwd } : {}),
          };
          const createBody = {
            ...(title ? { title } : {}),
            ...(targetCwd ? { directory: targetCwd } : {}),
          };
          const createRes = await runFetch(`${activeUrl}/session${dirQuery}`, {
            method: "POST",
            headers: ocHeaders,
            body: JSON.stringify(createBody),
          });
          if (createRes.ok) {
            const created = await createRes.json().catch(() => ({}));
            const sessionId = String(created?.id || created?.sessionID || "").trim();
            if (sessionId) {
              const msgRes = await runFetch(`${activeUrl}/session/${encodeURIComponent(sessionId)}/message${dirQuery}`, {
                method: "POST",
                headers: ocHeaders,
                body: JSON.stringify({
                  parts: [{ type: "text", text: prompt }],
                  ...(ocModelObj ? { model: ocModelObj } : {}),
                }),
              });
              if (msgRes.ok) {
                return {
                  sessionId,
                  status: "working",
                  statusMessage: `OpenCode foreground session started (${sessionId.slice(0, 8)})`,
                  remoteStopSupported: false,
                  transport: "opencode_http",
                  foregroundVisible: true,
                };
              }
            }
          }
        } catch {
          // Fall back to opencode run CLI.
        }
      }

      const bin = findBin();
      if (foreground || !bin) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "opencode", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
        if (!bin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      }
      await guardMacAppQuarantine({ engine: "opencode", bin, checkQuarantine, allowCuaFallback: false });
      const args = ["run", "--format", "json"];
      if (model) args.push("-m", model);
      args.push(prompt);
      const child = runSpawnCli({ bin, args, cwd: targetCwd || cwd, taskId, store, parseLine: parseOpenCodeLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "OpenCode CLI task started",
        remoteStopSupported: true,
        transport: "opencode_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, model = "", taskId, store }) {
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const activeUrl = await probeServerUrl();
      const ocModelObj =
        model && model.includes("/")
          ? { providerID: model.split("/")[0], modelID: model.split("/").slice(1).join("/") }
          : undefined;
      if (activeUrl && targetId) {
        try {
          const ocHeaders = {
            "content-type": "application/json",
            accept: "application/json",
            ...(targetCwd ? { "x-opencode-directory": targetCwd } : {}),
          };
          const res = await runFetch(`${activeUrl}/session/${encodeURIComponent(targetId)}/message`, {
            method: "POST",
            headers: ocHeaders,
            body: JSON.stringify({
              parts: [{ type: "text", text: message }],
              ...(ocModelObj ? { model: ocModelObj } : {}),
            }),
          });
          if (res.ok) {
            const text = sanitizeSensitiveText(await res.text().catch(() => "")).slice(0, 400);
            if (taskId && store) {
              store.updateTask(taskId, {
                status: "working",
                statusMessage: "Delivered to active OpenCode server session",
                remoteStopSupported: false,
              });
            }
            return {
              delivered: true,
              transport: "opencode_http",
              foregroundVisible: true,
              output: text || `Delivered to OpenCode session ${targetId}`,
            };
          }
        } catch {
          // Fall back to opencode run --session CLI.
        }
      }

      const bin = findBin();
      if (!bin || !targetId) {
        await winState.refresh();
        if (winState.get().detected) {
          return await pushViaCua({ engine: "opencode", message, cwd: targetCwd, cuaClient });
        }
        if (!bin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      }
      const guard = await guardMacAppQuarantine({
        engine: "opencode",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["run", "--session", targetId, "--format", "json"];
      if (model) args.push("-m", model);
      args.push(message);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseOpenCodeLine });
      return {
        delivered: true,
        transport: "opencode_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "OpenCode process exited unexpectedly",
          error: { code: -32000, message: "OpenCode process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: Boolean(task.pid) };
    },
  };
}

function encodeBase64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function decodeBase64Url(value) {
  const str = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]*$/.test(str) || str.length % 4 === 1) return null;
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const decoded = Buffer.from(str.replaceAll("-", "+").replaceAll("_", "/") + pad, "base64");
  return encodeBase64Url(decoded) === str ? decoded : null;
}

function resolveDshHome(dshHomeOverride, { env = process.env, home = os.homedir() } = {}) {
  return String(dshHomeOverride || env?.DSH_HOME || path.join(home, ".dsh")).trim();
}

export function readDshBrowserSessionSecret(dshHomeOverride) {
  const credPath = path.join(resolveDshHome(dshHomeOverride), ".credentials.yaml");
  if (!existsSync(credPath)) return null;
  try {
    const raw = readFileSync(credPath, "utf8");
    const marker = "client-connection/browser-session";
    const idx = raw.indexOf(marker);
    if (idx === -1) return null;
    const block = raw.slice(idx, idx + 500);
    const lines = block.split(/\r?\n/);
    let inPayload = false;
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s{2}[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\s*:/.test(line) || /^[A-Za-z0-9_.-]+\s*:/.test(line)) {
        break;
      }
      if (/^\s+payload\s*:/.test(line)) {
        inPayload = true;
        continue;
      }
      if (inPayload || /^\s+secret\s*:/.test(line)) {
        const m = line.match(/^\s+secret\s*:\s*["']?([A-Za-z0-9_-]{32,})["']?\s*(?:#.*)?$/);
        if (m) {
          const decoded = decodeBase64Url(m[1]);
          if (decoded && decoded.byteLength === 32) return decoded;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function mintDshAuthCookie(authority, secretBuf, nowMs = Date.now()) {
  if (!authority || !Buffer.isBuffer(secretBuf) || secretBuf.byteLength !== 32) return "";
  const cookieName = `dsh-auth-${encodeBase64Url(createHash("sha256").update(authority).digest())}`;
  const issuedAt = Math.max(0, Math.floor(nowMs) - 1000);
  const expiresAt = issuedAt + 3600_000;
  const body = encodeBase64Url(
    Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt }), "utf8")
  );
  const sig = encodeBase64Url(createHmac("sha256", secretBuf).update(body).digest());
  return `${cookieName}=v1.${body}.${sig}`;
}

function discoverDshLoopbackUrls() {
  const urls = [];
  try {
    if (PLATFORM === "win32") {
      const taskOut = execFileSync(
        "tasklist",
        ["/fi", "imagename eq DeepSeek Harness.exe", "/fo", "csv", "/nh"],
        { encoding: "utf8", timeout: 2000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
      );
      const pids = new Set();
      for (const line of String(taskOut || "").split(/\r?\n/)) {
        const m = line.match(/^"[^"]+","(\d+)"/);
        if (m) pids.add(m[1]);
      }
      if (pids.size === 0) return [];
      const netOut = execFileSync("netstat", ["-ano", "-p", "tcp"], {
        encoding: "utf8",
        timeout: 2000,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(netOut || "").split(/\r?\n/)) {
        const m = line.trim().match(/^TCP\s+(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]):(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i);
        if (m && pids.has(m[3])) {
          urls.push(`http://127.0.0.1:${m[2]}`);
        }
      }
    } else {
      const lsofOut = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], {
        encoding: "utf8",
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of String(lsofOut || "").split(/\r?\n/)) {
        if (!/deepseek|dsh/i.test(line)) continue;
        const m = line.match(/(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)\s+\(LISTEN\)/i);
        if (m) {
          urls.push(`http://127.0.0.1:${m[1]}`);
        }
      }
    }
  } catch {
    return [];
  }
  return Array.from(new Set(urls));
}

function findDshSessionCanonicalId(targetId, dshHome, liveItems = []) {
  const clean = String(targetId || "").trim();
  if (!clean) return "";
  if (Array.isArray(liveItems) && liveItems.length > 0) {
    const matched = liveItems.find(
      (item) =>
        item?.sessionId === clean ||
        item?.sessionId === `session-${clean}` ||
        `session-${item?.sessionId}` === clean
    );
    if (matched?.sessionId) return String(matched.sessionId);
  }
  if (clean.startsWith("session-")) return clean;
  const sessRoot = path.join(resolveDshHome(dshHome), "sessions");
  if (!existsSync(sessRoot)) return clean;
  try {
    for (const wsSlug of readdirSync(sessRoot)) {
      const wsDir = path.join(sessRoot, wsSlug);
      if (existsSync(path.join(wsDir, clean, "session.v4.jsonl.zstd"))) {
        return clean;
      }
      const prefixed = `session-${clean}`;
      if (existsSync(path.join(wsDir, prefixed, "session.v4.jsonl.zstd"))) {
        return prefixed;
      }
    }
  } catch {
    // Ignore filesystem scan errors.
  }
  return clean;
}

async function callDshRpc(server, method, args, runFetch, { timeoutMs = 8000 } = {}) {
  const cookie =
    server.cookie || (server.secret ? mintDshAuthCookie(server.authority, server.secret) : "");
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    host: server.authority,
    ...(cookie ? { cookie } : {}),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await runFetch(`${server.baseUrl}/api/${method}`, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        type: "client-request",
        rpcId: randomUUID(),
        method,
        payload: { args },
      }),
    });
    if (!res.ok) {
      throw new Error(`DSH HTTP RPC ${method} returned HTTP ${res.status}`);
    }
    const json = await res.json().catch(() => null);
    if (!json || json.type !== "server-response" || !json.result) {
      throw new Error(`DSH HTTP RPC ${method} returned invalid envelope`);
    }
    if (!json.result.ok) {
      const code = json.result.error?.code || "dsh/rpc-error";
      const msg = json.result.error?.message || "DSH RPC failed";
      throw new Error(`${code}: ${msg}`);
    }
    return json.result.value;
  } finally {
    clearTimeout(timer);
  }
}

export function createDshAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  fetchImpl: fetchOverride,
  probeServer: probeServerOverride,
  serverUrls: serverUrlsOverride,
  dshHome: dshHomeOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("dsh", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveDshBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["dsh"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(
      ["dsh"],
      findBundledDshCandidates({ home: effectiveHome, env: effectiveEnv }),
      { env: effectiveEnv, home: effectiveHome }
    );
  };
  const findBin = () => resolveDshBin().path;
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const resolvedDshHome = resolveDshHome(dshHomeOverride, { env: effectiveEnv, home: effectiveHome });
  const skipImplicitHostScan =
    typeof spawnCliOverride === "function" &&
    typeof fetchOverride !== "function" &&
    typeof probeServerOverride !== "function" &&
    !Array.isArray(serverUrlsOverride);

  let cachedServer = null;
  let cachedServerAt = 0;

  const buildServerDescriptor = async (entry) => {
    const raw = typeof entry === "string" ? entry.trim() : String(entry?.url || entry?.baseUrl || "").trim();
    if (!raw) return null;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    const baseUrl = `${parsed.protocol}//${parsed.host}`;
    const authority = parsed.host;
    let cookie = typeof entry === "object" && entry?.cookie ? String(entry.cookie) : "";
    const secret =
      typeof entry === "object" && Buffer.isBuffer(entry?.secret)
        ? entry.secret
        : readDshBrowserSessionSecret(resolvedDshHome);
    if (!cookie && parsed.searchParams.has("token")) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 800);
      try {
        const authRes = await runFetch(parsed.href, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: { host: authority },
        });
        const setCookie = authRes.headers?.get?.("set-cookie") || "";
        const m = setCookie.match(/(dsh-auth-[A-Za-z0-9_-]+=[^;\s]+)/);
        if (m) cookie = m[1];
      } catch {
        // Fall back to HMAC secret if token exchange fails.
      } finally {
        clearTimeout(timer);
      }
    }
    return { baseUrl, authority, secret, cookie };
  };

  const probeDshServer = async ({ force = false } = {}) => {
    if (typeof probeServerOverride === "function") {
      const res = await probeServerOverride();
      cachedServer = res ? await buildServerDescriptor(res) : null;
      cachedServerAt = Date.now();
      return cachedServer;
    }
    if (skipImplicitHostScan) {
      cachedServer = null;
      cachedServerAt = Date.now();
      return null;
    }
    const now = Date.now();
    if (!force && now - cachedServerAt < 5000) return cachedServer;

    const candidates = [];
    if (Array.isArray(serverUrlsOverride)) {
      candidates.push(...serverUrlsOverride.filter(Boolean));
    } else {
      const envUrl = String(process.env.DSH_WEB_URL || process.env.DSH_SERVER_URL || "").trim();
      if (envUrl) candidates.push(envUrl);
      candidates.push(...discoverDshLoopbackUrls());
    }

    for (const candidate of candidates) {
      const desc = await buildServerDescriptor(candidate);
      if (!desc) continue;
      if (!desc.cookie && !desc.secret && !Array.isArray(serverUrlsOverride) && typeof fetchOverride !== "function") {
        continue;
      }
      try {
        await callDshRpc(desc, "session/list", { _request: {} }, runFetch, { timeoutMs: 800 });
        cachedServer = desc;
        cachedServerAt = Date.now();
        return cachedServer;
      } catch {
        // Not a live/authenticated DSH RPC endpoint.
      }
    }

    cachedServer = null;
    cachedServerAt = Date.now();
    return null;
  };

  const parseDshLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      const sid = obj.session_id || obj.sessionId || obj.id;
      if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
      if (typeof obj.result === "string" && obj.result) {
        state.finalMessage = obj.result;
      } else if (typeof obj.content === "string" && obj.content) {
        state.finalMessage = obj.content;
      } else if (typeof obj.text === "string" && obj.text) {
        state.finalMessage = obj.text;
      } else if (typeof obj.message === "string" && obj.message) {
        state.finalMessage = obj.message;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "dsh",
    supportsPush: true,
    async refreshProbe(opts) {
      await Promise.all([probeDshServer({ force: true }), winState.refresh(opts)]);
    },
    probe() {
      const binRes = resolveDshBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("dsh", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(resolvedDshHome, "sessions");
      const envUrl = skipImplicitHostScan
        ? ""
        : String(effectiveEnv.DSH_WEB_URL || effectiveEnv.DSH_SERVER_URL || "").trim();
      const activeUrl = cachedServer?.baseUrl || (cachedServerAt === 0 && envUrl ? envUrl.replace(/\/.*$/, "") : "");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const dshAuth = !activeUrl && bin ? inspectDshAuth({ home: effectiveHome, env: effectiveEnv, dshHome: resolvedDshHome }) : undefined;
      const cliReady = Boolean(bin && dshAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || activeUrl || windowDetected);
      const desktopRunning = Boolean(activeUrl || windowDetected);
      const transport = activeUrl
        ? "dsh_http"
        : cliReady
        ? "dsh_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "dsh_cli"
        : "none";
      const available = Boolean(activeUrl || cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "dsh",
        available,
        installed: Boolean(activeUrl || bin || desktopExe || windowDetected),
        running: desktopRunning,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning,
        supportsPush: available,
        foregroundPush: desktopRunning,
        queueSupported: Boolean(activeUrl),
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: activeUrl
          ? `Live foreground push & queue via DSH HTTP RPC (${activeUrl})`
          : cliReady
          ? "Headless CLI resume via dsh --profile headless --session-id (open DeepSeek Harness for live foreground push)"
          : windowDetected
          ? "DeepSeek Harness window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open DeepSeek Harness Desktop app"
          : "DSH CLI not installed",
        executable: bin || desktopExe || activeUrl || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: activeUrl
          ? `DSH HTTP RPC active at ${activeUrl}`
          : transport === "cua_ui"
          ? "DeepSeek Harness window ready (CUA UI)"
          : bin
          ? `DSH CLI detected (${path.basename(bin)})`
          : desktopExe
          ? "DeepSeek Harness Desktop installed (open window to enable HTTP RPC / CUA UI)"
          : "DSH CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        dshHome: resolvedDshHome,
        dshAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async registerWorkspace(projectDir) {
      const targetCwd = projectDir ? path.resolve(projectDir) : "";
      if (!targetCwd) return null;
      const server = await probeDshServer();
      if (!server) return null;
      const wsListRes = await callDshRpc(server, "workspace/list", { _request: {} }, runFetch).catch(() => null);
      const remoteWorkspaces = Array.isArray(wsListRes?.items)
        ? wsListRes.items
        : Array.isArray(wsListRes?.workspaces)
        ? wsListRes.workspaces
        : [];
      let workspaceId = findMatchingDshWorkspaceId(targetCwd, {
        dshHome: resolvedDshHome,
        remoteWorkspaces,
      });
      if (workspaceId) {
        return { ok: true, alreadyPresent: true, updated: false, workspaceId };
      }
      const wsRes = await callDshRpc(server, "workspace/create", { request: { path: targetCwd } }, runFetch).catch(() => null);
      workspaceId = String(wsRes?.workspace?.workspaceId || "").trim();
      return workspaceId ? { ok: true, alreadyPresent: false, updated: true, workspaceId } : null;
    },
    async dispatch({ prompt, cwd, title = "", foreground = false, taskId, store }) {
      const targetCwd = cwd ? path.resolve(cwd) : "";
      const server = await probeDshServer();
      if (server) {
        try {
          let workspaceId = "";
          if (targetCwd) {
            const wsListRes = await callDshRpc(server, "workspace/list", { _request: {} }, runFetch).catch(() => null);
            const remoteWorkspaces = Array.isArray(wsListRes?.items)
              ? wsListRes.items
              : Array.isArray(wsListRes?.workspaces)
              ? wsListRes.workspaces
              : [];
            workspaceId = findMatchingDshWorkspaceId(targetCwd, {
              dshHome: resolvedDshHome,
              remoteWorkspaces,
            });
            if (!workspaceId) {
              const wsRes = await callDshRpc(
                server,
                "workspace/create",
                { request: { path: targetCwd } },
                runFetch
              ).catch(() => null);
              workspaceId = String(wsRes?.workspace?.workspaceId || "").trim();
            }
          }
          const createReq = workspaceId ? { workspaceId } : targetCwd ? { cwd: targetCwd } : {};
          const created = await callDshRpc(
            server,
            "session/create",
            { request: createReq },
            runFetch
          );
          const sessionId = String(created?.sessionId || "").trim();
          if (sessionId) {
            await callDshRpc(
              server,
              "session/prompt",
              {
                request: {
                  requestId: randomUUID(),
                  sessionId,
                  mode: "queue",
                  content: [{ type: "text", text: prompt }],
                  clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                },
              },
              runFetch
            );
            return {
              sessionId,
              status: "working",
              statusMessage: `DSH foreground session started (${sessionId.slice(0, 16)})`,
              remoteStopSupported: true,
              transport: "dsh_http",
              foregroundVisible: true,
            };
          }
        } catch {
          // Fall back to CUA or headless CLI.
        }
      }

      const bin = findBin();
      const cliAuthed = Boolean(bin && inspectDshAuth({ home: effectiveHome, env: effectiveEnv, dshHome: resolvedDshHome }).loggedIn);
      if (foreground || !bin || !cliAuthed) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "dsh", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("DSH CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "dsh", bin, checkQuarantine, allowCuaFallback: false });
      const args = ["--profile", "headless", ...(targetCwd ? ["--add-dir", targetCwd] : []), "--json", prompt];
      const child = runSpawnCli({ bin, args, cwd: targetCwd || cwd, taskId, store, parseLine: parseDshLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "DSH headless task started",
        remoteStopSupported: true,
        transport: "dsh_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, foreground = false, taskId, store }) {
      const targetCwd = cwd ? path.resolve(cwd) : "";
      const server = await probeDshServer();
      if (server) {
        try {
          const listRes = await callDshRpc(server, "session/list", { _request: {} }, runFetch).catch(() => null);
          const liveItems = Array.isArray(listRes?.items) ? listRes.items : [];
          let sessionId = targetId ? findDshSessionCanonicalId(targetId, resolvedDshHome, liveItems) : "";
          if (!sessionId) {
            const recent = liveItems.find((item) => item?.sessionId && !item?.blank) || liveItems[0];
            if (recent?.sessionId) {
              sessionId = String(recent.sessionId);
            } else {
              let workspaceId = "";
              if (targetCwd) {
                const wsListRes = await callDshRpc(server, "workspace/list", { _request: {} }, runFetch).catch(() => null);
                const remoteWorkspaces = Array.isArray(wsListRes?.items) ? wsListRes.items : [];
                workspaceId = findMatchingDshWorkspaceId(targetCwd, {
                  dshHome: resolvedDshHome,
                  remoteWorkspaces,
                });
                if (!workspaceId) {
                  const wsRes = await callDshRpc(
                    server,
                    "workspace/create",
                    { request: { path: targetCwd } },
                    runFetch
                  ).catch(() => null);
                  workspaceId = String(wsRes?.workspace?.workspaceId || "").trim();
                }
              }
              const created = await callDshRpc(
                server,
                "session/create",
                { request: workspaceId ? { workspaceId } : targetCwd ? { cwd: targetCwd } : {} },
                runFetch
              );
              sessionId = String(created?.sessionId || "").trim();
            }
          }
          if (sessionId) {
            await callDshRpc(
              server,
              "session/prompt",
              {
                request: {
                  requestId: randomUUID(),
                  sessionId,
                  mode: "queue",
                  content: [{ type: "text", text: message }],
                  clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                },
              },
              runFetch
            );
            if (taskId && store) {
              store.updateTask(taskId, {
                status: "working",
                statusMessage: "Queued message to DSH foreground session",
                remoteStopSupported: true,
              });
            }
            return {
              delivered: true,
              queued: true,
              sessionId,
              transport: "dsh_http",
              foregroundVisible: true,
              output: `Queued message for DSH foreground session ${sessionId}`,
            };
          }
        } catch {
          // Fall back to CUA or headless CLI.
        }
      }

      const bin = findBin();
      if (foreground || !bin || !targetId) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !targetId)) {
          return await pushViaCua({ engine: "dsh", message, title, cuaClient });
        }
      }
      if (!bin) throw new Error("DSH CLI is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "dsh",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const canonicalId = findDshSessionCanonicalId(targetId, resolvedDshHome, []);
      const args = ["--profile", "headless", "--session-id", canonicalId, "--json", message];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseDshLine });
      return {
        delivered: true,
        transport: "dsh_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.transport === "dsh_http" && task.sessionId) {
        const server = await probeDshServer();
        if (server) {
          try {
            const st = await callDshRpc(
              server,
              "session/state",
              { request: { sessionId: task.sessionId } },
              runFetch
            );
            if (Array.isArray(st?.pendingInput) && st.pendingInput.length > 0) {
              return {
                status: "input_required",
                statusMessage: "DSH waiting for approval or user answer",
              };
            }
            if (st && !st.running && (!Array.isArray(st.queue) || st.queue.length === 0)) {
              let summary = "";
              try {
                const page = await callDshRpc(
                  server,
                  "session/events",
                  { request: { address: { kind: "session", sessionId: task.sessionId }, maxMessages: 6 } },
                  runFetch
                );
                const records = Array.isArray(page?.records) ? page.records : [];
                for (let i = records.length - 1; i >= 0; i -= 1) {
                  const rec = records[i];
                  const msg = rec?.message || rec?.data?.message || rec;
                  if (msg?.role === "assistant" || rec?.type === "assistant/message") {
                    const parts = Array.isArray(msg?.content) ? msg.content : [];
                    const textPart = parts.filter((p) => p?.type === "text" && p?.text).map((p) => p.text).join("\n");
                    if (textPart) {
                      summary = textPart.slice(0, 1200);
                      break;
                    }
                  }
                }
              } catch {
                // Events read is optional.
              }
              return {
                status: "completed",
                statusMessage: summary || "DSH foreground turn completed",
                result: { summary: summary || "DSH foreground turn completed", sessionId: task.sessionId },
              };
            }
          } catch {
            // Keep working if transient RPC error.
          }
        }
        return null;
      }
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "DSH process exited unexpectedly",
          error: { code: -32000, message: "DSH process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      if (task.transport === "dsh_http" && task.sessionId) {
        const server = await probeDshServer();
        if (server) {
          try {
            await callDshRpc(server, "session/cancel", { request: { sessionId: task.sessionId } }, runFetch);
            return { processKilled: false, remoteStopSupported: true, cancelled: true };
          } catch {
            return { processKilled: false, remoteStopSupported: true, cancelled: false };
          }
        }
      }
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createWorkBuddyAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  cuaClient,
  checkQuarantine,
  env: envOverride,
  homeDir: homeDirOverride,
} = {}) {
  const winState = createWindowProbeState("workbuddy", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveWorkBuddyBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["codebuddy", "cbc", "workbuddy"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(["codebuddy", "cbc", "workbuddy"], [], {
      env: effectiveEnv,
      home: effectiveHome,
    });
  };
  const findBin = () => resolveWorkBuddyBin().path;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  const parseCodeBuddyLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      const sid = obj.session_id || obj.sessionId;
      if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
      if (obj.type === "result" && typeof obj.result === "string") {
        state.finalMessage = obj.result;
      } else if (typeof obj.result === "string" && obj.result) {
        state.finalMessage = obj.result;
      } else if (typeof obj.message?.content === "string" && obj.message.content) {
        state.finalMessage = obj.message.content;
      } else if (typeof obj.text === "string" && obj.text) {
        state.finalMessage = obj.text;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "workbuddy",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveWorkBuddyBin();
      const bin = binRes.path;
      const desktopExe =
        typeof findBinOverride === "function"
          ? ""
          : findBundledAppExecutable("workbuddy", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(effectiveHome, ".workbuddy");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const wbAuth = bin ? inspectWorkBuddyAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && wbAuth?.loggedIn);
      const desktopInstalled = Boolean(desktopExe || windowDetected);
      const transport = cliReady
        ? "codebuddy_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "codebuddy_cli"
        : "none";
      const available = Boolean(cliReady || windowDetected || bin);
      const baseProbe = {
        engine: "workbuddy",
        available,
        installed: Boolean(bin || desktopExe || windowDetected),
        running: windowDetected,
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning: windowDetected,
        supportsPush: available,
        foregroundPush: windowDetected,
        queueSupported: false,
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        transport,
        foregroundHint: cliReady
          ? "Background resume via codebuddy -p --resume"
          : windowDetected
          ? "WorkBuddy Desktop window open (CUA foreground push ready)"
          : desktopInstalled
          ? "Open WorkBuddy window or install codebuddy CLI"
          : "Open WorkBuddy window or install codebuddy CLI",
        executable: bin || desktopExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail:
          transport === "cua_ui"
            ? "WorkBuddy Desktop window ready (CUA UI)"
            : bin
            ? `CodeBuddy CLI detected (${path.basename(bin)})`
            : desktopExe
            ? "WorkBuddy Desktop installed (open window or install codebuddy CLI)"
            : "WorkBuddy / CodeBuddy CLI not installed",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        workbuddyAuth: wbAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, title = "", foreground = false, taskId, store }) {
      const bin = findBin();
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const cliAuthed = Boolean(bin && inspectWorkBuddyAuth({ home: effectiveHome, env: effectiveEnv }).loggedIn);
      if (foreground || !bin || !cliAuthed) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "workbuddy", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("CodeBuddy CLI is not installed on this machine.");
      await guardMacAppQuarantine({ engine: "workbuddy", bin, checkQuarantine, allowCuaFallback: false });
      const args = ["-p", "--output-format", "stream-json"];
      if (targetCwd) args.push("--add-dir", targetCwd);
      if (model) args.push("--model", model);
      args.push(prompt);
      const child = runSpawnCli({ bin, args, cwd: targetCwd || cwd, taskId, store, parseLine: parseCodeBuddyLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "CodeBuddy CLI task started",
        remoteStopSupported: true,
        transport: "codebuddy_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, model, foreground = false, taskId, store }) {
      const bin = findBin();
      if (foreground || !bin || !targetId) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !targetId)) {
          return await pushViaCua({ engine: "workbuddy", message, title, cuaClient });
        }
      }
      if (!bin) throw new Error("CodeBuddy CLI is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "workbuddy",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["-p", "--resume", targetId, "--output-format", "stream-json"];
      if (model) args.push("--model", model);
      args.push(message);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseCodeBuddyLine });
      return {
        delivered: true,
        transport: "codebuddy_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "CodeBuddy process exited unexpectedly",
          error: { code: -32000, message: "CodeBuddy process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createZCodeAdapter({
  findBin: findBinOverride,
  spawnCli: spawnCliOverride,
  cuaClient,
  inboxRoot: inboxRootOverride,
  inboxWaitMs,
  env: envOverride,
  homeDir: homeDirOverride,
  checkQuarantine,
} = {}) {
  const winState = createWindowProbeState("zcode", { cuaClient });
  const effectiveEnv = envOverride || process.env;
  const effectiveHome = homeDirOverride || os.homedir();
  const resolveZCodeBin = () => {
    if (typeof findBinOverride === "function") {
      const custom = findBinOverride();
      const onPath = Boolean(custom && findExecutableOnPath(["zcode"], { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    return resolveExecutableWithOrigin(
      ["zcode"],
      findBundledZCodeCandidates({ home: effectiveHome, env: effectiveEnv }),
      { env: effectiveEnv, home: effectiveHome, allowEverything: false }
    );
  };
  const findBin = () => resolveZCodeBin().path;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const skipImplicitInboxScan =
    inboxRootOverride === undefined &&
    !process.env.ZCODE_INBOX_ROOT &&
    (typeof findBinOverride === "function" || typeof spawnCliOverride === "function");
  const effectiveInboxRoot = skipImplicitInboxScan ? "" : resolveZCodeInboxRoot(inboxRootOverride, effectiveHome);

  const parseZCodeLine = (line, state, stream = "stdout") => {
    const raw = String(line || "").trim();
    if (!raw) return;
    let textForCheck = raw;
    try {
      const obj = JSON.parse(raw);
      const sid = obj.sessionId || obj.session_id || obj.session?.id;
      if (typeof sid === "string" && sid.trim()) state.sessionId = sid.trim();
      if (typeof obj.result === "string" && obj.result) state.finalMessage = obj.result;
      else if (typeof obj.text === "string" && obj.text) state.finalMessage = obj.text;
      else if (typeof obj.delta?.text === "string" && obj.delta.text) {
        state.finalMessage = `${state.finalMessage || ""}${obj.delta.text}`;
      } else if (typeof obj.part?.text === "string" && obj.part.text) {
        state.finalMessage = obj.part.text;
      } else if (typeof obj.message === "string" && obj.message) {
        state.finalMessage = obj.message;
      }
      const errText =
        typeof obj.error === "string"
          ? obj.error
          : typeof obj.error?.message === "string"
          ? obj.error.message
          : obj.type === "error" && typeof obj.message === "string"
          ? obj.message
          : "";
      if (errText) textForCheck = `${textForCheck} ${errText}`;
    } catch {
      if (stream === "stdout") {
        state.finalMessage = state.finalMessage ? `${state.finalMessage}\n${raw}` : raw;
      }
    }

    if (
      /select a model before sending a message|no default model|not logged in|authentication required|zcode login/i.test(
        textForCheck
      )
    ) {
      state.abortError =
        "ZCode CLI is not logged in or has no default model configured. Run 'zcode login bigmodel' first, or message an armed zcode_inbox session.";
      return;
    }
    if (/\b429\b|rate.?limit|too many requests|quota exceeded/i.test(textForCheck)) {
      state.rateLimitCount = (state.rateLimitCount || 0) + 1;
      if (state.rateLimitCount >= 3) {
        state.abortError =
          "ZCode CLI hit repeated 429 rate-limit retries (likely using an unauthenticated/fallback model). Run 'zcode login bigmodel' first, or message an armed zcode_inbox session.";
      }
    }
  };

  return {
    name: "zcode",
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const binRes = resolveZCodeBin();
      const bin = binRes.path;
      const desktopExe = typeof findBinOverride === "function" ? "" : findBundledAppExecutable("zcode", { home: effectiveHome, env: effectiveEnv });
      const dataDir = path.join(effectiveHome, ".zcode");
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const armedSessions = effectiveInboxRoot ? listArmedZCodeSessions({ inboxRoot: effectiveInboxRoot }) : [];
      const inboxArmed = armedSessions.length > 0;
      const zcodeAuth = bin ? inspectZCodeCliAuth({ home: effectiveHome, env: effectiveEnv }) : undefined;
      const cliReady = Boolean(bin && zcodeAuth?.loggedIn && zcodeAuth?.configured);
      const desktopInstalled = Boolean(desktopExe || windowDetected);
      const available = Boolean(inboxArmed || cliReady || windowDetected || bin);
      const transport = inboxArmed
        ? "zcode_inbox"
        : cliReady
        ? "zcode_cli"
        : windowDetected
        ? "cua_ui"
        : bin
        ? "zcode_cli"
        : "inbox";
      const baseProbe = {
        engine: "zcode",
        available,
        installed: Boolean(inboxArmed || bin || desktopExe || windowDetected),
        running: Boolean(inboxArmed || windowDetected),
        cliInstalled: Boolean(bin),
        cliReady,
        desktopInstalled,
        desktopRunning: windowDetected,
        supportsPush: available,
        foregroundPush: Boolean(inboxArmed || windowDetected),
        queueSupported: Boolean(inboxArmed),
        bundledBin: Boolean(bin || desktopExe),
        windowDetected,
        armedSessions: armedSessions.map((s) => s.session),
        transport,
        foregroundHint: inboxArmed
          ? `Live foreground wakeup & queue via zcode_inbox (${armedSessions.length} armed session${armedSessions.length > 1 ? "s" : ""})`
          : cliReady
          ? windowDetected
            ? "ZCode CLI ready (Desktop window also open; pass foreground=true for CUA, or arm zcode-inbox-watch for live wakeup)"
            : "Bundled ZCode CLI resume ready via entry.cjs --resume (arm zcode-inbox-watch in a ZCode session for live foreground wakeup)"
          : windowDetected
          ? "ZCode Desktop window open (CUA foreground push ready; arm zcode-inbox-watch in a ZCode session for live wakeup)"
          : bin
          ? "ZCode CLI detected (requires 'zcode login bigmodel' before headless dispatch)"
          : desktopExe
          ? "Open ZCode Desktop window or arm zcode-inbox-watch"
          : "Open ZCode window, arm zcode-inbox-watch, or use registered inbox",
        executable: bin || desktopExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: inboxArmed
          ? `ZCode live inbox armed (${armedSessions.length} session${armedSessions.length > 1 ? "s" : ""})`
          : cliReady
          ? windowDetected
            ? `ZCode CLI ready (${path.basename(bin)}) + Desktop window open`
            : `ZCode CLI ready (${path.basename(bin)})`
          : windowDetected
          ? "ZCode Desktop window ready (CUA UI)"
          : bin
          ? `ZCode CLI runtime detected (${path.basename(bin)})`
          : desktopExe
          ? "ZCode Desktop installed (open window to enable CUA UI)"
          : "ZCode not available",
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: binRes.onPath,
        cliEntry: bin,
        home: effectiveHome,
        env: effectiveEnv,
        zcodeAuth,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, model, title = "", foreground = false, headless = false, taskId, store }) {
      const bin = findBin();
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const cliAuth = bin ? inspectZCodeCliAuth({ home: effectiveHome, env: effectiveEnv }) : null;
      const cliReady = Boolean(cliAuth?.loggedIn && cliAuth?.configured);
      if (foreground || !bin || !cliReady) {
        await winState.refresh();
        if (winState.get().detected) {
          const cuaRes = await pushViaCua({ engine: "zcode", message: prompt, title, cwd: targetCwd, newSession: true, cuaClient });
          return {
            status: "completed",
            statusMessage: cuaRes.output,
            remoteStopSupported: false,
            transport: "cua_ui",
            foregroundVisible: true,
            initialOutput: cuaRes.output,
          };
        }
      }
      if (!bin) throw new Error("ZCode runtime is not installed and no ZCode window is open.");
      await guardMacAppQuarantine({ engine: "zcode", bin, checkQuarantine, allowCuaFallback: false });
      const desktopExe = typeof findBinOverride === "function" ? "" : findBundledAppExecutable("zcode", { home: effectiveHome, env: effectiveEnv });
      const args = ["--output-format", "stream-json"];
      if (targetCwd) args.push("--cwd", targetCwd);
      if (!headless && (desktopExe || winState.get().detected)) {
        args.push("--surface", "desktop");
      }
      if (model) args.push("--model", model);
      args.push("-p", prompt);
      const child = runSpawnCli({ bin, args, cwd: targetCwd || cwd, taskId, store, parseLine: parseZCodeLine, parseStderr: true });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "ZCode CLI task started",
        remoteStopSupported: true,
        transport: "zcode_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId = "", message, title = "", cwd, model = "", foreground = false, fromAgent = "", taskId, store }) {
      if (effectiveInboxRoot) {
        let armed = targetId
          ? readArmedZCodeSession(targetId, { inboxRoot: effectiveInboxRoot })
          : null;
        if (!armed && !targetId) {
          const allArmed = listArmedZCodeSessions({ inboxRoot: effectiveInboxRoot });
          if (cwd && allArmed.length > 0) {
            const normCwd = path.resolve(cwd).toLowerCase();
            armed =
              allArmed.find((a) => a.workspace && path.resolve(a.workspace).toLowerCase() === normCwd) ||
              allArmed[0];
          } else {
            armed = allArmed[0] || null;
          }
        }
        if (armed) {
          const delivered = await deliverZCodeInboxMessage({
            sessionId: armed.session,
            from: fromAgent || "localmcp",
            title: title || "Agent Notification",
            body: message,
            inboxRoot: effectiveInboxRoot,
            ...(inboxWaitMs !== undefined ? { waitMs: inboxWaitMs } : {}),
          });
          if (delivered.ok) {
            if (taskId && store) {
              store.updateTask(taskId, {
                status: "working",
                statusMessage: `Delivered to ZCode live session (${delivered.sessionId})`,
                remoteStopSupported: false,
              });
            }
            return {
              delivered: true,
              queued: true,
              sessionId: delivered.sessionId,
              transport: "zcode_inbox",
              foregroundVisible: true,
              output: `Delivered via zcode_inbox (${delivered.status}) to ${delivered.sessionId} (watcherPid=${delivered.watcherPid})`,
            };
          }
        }
      }

      const bin = findBin();
      const cliAuth = bin ? inspectZCodeCliAuth({ home: effectiveHome, env: effectiveEnv }) : null;
      const cliReady = Boolean(cliAuth?.loggedIn && cliAuth?.configured);
      if (foreground || !bin || !cliReady || !targetId) {
        await winState.refresh();
        if (winState.get().detected && (foreground || !bin || !cliReady || !targetId)) {
          return await pushViaCua({ engine: "zcode", message, title, cuaClient });
        }
      }
      if (!bin) throw new Error("ZCode runtime is not installed on this machine.");
      const guard = await guardMacAppQuarantine({
        engine: "zcode",
        bin,
        checkQuarantine,
        winState,
        cuaClient,
        message,
        title,
        allowCuaFallback: true,
      });
      if (guard.cuaResult) return guard.cuaResult;
      const args = ["--output-format", "stream-json", "--resume", targetId];
      if (cwd) args.push("--cwd", cwd);
      if (model) args.push("--model", model);
      args.push("-p", message);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseZCodeLine, parseStderr: true });
      return {
        delivered: true,
        transport: "zcode_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
      if (task.status === "working" && task.pid && !isPidAlive(task.pid)) {
        return {
          status: "failed",
          statusMessage: "ZCode process exited unexpectedly",
          error: { code: -32000, message: "ZCode process is no longer running." },
        };
      }
      return null;
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: Boolean(task.pid) };
    },
  };
}

export function createDesktopIdeAdapter({
  engine,
  label,
  dataDir,
  cliNames = [],
  findCli: findCliOverride,
  findBundled: findBundledOverride,
  spawnCli: spawnCliOverride,
  launchApp: launchAppOverride,
  openWindowWaitMs,
  cuaClient,
  checkQuarantine,
  homeDir: homeDirOverride,
  env: envOverride,
}) {
  const winState = createWindowProbeState(engine, { cuaClient });
  const effectiveHome = homeDirOverride || os.homedir();
  const effectiveEnv = envOverride || process.env;
  const resolveHeadlessCli = () => {
    if (typeof findCliOverride === "function") {
      const custom = findCliOverride();
      const onPath = Boolean(custom && cliNames.length && findExecutableOnPath(cliNames, { env: effectiveEnv }));
      return { path: custom || "", onPath };
    }
    if (!cliNames.length) return { path: "", onPath: true };
    return resolveExecutableWithOrigin(cliNames, [], { env: effectiveEnv, home: effectiveHome });
  };
  const findHeadlessCli = () => resolveHeadlessCli().path;
  const findBundled = () =>
    typeof findBundledOverride === "function"
      ? findBundledOverride()
      : findBundledAppExecutable(engine, { home: effectiveHome, env: effectiveEnv });
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  return {
    name: engine,
    supportsPush: true,
    async refreshProbe(opts) {
      await winState.refresh(opts);
    },
    probe() {
      const cliRes = resolveHeadlessCli();
      const cli = cliRes.path;
      const bundledExe = findBundled();
      const win = winState.get();
      const windowDetected = Boolean(win.detected);
      const desktopInstalled = Boolean(bundledExe || windowDetected);
      const available = Boolean(cli || windowDetected);
      const transport = cli ? `${engine}_cli` : windowDetected ? "cua_ui" : "inbox";
      const baseProbe = {
        engine,
        installed: Boolean(cli || bundledExe || windowDetected),
        running: windowDetected,
        cliInstalled: Boolean(cli),
        cliReady: Boolean(cli),
        desktopInstalled,
        desktopRunning: windowDetected,
        available,
        supportsPush: available,
        foregroundPush: windowDetected,
        queueSupported: false,
        bundledBin: Boolean(cli || bundledExe),
        windowDetected,
        executable: cli || bundledExe || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        transport,
        foregroundHint: cli
          ? `${label} headless CLI ready`
          : windowDetected
          ? `${label} desktop window open (CUA foreground push ready)`
          : desktopInstalled
          ? `Open ${label} desktop window for CUA foreground push`
          : `${label} not installed`,
        detail: cli
          ? `${label} CLI ready (${path.basename(cli)})`
          : windowDetected
          ? `${label} desktop window ready (CUA foreground push)`
          : bundledExe
          ? `${label} installed; open window for CUA foreground push or use registered inbox`
          : `${label} not detected`,
      };
      const availability = evaluateEngineAvailability(baseProbe, {
        onPath: cli ? cliRes.onPath : true,
        cliEntry: cli,
        home: effectiveHome,
        env: effectiveEnv,
      });
      return applyAvailabilityToProbe(baseProbe, availability);
    },
    async dispatch({ prompt, cwd, strictProjectWindow, title = "", foreground = false, taskId, store }) {
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const enforceProject = strictProjectWindow !== undefined ? strictProjectWindow : Boolean(targetCwd);
      const cli = findHeadlessCli();
      if (!foreground && cli && taskId && store) {
        await guardMacAppQuarantine({ engine, bin: cli, checkQuarantine, allowCuaFallback: false });
        const args = ["-p", prompt, "--output-format", "stream-json"];
        const child = runSpawnCli({ bin: cli, args, cwd: targetCwd || cwd, taskId, store });
        return {
          pid: child.pid || null,
          status: "working",
          statusMessage: `${label} CLI task started`,
          remoteStopSupported: true,
          transport: `${engine}_cli`,
          foregroundVisible: false,
        };
      }
      const bundledExe = findBundled();
      await winState.refresh();
      const canLaunchProjectWindow = Boolean(
        targetCwd &&
          enforceProject &&
          (typeof launchAppOverride === "function" || (bundledExe && Boolean(cuaClient)))
      );
      if (winState.get().detected || canLaunchProjectWindow) {
        const cuaRes = await pushViaCua({
          engine,
          message: prompt,
          title,
          cwd: targetCwd,
          strictProjectWindow: enforceProject,
          newSession: true,
          cuaClient,
          openWindowWaitMs,
          launchApp:
            typeof launchAppOverride === "function"
              ? launchAppOverride
              : bundledExe
              ? (dir) => launchProjectIdeWindow({ executable: bundledExe, cwd: dir })
              : undefined,
        });
        return {
          status: "completed",
          statusMessage: cuaRes.output,
          remoteStopSupported: false,
          transport: "cua_ui",
          foregroundVisible: true,
          initialOutput: cuaRes.output,
        };
      }
      throw new Error(`${label} desktop window is not running and no headless CLI was found.`);
    },
    async pushMessage({ targetId = "", message, title = "", cwd, strictProjectWindow, foreground = false, taskId, store }) {
      const targetCwd = cwd ? (existsSync(cwd) ? realpathSync.native?.(cwd) || realpathSync(cwd) : path.resolve(cwd)) : "";
      const enforceProject = strictProjectWindow !== undefined ? strictProjectWindow : Boolean(targetCwd);
      const cli = findHeadlessCli();
      if (!foreground && cli && targetId) {
        const guard = await guardMacAppQuarantine({
          engine,
          bin: cli,
          checkQuarantine,
          winState,
          cuaClient,
          message,
          title,
          allowCuaFallback: true,
        });
        if (guard.cuaResult) return guard.cuaResult;
        const args = ["-p", message, "--resume", targetId, "--output-format", "stream-json"];
        const child = runSpawnCli({ bin: cli, args, cwd: targetCwd || cwd, taskId, store });
        return {
          delivered: true,
          transport: `${engine}_cli`,
          foregroundVisible: false,
          pid: child.pid || null,
        };
      }
      const bundledExe = findBundled();
      await winState.refresh();
      const canLaunchProjectWindow = Boolean(
        targetCwd &&
          enforceProject &&
          (typeof launchAppOverride === "function" || (bundledExe && Boolean(cuaClient)))
      );
      if (winState.get().detected || canLaunchProjectWindow) {
        return await pushViaCua({
          engine,
          message,
          title,
          cwd: targetCwd,
          strictProjectWindow: enforceProject,
          cuaClient,
          openWindowWaitMs,
          launchApp:
            typeof launchAppOverride === "function"
              ? launchAppOverride
              : bundledExe
              ? (dir) => launchProjectIdeWindow({ executable: bundledExe, cwd: dir })
              : undefined,
        });
      }
      throw new Error(`${label} desktop window is not running and no headless CLI was found.`);
    },
    async cancel(task) {
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: Boolean(task.pid) };
    },
  };
}

export function discoveryProvider(name, dataDir, candidates = []) {
  return {
    name,
    supportsPush: false,
    probe() {
      const executable = findExecutable([name], candidates);
      const installed = Boolean(executable);
      return {
        engine: name,
        installed,
        running: false,
        cliInstalled: false,
        cliReady: false,
        desktopInstalled: installed,
        desktopRunning: false,
        available: false,
        supportsPush: false,
        foregroundPush: false,
        queueSupported: false,
        bundledBin: Boolean(executable),
        windowDetected: false,
        transport: "inbox",
        activationMode: installed ? "needs_desktop_open" : "not_installed",
        foregroundHint: "Closed IDE without official external push IPC; use registered inbox or LocalMCP /ui",
        detail: "Discovery only; use registered inbox or LocalMCP /ui",
        dataDir: existsSync(dataDir) ? dataDir : "",
        executable,
      };
    },
  };
}

export function createDefaultProviders(options = {}) {
  const home = options.homeDir || os.homedir();
  const list = [
    createAntigravityAdapter(options),
    createCodexAdapter(options),
    createClaudeAdapter(options),
    createGeminiCliAdapter(options),
    createOpenCodeAdapter(options),
    createDshAdapter(options),
    createWorkBuddyAdapter(options),
    createZCodeAdapter(options),
    createDesktopIdeAdapter({
      engine: "cursor",
      label: "Cursor",
      dataDir: path.join(home, ".cursor"),
      cliNames: ["cursor-agent"],
      cuaClient: options.cuaClient,
      checkQuarantine: options.checkQuarantine,
      homeDir: options.homeDir,
      env: options.env,
    }),
    createDesktopIdeAdapter({
      engine: "windsurf",
      label: "Windsurf",
      dataDir: path.join(home, ".codeium", "windsurf"),
      cliNames: [],
      cuaClient: options.cuaClient,
      checkQuarantine: options.checkQuarantine,
      homeDir: options.homeDir,
      env: options.env,
    }),
  ];
  const map = new Map(list.map((p) => [p.name, p]));
  const acpEnv = options.env || process.env;
  const acpManager = options.acpManager || null;
  for (const def of ACP_AGENT_CATALOG) {
    if (map.has(def.engine)) continue;
    const isBuiltInCore = def.engine === "kimi" || def.engine === "qwen-code";
    const detected = isBuiltInCore ? null : detectAcpAgent(def, { env: acpEnv, home });
    if (isBuiltInCore || detected?.acpSupported) {
      map.set(
        def.engine,
        createAcpProvider({
          def,
          env: acpEnv,
          homeDir: home,
          acpManager,
        })
      );
    }
  }
  return map;
}
