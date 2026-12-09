import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const PLATFORM = os.platform();
const authStatusCache = new Map();
const everythingCache = new Map();

export const ISSUE_CODES = Object.freeze({
  NOT_INSTALLED: "not_installed",
  NOT_ON_PATH: "not_on_path",
  NOT_LOGGED_IN: "not_logged_in",
  NOT_CONFIGURED: "not_configured",
  NOT_RUNNING: "not_running",
  QUARANTINED: "quarantined",
});

const OFFICIAL_INSTALL_HINTS = Object.freeze({
  claude:
    "请先安装 Claude Code CLI：npm install -g @anthropic-ai/claude-code（参考官方文档 https://docs.anthropic.com/en/docs/claude-code ）。",
  codex:
    "请先安装 Codex CLI：npm install -g @openai/codex（或安装 Codex 桌面端 https://openai.com/codex ）。",
  gemini: "请先安装 Gemini CLI：npm install -g @google/gemini-cli。",
  opencode: "请先安装 OpenCode：npm install -g opencode-ai（参考 https://opencode.ai ）。",
  zcode:
    '请先安装 ZCode 桌面端（https://zcode.bigmodel.cn ）；安装后内置 CLI 入口通常位于 C:\\Program Files\\ZCode\\resources\\glm\\zcode.cjs 或 ~/.zcode/cli-shim/entry.cjs。',
  dsh: "请先安装 DeepSeek Harness（DSH）桌面端，或将其内置 CLI 目录加入 PATH。",
  antigravity: "请先安装并启动 Antigravity 桌面端（或安装 agy CLI）。",
  workbuddy: "请先安装并打开 WorkBuddy / CodeBuddy 桌面端。",
  cursor: "请先安装 Cursor（https://www.cursor.com ）并打开桌面端。",
  windsurf: "请先安装 Windsurf（https://windsurf.com ）并打开桌面端。",
  trae: "请先安装 Trae 桌面端并打开窗口。",
  qoder: "请先安装 Qoder 桌面端并打开窗口。",
  kiro: "请先安装 Kiro 桌面端并打开窗口。",
});

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function findExecutableOnPath(baseNames, { env = process.env, platform = PLATFORM } = {}) {
  const rawPath = String(env?.PATH || env?.Path || "");
  if (!rawPath) return "";
  const dirs = rawPath
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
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

export function findNvmAndNpmGlobalDirs({ env = process.env, home = os.homedir(), platform = PLATFORM } = {}) {
  const dirs = [];
  const pushIf = (p) => {
    if (p && !dirs.includes(p)) dirs.push(p);
  };
  pushIf(env?.NVM_SYMLINK);
  pushIf(env?.NVM_HOME);
  pushIf(env?.NPM_CONFIG_PREFIX);
  pushIf(env?.FNM_MULTISHELL_PATH);
  pushIf(env?.PNPM_HOME);
  if (env?.VOLTA_HOME) pushIf(path.join(env.VOLTA_HOME, "bin"));

  const localAppData = env?.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const appData = env?.APPDATA || path.join(home, "AppData", "Roaming");

  if (platform === "win32") {
    pushIf(path.join(appData, "npm"));
    pushIf(path.join(localAppData, "Author Software", "nvm", ".nodejs"));
    const nvmInstalls = path.join(localAppData, "Author Software", "nvm", "installs");
    if (existsSync(nvmInstalls)) {
      try {
        const versions = readdirSync(nvmInstalls, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a));
        for (const v of versions) pushIf(path.join(nvmInstalls, v));
      } catch {}
    }
    const roamingNvm = path.join(appData, "nvm");
    if (existsSync(roamingNvm)) {
      try {
        const versions = readdirSync(roamingNvm, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^v?\d/i.test(d.name))
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a));
        for (const v of versions) pushIf(path.join(roamingNvm, v));
      } catch {}
    }
    pushIf(path.join(localAppData, "Volta", "bin"));
    pushIf(path.join(localAppData, "pnpm"));
  } else {
    pushIf(path.join(home, ".npm-global", "bin"));
    pushIf("/opt/homebrew/bin");
    pushIf("/usr/local/bin");
    const nvmDir = env?.NVM_DIR || path.join(home, ".nvm");
    const nvmVersions = path.join(nvmDir, "versions", "node");
    if (existsSync(nvmVersions)) {
      try {
        const versions = readdirSync(nvmVersions, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a));
        for (const v of versions) pushIf(path.join(nvmVersions, v, "bin"));
      } catch {}
    }
  }
  pushIf(path.join(home, ".local", "bin"));
  return dirs.filter((d) => existsSync(d));
}

export function findExecutableViaEverything(
  filename,
  { env = process.env, home = os.homedir(), platform = PLATFORM, execSyncFn = execFileSync } = {}
) {
  if (platform !== "win32" || !filename) return "";
  if (String(env?.LOCALMCP_DISABLE_EVERYTHING_PROBE || "") === "1") return "";
  const cacheKey = `${filename}:${String(env?.LOCALMCP_EVERYTHING_SEARCH_SCRIPT || "")}`;
  const cached = everythingCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;

  const scriptPath =
    String(env?.LOCALMCP_EVERYTHING_SEARCH_SCRIPT || "").trim() ||
    path.join(home, ".codex", "skills", "everything-search", "scripts", "search.py");
  if (!existsSync(scriptPath)) {
    everythingCache.set(cacheKey, { at: Date.now(), value: "" });
    return "";
  }
  let found = "";
  try {
    const out = execSyncFn("python", [scriptPath, filename, "--limit", "5"], {
      encoding: "utf8",
      timeout: 1500,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const lines = String(out || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && existsSync(l));
    found = lines.find((l) => path.basename(l).toLowerCase() === filename.toLowerCase()) || lines[0] || "";
  } catch {
    found = "";
  }
  everythingCache.set(cacheKey, { at: Date.now(), value: found });
  return found;
}

export function resolveExecutableWithOrigin(
  baseNames,
  extraCandidates = [],
  { env = process.env, home = os.homedir(), platform = PLATFORM, allowEverything = false, execSyncFn } = {}
) {
  const onPath = findExecutableOnPath(baseNames, { env, platform });
  if (onPath) return { path: onPath, onPath: true, source: "path" };

  for (const cand of extraCandidates) {
    if (cand && existsSync(cand)) return { path: cand, onPath: false, source: "known_dir" };
  }

  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const fallbackDirs = findNvmAndNpmGlobalDirs({ env, home, platform });
  for (const dir of fallbackDirs) {
    for (const base of baseNames) {
      for (const ext of exts) {
        const full = path.join(dir, base.endsWith(ext) ? base : `${base}${ext}`);
        if (existsSync(full)) return { path: full, onPath: false, source: "nvm_npm" };
      }
    }
  }

  if (allowEverything && baseNames.length > 0) {
    const targetName = platform === "win32" ? `${baseNames[0]}.exe` : baseNames[0];
    const ev = findExecutableViaEverything(targetName, { env, home, platform, execSyncFn });
    if (ev) return { path: ev, onPath: false, source: "everything" };
  }

  return { path: "", onPath: false, source: "none" };
}

export function inspectZCodeCliAuth({ home = os.homedir(), env = process.env } = {}) {
  if (env?.ZHIPU_API_KEY || env?.GLM_API_KEY || env?.BIGMODEL_API_KEY) {
    return { configured: true, loggedIn: true, reason: "env_api_key" };
  }
  const providerConfigPath = path.join(home, ".zcode", "cli", "provider_config.json");
  const cfg = existsSync(providerConfigPath) ? readJsonSafe(providerConfigPath) : null;
  if (!cfg || typeof cfg !== "object") {
    return { configured: false, loggedIn: false, reason: "missing_provider_config" };
  }
  const hasDefaultModel = Boolean(
    cfg.defaultModelSelection?.provider ||
      cfg.defaultModelSelection?.model ||
      cfg.defaultModel ||
      cfg.model
  );
  const providers = cfg.providers && typeof cfg.providers === "object" ? Object.values(cfg.providers) : [];
  const hasProviderCred = providers.some(
    (p) =>
      p &&
      typeof p === "object" &&
      Boolean(p.apiKey || p.api_key || p.token || p.accessToken || p.authToken || p.loggedIn)
  );
  const authFile = path.join(home, ".zcode", "cli", "auth.json");
  const authData = existsSync(authFile) ? readJsonSafe(authFile) : null;
  const hasAuthFileCred = Boolean(
    authData &&
      typeof authData === "object" &&
      Object.values(authData).some((v) => v && (typeof v === "string" || v.apiKey || v.token || v.accessToken))
  );

  const loggedIn = Boolean(hasProviderCred || hasAuthFileCred);
  if (!loggedIn) {
    return { configured: hasDefaultModel, loggedIn: false, reason: "missing_credentials" };
  }
  if (!hasDefaultModel) {
    return { configured: false, loggedIn: true, reason: "missing_default_model" };
  }
  return { configured: true, loggedIn: true, reason: "ok" };
}

export function inspectClaudeAuth({
  bin = "",
  home = os.homedir(),
  env = process.env,
  authStatusFn,
  skipLiveAuthCommand = false,
} = {}) {
  if (env?.ANTHROPIC_API_KEY || env?.ANTHROPIC_AUTH_TOKEN) {
    return { loggedIn: true, reason: "env_api_key" };
  }
  const settingsPath = path.join(home, ".claude", "settings.json");
  const settings = existsSync(settingsPath) ? readJsonSafe(settingsPath) : null;
  if (
    settings?.env?.ANTHROPIC_API_KEY ||
    settings?.env?.ANTHROPIC_AUTH_TOKEN ||
    settings?.apiKeyHelper
  ) {
    return { loggedIn: true, reason: "settings_json" };
  }
  const credsPath = path.join(home, ".claude", ".credentials.json");
  const creds = existsSync(credsPath) ? readJsonSafe(credsPath) : null;
  if (creds && typeof creds === "object" && Object.keys(creds).length > 0) {
    return { loggedIn: true, reason: "credentials_file" };
  }

  if (typeof authStatusFn === "function") {
    try {
      const res = authStatusFn(bin);
      if (res && typeof res === "object") {
        return { loggedIn: Boolean(res.loggedIn), reason: res.loggedIn ? "auth_status" : "not_logged_in" };
      }
    } catch {
      return { loggedIn: false, reason: "auth_status_error" };
    }
  }

  if (!bin || skipLiveAuthCommand) {
    return { loggedIn: false, reason: "no_credentials" };
  }

  const cached = authStatusCache.get(bin);
  if (cached && Date.now() - cached.at < 15_000) return cached.value;

  let result = { loggedIn: false, reason: "auth_status_unknown" };
  try {
    const out = execFileSync(bin, ["auth", "status"], {
      encoding: "utf8",
      timeout: 2500,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    const parsed = JSON.parse(String(out || "").trim());
    result = { loggedIn: Boolean(parsed?.loggedIn), reason: parsed?.loggedIn ? "auth_status" : "not_logged_in" };
  } catch {
    result = { loggedIn: false, reason: "auth_status_failed" };
  }
  authStatusCache.set(bin, { at: Date.now(), value: result });
  return result;
}

export function evaluateEngineAvailability(
  probe,
  {
    onPath = true,
    cliEntry = "",
    home = os.homedir(),
    env = process.env,
    zcodeAuth,
    claudeAuth,
    skipLiveAuthCommand = false,
  } = {}
) {
  const engine = String(probe?.engine || "").toLowerCase();
  if (!probe?.installed) {
    return {
      issue: ISSUE_CODES.NOT_INSTALLED,
      nextStep:
        OFFICIAL_INSTALL_HINTS[engine] ||
        `请先安装 ${probe?.engine || "目标智能体"} 后重试，再运行 list 刷新状态。`,
    };
  }

  if (engine === "zcode") {
    if (probe.transport === "zcode_inbox") {
      return { issue: null, nextStep: "" };
    }
    const entry = cliEntry || (probe.executable && /\.cjs$/i.test(probe.executable) ? probe.executable : "");
    if (entry) {
      const auth = zcodeAuth || inspectZCodeCliAuth({ home, env });
      if (!auth.loggedIn) {
        return {
          issue: ISSUE_CODES.NOT_LOGGED_IN,
          nextStep: `ZCode CLI 尚未登录，请先运行：node "${entry}" login bigmodel（zcode 默认不在 PATH 中，如需在终端直接运行 zcode，可自行在 PATH 目录新建 zcode.cmd 转发到该入口）。`,
        };
      }
      if (!auth.configured) {
        return {
          issue: ISSUE_CODES.NOT_CONFIGURED,
          nextStep: `ZCode CLI 尚未配置默认模型（provider_config.json 缺少 defaultModelSelection），请先运行：node "${entry}" login bigmodel 完成模型与凭据配置。`,
        };
      }
      if (!onPath) {
        return {
          issue: ISSUE_CODES.NOT_ON_PATH,
          nextStep: `已定位 ZCode CLI 入口：node "${entry}"（当前不在 PATH 中，LocalMCP 会直接按绝对路径调用；如需在终端直接运行 zcode，可自行在 PATH 目录新建 zcode.cmd 转发到该文件）。`,
        };
      }
      return { issue: null, nextStep: "" };
    }
    if (!probe.available) {
      return {
        issue: ISSUE_CODES.NOT_RUNNING,
        nextStep: "ZCode 桌面端已安装但未运行，请先打开 ZCode 窗口，或在会话内启动 zcode-inbox-watch.mjs 监听。",
      };
    }
    return { issue: null, nextStep: "" };
  }

  if (engine === "claude") {
    if (probe.transport === "claude_inbox") {
      return { issue: null, nextStep: "" };
    }
    const bin = cliEntry || probe.executable || "";
    if (bin && !/Claude\.app|claude\.exe$/i.test(path.basename(bin)) || (bin && probe.transport === "claude_cli")) {
      const auth =
        claudeAuth ||
        inspectClaudeAuth({
          bin,
          home,
          env,
          skipLiveAuthCommand,
        });
      if (!auth.loggedIn) {
        const loginCmd = onPath ? "claude login" : `"${bin}" login`;
        return {
          issue: ISSUE_CODES.NOT_LOGGED_IN,
          nextStep: `Claude Code CLI 尚未登录，请先运行 ${loginCmd} 或配置环境变量 ANTHROPIC_API_KEY。`,
        };
      }
      if (!onPath) {
        return {
          issue: ISSUE_CODES.NOT_ON_PATH,
          nextStep: `已找到 Claude Code 可执行文件（${bin}），但不在当前 PATH 中（LocalMCP 已自动按完整路径调用）；如需在终端直接使用，请将目录 "${path.dirname(bin)}" 加入系统 PATH。`,
        };
      }
      return { issue: null, nextStep: "" };
    }
    if (!probe.available) {
      return {
        issue: ISSUE_CODES.NOT_RUNNING,
        nextStep: "Claude 桌面端已安装但未运行，请打开 Claude 窗口或安装 Claude Code CLI（npm install -g @anthropic-ai/claude-code）。",
      };
    }
    return { issue: null, nextStep: "" };
  }

  if (probe.available) {
    const liveTransports = new Set(["antigravity_agentapi", "dsh_http", "cua_ui", "zcode_inbox", "claude_inbox"]);
    if (probe.executable && onPath === false && !liveTransports.has(probe.transport)) {
      return {
        issue: ISSUE_CODES.NOT_ON_PATH,
        nextStep: `已定位 ${probe.engine} 可执行文件（${probe.executable}），但不在当前 PATH 中（LocalMCP 已自动按完整路径调用）；如需在终端直接运行，请将 "${path.dirname(probe.executable)}" 加入系统 PATH。`,
      };
    }
    return { issue: null, nextStep: "" };
  }

  return {
    issue: ISSUE_CODES.NOT_RUNNING,
    nextStep: `${probe.engine} 已安装但当前未运行，请先打开对应桌面端窗口或启动其本地服务。`,
  };
}

export function createStructuredError(message, { engine = "", issue = null, nextStep = "" } = {}) {
  const err = new Error(message);
  if (engine) err.engine = engine;
  if (issue) err.issue = issue;
  if (nextStep) err.nextStep = nextStep;
  return err;
}
