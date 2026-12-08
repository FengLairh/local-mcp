import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { childEnvironment } from "../core/config.js";
import { sanitizeSensitiveText } from "./store.js";

const execFileAsync = promisify(execFile);
const PLATFORM = os.platform();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_FIND_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function isUuid(value) {
  return UUID_RE.test(String(value ?? "").trim());
}

export function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export async function killProcessTree(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  if (!isPidAlive(pid)) return false;
  try {
    if (PLATFORM === "win32") {
      await execFileAsync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        timeout: 5000,
        windowsHide: true,
      }).catch(() => {});
      return !isPidAlive(pid);
    }
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      process.kill(pid, "SIGTERM");
    }
    await new Promise((r) => setTimeout(r, 300));
    if (isPidAlive(pid)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
    return !isPidAlive(pid);
  } catch {
    return !isPidAlive(pid);
  }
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
        ]
      : [
          ...envManagerDirs,
          "/opt/homebrew/bin",
          "/usr/local/bin",
          path.join(home, ".local", "bin"),
          path.join(home, ".npm-global", "bin"),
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
  const dirs = commonBinDirs();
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

function resolveAntigravityDaemonDir() {
  return path.join(os.homedir(), ".gemini", "antigravity", "daemon");
}

function resolveAntigravityBrainDir() {
  return path.join(os.homedir(), ".gemini", "antigravity", "brain");
}

function findActiveAntigravityHub() {
  const daemonDir = resolveAntigravityDaemonDir();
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
  execAgentApi: execAgentApiOverride,
  spawnCli: spawnCliOverride,
  now: nowOverride,
  staleReplyWaitWindowMs = DEFAULT_STALE_REPLY_WAIT_WINDOW_MS,
} = {}) {
  const getNow = typeof nowOverride === "function" ? nowOverride : () => Date.now();
  const resolveBrainDir = () => brainDirOverride || resolveAntigravityBrainDir();
  const findActiveHub = () =>
    typeof findActiveHubOverride === "function" ? findActiveHubOverride() : findActiveAntigravityHub();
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

  const buildAgyArgs = ({ prompt, model = "", profile = "", mode = "", conversationId = "" }) => {
    const resolvedMode = ["accept-edits", "plan"].includes(mode)
      ? mode
      : ["accept-edits", "plan"].includes(profile)
      ? profile
      : "accept-edits";
    const args = ["--output-format", "stream-json", "--mode", resolvedMode];
    if (resolvedMode !== "plan") {
      args.push("--dangerously-skip-permissions");
    }
    if (model) args.push("--model", model);
    if (conversationId) args.push("--conversation", conversationId);
    args.push("-p", prompt);
    return args;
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
    const env = buildAgentApiEnv(hub);
    const runner = execAgentApiOverride || ((file, execArgs, opts) => execFileAsync(file, execArgs, opts));
    const { stdout, stderr } = await runner(lsExe, ["agentapi", ...args], {
      env,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    }).catch(() => { throw new Error("Agent API request failed."); });
    return {
      stdout: sanitizeSensitiveText(String(stdout || "").replaceAll(hub.csrfToken, "[REDACTED]")),
      stderr: sanitizeSensitiveText(String(stderr || "").replaceAll(hub.csrfToken, "[REDACTED]")),
    };
  };

  return {
    name: "antigravity",
    supportsPush: true,

    captureBaseline(targetId) {
      return captureTranscriptBaseline(targetId, resolveBrainDir(), getNow());
    },

    probe() {
      const lsExe = findLsExe();
      const agyCli = findAgyCli();
      const hub = lsExe ? findActiveHub() : null;
      const agentApiReady = Boolean(lsExe && hub);
      const available = Boolean(agentApiReady || agyCli);
      return {
        engine: "antigravity",
        available,
        installed: Boolean(lsExe || agyCli),
        running: Boolean(hub),
        supportsPush: available,
        foregroundPush: agentApiReady,
        queueSupported: agentApiReady,
        hasAgyCli: Boolean(agyCli),
        executable: agentApiReady ? lsExe : agyCli || lsExe || "",
        dataDir: resolveAntigravityDaemonDir(),
        transport: agentApiReady ? "agentapi" : agyCli ? "agy_cli" : "none",
        foregroundHint: agentApiReady
          ? "Live foreground push via Antigravity desktop agentapi"
          : agyCli
          ? "Background headless execution via agy CLI (desktop daemon not running)"
          : lsExe
          ? "Antigravity installed; start desktop app to enable foreground push"
          : "Antigravity not installed",
        detail: agentApiReady && agyCli
          ? "Antigravity desktop agentapi (foreground) & agy CLI ready"
          : agentApiReady
          ? "Active Antigravity desktop daemon ready (agentapi)"
          : agyCli
          ? "Antigravity agy CLI ready (headless fallback)"
          : lsExe
          ? "Antigravity installed but daemon not running"
          : "Antigravity not installed",
      };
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
      return dirs.map((d) => {
        const { entries, mtimeMs } = readTranscriptTail(d.id, 8, brainDir);
        const inferred = inferAntigravityState(entries, mtimeMs || d.mtimeMs, nowMs);
        const busyState = inferred.status === "working" ? "busy" : inferred.status === "input_required" ? "waiting" : "idle";
        return {
          id: `antigravity:${d.id}`,
          agentId: `ag:${d.id.slice(0, 8)}`,
          sessionId: d.id,
          engine: "antigravity",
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

    async dispatch({ prompt, cwd, title = "MCP Agent Task", model = "", profile = "", mode = "", headless = false, taskId, store }) {
      const agentApiReady = Boolean(findLsExe() && findActiveHub());
      const agyCli = findAgyCli();

      if (!headless && agentApiReady) {
        try {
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
        } catch (err) {
          if (!agyCli) throw err;
        }
      }

      if (agyCli && taskId && store) {
        const args = buildAgyArgs({ prompt, model, profile, mode });
        const child = runSpawnCli({
          bin: agyCli,
          args,
          cwd: cwd || process.cwd(),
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
    },

    async inspect(task) {
      if (task.pid) {
        if (isPidAlive(task.pid)) {
          return { status: "working", statusMessage: "Antigravity agy CLI is running" };
        }
        return { status: task.status, statusMessage: task.statusMessage };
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
      asUser = true,
      headless = false,
      taskId = null,
      store = null,
    }) {
      const baseline = captureTranscriptBaseline(targetId, resolveBrainDir(), getNow());
      const agentApiReady = Boolean(findLsExe() && findActiveHub());
      const agyCli = findAgyCli();

      const sendViaAgentApi = async () => {
        const cleanTitle = title || "External Notification";
        const wantAsUser = asUser !== false;
        if (wantAsUser) {
          const asUserArgs = ["send-message", `--title=${cleanTitle}`, "--as-user"];
          if (model) asUserArgs.push(`--model=${model}`);
          asUserArgs.push(targetId, message);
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
          ["send-message", `--title=${cleanTitle}`, targetId, message],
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

      if (!headless && targetId && agentApiReady) {
        try {
          return await sendViaAgentApi();
        } catch (err) {
          if (!agyCli) throw err;
        }
      }

      if (agyCli && targetId) {
        const payload = title ? `[${title}]\n${message}` : message;
        const args = buildAgyArgs({ prompt: payload, model, conversationId: targetId });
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

function resolveCliInvocation(bin, args, baseEnv = childEnvironment()) {
  const env = { ...baseEnv, FORCE_COLOR: "0" };
  if (PLATFORM === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const name = path.basename(bin, path.extname(bin)).toLowerCase();
    const packages = {
      codex: "@openai/codex",
      gemini: "@google/gemini-cli",
      claude: "@anthropic-ai/claude-code",
      codebuddy: "@tencent-ai/codebuddy-code",
      cbc: "@tencent-ai/codebuddy-code",
      opencode: "opencode-ai",
    };
    if (packages[name]) {
      const dir = path.join(path.dirname(bin), "node_modules", packages[name]);
      const pkgPath = path.join(dir, "package.json");
      if (existsSync(pkgPath)) {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
        const rel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[name] || Object.values(pkg.bin || {})[0];
        if (rel) {
          const entry = path.resolve(dir, rel);
          if (/\.(?:mjs|cjs|js)$/i.test(entry) && existsSync(entry)) {
            return { bin: process.execPath, args: [entry, ...args], env };
          }
        }
      }
    }
    if (name === "dsh") {
      const binDir = path.dirname(bin);
      const hostExe = path.resolve(binDir, "..", "..", "..", "..", "DeepSeek Harness.exe");
      const cliEntry = path.resolve(
        binDir,
        "..",
        "..",
        "..",
        "app.asar",
        "dsh",
        "node_modules",
        "@deepseek-ai",
        "dsh-desktop-host",
        "lib",
        "cli.js"
      );
      if (existsSync(hostExe)) {
        return {
          bin: hostExe,
          args: ["--expose-internals", cliEntry, ...args],
          env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
        };
      }
    }
    const comSpec = process.env.ComSpec || "cmd.exe";
    return { bin: comSpec, args: ["/d", "/c", bin, ...args], env };
  }
  return { bin, args, env };
}

async function execCliCommand(bin, args, { cwd, timeoutMs = 20_000 } = {}) {
  const resolved = resolveCliInvocation(bin, args);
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

function spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine, wholeDocument = false, onDone }) {
  const resolved = resolveCliInvocation(bin, args);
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
  const state = { sessionId: "", finalMessage: "" };

  const handleChunk = text => {
    stdoutBuf += text;
    if (wholeDocument) return;
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (parseLine) parseLine(line, state);
    }
    if (state.sessionId) {
      const cur = store.getTask(taskId);
      if (cur && !cur.sessionId) {
        store.updateTask(taskId, { sessionId: state.sessionId });
      }
    }
  };

  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", handleChunk);
  child.stderr?.resume();

  child.once("error", (err) => {
    store.updateTask(taskId, {
      status: "failed",
      statusMessage: err.message,
      error: { code: -32000, message: err.message },
      pid: null,
    });
  });

  child.once("close", (code) => {
    if (stdoutBuf.trim() && parseLine) {
      parseLine(stdoutBuf.trim(), state);
    }
    const latest = store.getTask(taskId);
    if (!latest || latest.status === "cancelled") {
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
} = {}) {
  const findBin = () => (typeof findBinOverride === "function" ? findBinOverride() : findExecutable(["codex"]));
  const runExecCli = typeof execCliOverride === "function" ? execCliOverride : execCliCommand;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  let cachedQueueBin = "";
  let cachedQueueSupport = false;
  const detectQueueSupport = (bin) => {
    if (!bin) return false;
    if (typeof probeQueueOverride === "function") return Boolean(probeQueueOverride(bin));
    if (cachedQueueBin === bin) return cachedQueueSupport;
    let supported = false;
    try {
      const resolved = resolveCliInvocation(bin, ["queue", "--help"]);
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
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".codex");
      const queueReady = detectQueueSupport(bin);
      return {
        engine: "codex",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        foregroundPush: Boolean(bin && queueReady),
        queueSupported: Boolean(bin && queueReady),
        transport: bin ? (queueReady ? "codex_queue" : "codex_exec_resume") : "none",
        foregroundHint: bin
          ? queueReady
            ? "Native thread queue via codex queue --resume (falls back to codex exec resume)"
            : "Background resume via codex exec resume"
          : "Codex CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin
          ? queueReady
            ? `Codex CLI detected with native queue (${path.basename(bin)})`
            : `Codex CLI detected (${path.basename(bin)})`
          : "Codex CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const args = ["exec", "--json", "--skip-git-repo-check"];
      if (model) args.push("-m", model);
      if (cwd) args.push("-C", cwd);
      args.push(prompt);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Codex CLI task started",
        remoteStopSupported: true,
        transport: "codex_exec",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");

      if (detectQueueSupport(bin)) {
        const queueArgs = ["queue", "--thread", targetId, "--message", message, "--resume"];
        if (cwd) queueArgs.push("-C", cwd);
        try {
          const { stdout, stderr } = await runExecCli(bin, queueArgs, { cwd, timeoutMs: 15_000 });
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

      const args = ["exec", "resume", "--skip-git-repo-check", targetId, "--json", message];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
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

export function createClaudeAdapter({ findBin: findBinOverride, spawnCli: spawnCliOverride } = {}) {
  const findBin = () => (typeof findBinOverride === "function" ? findBinOverride() : findExecutable(["claude"]));
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;
  const parseClaudeLine = (line, state) => {
    try {
      const obj = JSON.parse(line);
      if (obj.session_id) state.sessionId = String(obj.session_id);
      if (obj.type === "result" && typeof obj.result === "string") {
        state.finalMessage = obj.result;
      }
    } catch {
      // Non-JSON line.
    }
  };

  return {
    name: "claude",
    supportsPush: true,
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".claude");
      return {
        engine: "claude",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        foregroundPush: false,
        queueSupported: false,
        transport: bin ? "claude_cli" : "none",
        foregroundHint: bin
          ? "Background resume via claude --resume"
          : "Claude Code CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `Claude Code CLI detected (${path.basename(bin)})` : "Claude Code CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const args = ["-p", prompt, "--output-format", "stream-json", "--verbose"];
      if (model) args.push("--model", model);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Claude Code CLI task started",
        remoteStopSupported: true,
        transport: "claude_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const args = ["-p", message, "--resume", targetId, "--output-format", "stream-json", "--verbose"];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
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

export function createGeminiCliAdapter({ findBin: findBinOverride, spawnCli: spawnCliOverride } = {}) {
  const findBin = () => (typeof findBinOverride === "function" ? findBinOverride() : findExecutable(["gemini"]));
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
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".gemini");
      return {
        engine: "gemini",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        foregroundPush: false,
        queueSupported: false,
        transport: bin ? "gemini_cli" : "none",
        foregroundHint: bin
          ? "Background resume via gemini --resume"
          : "Gemini CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `Gemini CLI detected (${path.basename(bin)})` : "Gemini CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Gemini CLI is not installed on this machine.");
      const args = ["-p", prompt, "--output-format", "json"];
      if (model) args.push("-m", model);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseGeminiLine, wholeDocument: true });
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
} = {}) {
  const findBin = () => (typeof findBinOverride === "function" ? findBinOverride() : findExecutable(["opencode"]));
  const runFetch = typeof fetchOverride === "function" ? fetchOverride : fetch;
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

  const candidateUrls = () => {
    if (Array.isArray(serverUrlsOverride)) return serverUrlsOverride.filter(Boolean);
    const envUrl = String(process.env.OPENCODE_SERVER_URL || process.env.OPENCODE_URL || "").trim();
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
    async refreshProbe() {
      await probeServerUrl({ force: true });
    },
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".local", "share", "opencode");
      const envUrl = String(process.env.OPENCODE_SERVER_URL || process.env.OPENCODE_URL || "").trim().replace(/\/+$/, "");
      const activeUrl = cachedServerUrl || (cachedServerAt === 0 ? envUrl : "");
      const available = Boolean(activeUrl || bin);
      return {
        engine: "opencode",
        available,
        installed: Boolean(bin || activeUrl || existsSync(dataDir)),
        running: Boolean(activeUrl),
        supportsPush: available,
        foregroundPush: Boolean(activeUrl),
        queueSupported: Boolean(activeUrl),
        transport: activeUrl ? "opencode_http" : bin ? "opencode_cli" : "none",
        foregroundHint: activeUrl
          ? `Live foreground push via OpenCode HTTP server (${activeUrl})`
          : bin
          ? "Background execution via opencode run (start opencode serve/web for live foreground push)"
          : "OpenCode not installed",
        executable: bin || activeUrl || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: activeUrl
          ? `OpenCode server active at ${activeUrl}`
          : bin
          ? `OpenCode CLI detected (${path.basename(bin)})`
          : "OpenCode not installed",
      };
    },
    async dispatch({ prompt, cwd, title = "", taskId, store }) {
      const activeUrl = await probeServerUrl();
      if (activeUrl) {
        try {
          const createRes = await runFetch(`${activeUrl}/session`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify(title ? { title } : {}),
          });
          if (createRes.ok) {
            const created = await createRes.json().catch(() => ({}));
            const sessionId = String(created?.id || created?.sessionID || "").trim();
            if (sessionId) {
              const msgRes = await runFetch(`${activeUrl}/session/${encodeURIComponent(sessionId)}/message`, {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ parts: [{ type: "text", text: prompt }] }),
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
      if (!bin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      const args = ["run", "--format", "json", prompt];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseOpenCodeLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "OpenCode CLI task started",
        remoteStopSupported: true,
        transport: "opencode_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const activeUrl = await probeServerUrl();
      if (activeUrl && targetId) {
        try {
          const res = await runFetch(`${activeUrl}/session/${encodeURIComponent(targetId)}/message`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ parts: [{ type: "text", text: message }] }),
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
      if (!bin) throw new Error("OpenCode server is offline and opencode CLI is not installed.");
      const args = ["run", "--session", targetId, "--format", "json", message];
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

export function createDshAdapter({ findBin: findBinOverride, spawnCli: spawnCliOverride } = {}) {
  const findBin = () => {
    if (typeof findBinOverride === "function") return findBinOverride();
    const extras =
      PLATFORM === "win32"
        ? [
            process.env.LOCALAPPDATA
              ? path.join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd")
              : "",
          ]
        : ["/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"];
    return findExecutable(["dsh"], extras);
  };
  const runSpawnCli = typeof spawnCliOverride === "function" ? spawnCliOverride : spawnAsyncCli;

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
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".dsh", "sessions");
      return {
        engine: "dsh",
        available: Boolean(bin),
        installed: Boolean(bin || existsSync(dataDir)),
        running: false,
        supportsPush: Boolean(bin),
        foregroundPush: false,
        queueSupported: false,
        transport: bin ? "dsh_cli" : "none",
        foregroundHint: bin
          ? "Headless CLI resume via dsh --profile headless --session-id"
          : "DSH CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `DSH CLI detected (${path.basename(bin)})` : "DSH CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("DSH CLI is not installed on this machine.");
      const args = ["--profile", "headless", "--json", prompt];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseDshLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "DSH headless task started",
        remoteStopSupported: true,
        transport: "dsh_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("DSH CLI is not installed on this machine.");
      const args = ["--profile", "headless", "--session-id", targetId, "--json", message];
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseDshLine });
      return {
        delivered: true,
        transport: "dsh_cli",
        foregroundVisible: false,
        pid: child.pid || null,
      };
    },
    async inspect(task) {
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
      const killed = task.pid ? await killProcessTree(task.pid) : false;
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

export function createWorkBuddyAdapter({ findBin: findBinOverride, spawnCli: spawnCliOverride } = {}) {
  const findBin = () =>
    typeof findBinOverride === "function" ? findBinOverride() : findExecutable(["codebuddy", "cbc"]);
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
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".workbuddy");
      return {
        engine: "workbuddy",
        available: Boolean(bin),
        installed: Boolean(bin || existsSync(dataDir)),
        running: false,
        supportsPush: Boolean(bin),
        foregroundPush: false,
        queueSupported: false,
        transport: bin ? "codebuddy_cli" : "none",
        foregroundHint: bin
          ? "Background resume via codebuddy -p --resume"
          : "CodeBuddy CLI not installed",
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `CodeBuddy CLI detected (${path.basename(bin)})` : "WorkBuddy / CodeBuddy CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("CodeBuddy CLI is not installed on this machine.");
      const args = ["-p", "--output-format", "stream-json"];
      if (model) args.push("--model", model);
      args.push(prompt);
      const child = runSpawnCli({ bin, args, cwd, taskId, store, parseLine: parseCodeBuddyLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "CodeBuddy CLI task started",
        remoteStopSupported: true,
        transport: "codebuddy_cli",
        foregroundVisible: false,
      };
    },
    async pushMessage({ targetId, message, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("CodeBuddy CLI is not installed on this machine.");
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

export function discoveryProvider(name, dataDir, candidates = []) {
  return {
    name,
    supportsPush: false,
    probe() {
      const executable = findExecutable([name], candidates);
      const installed = Boolean(executable || existsSync(dataDir));
      return {
        engine: name,
        installed,
        running: false,
        available: false,
        supportsPush: false,
        foregroundPush: false,
        queueSupported: false,
        transport: "inbox",
        foregroundHint: "Closed IDE without official external push IPC; use registered inbox or LocalMCP /ui",
        detail: "Discovery only; use registered inbox or LocalMCP /ui",
        dataDir: existsSync(dataDir) ? dataDir : "",
        executable,
      };
    },
  };
}

export function createDefaultProviders() {
  const home = os.homedir();
  const list = [
    createAntigravityAdapter(),
    createCodexAdapter(),
    createClaudeAdapter(),
    createGeminiCliAdapter(),
    createOpenCodeAdapter(),
    createDshAdapter(),
    createWorkBuddyAdapter(),
    discoveryProvider("cursor", path.join(home, ".cursor")),
    discoveryProvider("windsurf", path.join(home, ".codeium", "windsurf")),
    discoveryProvider("zcode", path.join(home, ".zcode")),
  ];
  return new Map(list.map((p) => [p.name, p]));
}
