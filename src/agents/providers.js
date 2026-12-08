import { execFile, spawn } from "node:child_process";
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
      const available = Boolean(agyCli || agentApiReady);
      return {
        engine: "antigravity",
        available,
        installed: Boolean(agyCli || lsExe),
        running: Boolean(hub),
        supportsPush: available,
        hasAgyCli: Boolean(agyCli),
        executable: agyCli || lsExe || "",
        dataDir: resolveAntigravityDaemonDir(),
        transport: agyCli ? "agy_cli" : agentApiReady ? "agentapi" : "none",
        detail: agyCli && agentApiReady
          ? "Antigravity desktop agentapi & agy CLI ready"
          : agyCli
          ? "Antigravity agy CLI ready"
          : agentApiReady
          ? "Active Antigravity daemon ready (agentapi)"
          : lsExe
          ? "Antigravity installed but daemon not running"
          : "Antigravity not installed",
      };
    },

    listSessions({ limit = 10 } = {}) {
      const brainDir = resolveBrainDir();
      if (!existsSync(brainDir)) return [];
      const pushReady = Boolean(findAgyCli() || (findLsExe() && findActiveHub()));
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
          agentId: `ag:${d.id.slice(0, 8)}`,
          sessionId: d.id,
          engine: "antigravity",
          status: busyState,
          supportsPush: pushReady,
          updatedAt: new Date(mtimeMs || d.mtimeMs).toISOString(),
          preview: inferred.summary.slice(0, 140),
        };
      });
    },

    async dispatch({ prompt, cwd, title = "MCP Agent Task", model = "", profile = "", mode = "", taskId, store }) {
      const agyCli = findAgyCli();
      if (agyCli && taskId && store) {
        try {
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
          };
        } catch (err) {
          const agentApiReady = Boolean(findLsExe() && findActiveHub());
          if (!agentApiReady) throw err;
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
        statusMessage: `Antigravity conversation started (${sessionId.slice(0, 8)})`,
        remoteStopSupported: false,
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

    async pushMessage({ targetId, title = "External Notification", message, cwd = "", model = "", taskId = null, store = null }) {
      const baseline = captureTranscriptBaseline(targetId, resolveBrainDir(), getNow());
      const agentApiReady = Boolean(findLsExe() && findActiveHub());
      const agyCli = findAgyCli();

      if (targetId && agentApiReady) {
        try {
          const { stdout, stderr } = await runAgentApi(
            ["send-message", `--title=${title || "External Notification"}`, targetId, message],
            20_000
          );
          return {
            delivered: true,
            transport: "agentapi",
            output: `${stdout}\n${stderr}`.trim().slice(0, 400),
            baseline,
          };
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
            pid: child.pid,
            output: `Dispatched follow-up via agy CLI (pid=${child.pid})`,
            baseline,
          };
        }
        throw new Error("Antigravity agy CLI failed to spawn.");
      }

      const { stdout, stderr } = await runAgentApi(
        ["send-message", `--title=${title || "External Notification"}`, targetId, message],
        20_000
      );
      return {
        delivered: true,
        transport: "agentapi",
        output: `${stdout}\n${stderr}`.trim().slice(0, 400),
        baseline,
      };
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

function spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine, wholeDocument = false, onDone }) {
  if (PLATFORM === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    const name = path.basename(bin, path.extname(bin)).toLowerCase();
    const packages = { codex: "@openai/codex", gemini: "@google/gemini-cli", claude: "@anthropic-ai/claude-code" };
    const dir = path.join(path.dirname(bin), "node_modules", packages[name]);
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    const entry = path.resolve(dir, typeof pkg.bin === "string" ? pkg.bin : pkg.bin[name]);
    if (!/\.(?:mjs|cjs|js)$/i.test(entry)) throw new Error("Expected an installed CLI JavaScript entry point.");
    args = [entry, ...args];
    bin = process.execPath;
  }
  const child = spawn(bin, args, {
    cwd,
    shell: false,
    detached: PLATFORM !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    env: { ...childEnvironment(), FORCE_COLOR: "0" },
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

function createCodexAdapter() {
  const findBin = () => findExecutable(["codex"]);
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
      return {
        engine: "codex",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: Boolean(bin),
        executable: bin || "",
        dataDir: existsSync(dataDir) ? dataDir : "",
        detail: bin ? `Codex CLI detected (${path.basename(bin)})` : "Codex CLI not installed",
      };
    },
    async dispatch({ prompt, cwd, model, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const args = ["exec", "--json"];
      if (model) args.push("-m", model);
      if (cwd) args.push("-C", cwd);
      args.push(prompt);
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Codex CLI task started",
        remoteStopSupported: true,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Codex CLI is not installed on this machine.");
      const args = ["exec", "resume", targetId, "--json", message];
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseCodexLine });
      return { delivered: true, pid: child.pid || null };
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
      return { processKilled: killed, remoteStopSupported: true };
    },
  };
}

function createClaudeAdapter() {
  const findBin = () => findExecutable(["claude"]);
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
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Claude Code CLI task started",
        remoteStopSupported: true,
      };
    },
    async pushMessage({ targetId, message, cwd, taskId, store }) {
      const bin = findBin();
      if (!bin) throw new Error("Claude Code CLI is not installed on this machine.");
      const args = ["-p", message, "--resume", targetId, "--output-format", "stream-json", "--verbose"];
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseClaudeLine });
      return { delivered: true, pid: child.pid || null };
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

function createGeminiCliAdapter() {
  const findBin = () => findExecutable(["gemini"]);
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
    supportsPush: false,
    probe() {
      const bin = findBin();
      const dataDir = path.join(os.homedir(), ".gemini");
      return {
        engine: "gemini",
        available: Boolean(bin),
        installed: Boolean(bin),
        running: false,
        supportsPush: false,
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
      const child = spawnAsyncCli({ bin, args, cwd, taskId, store, parseLine: parseGeminiLine, wholeDocument: true });
      return {
        pid: child.pid || null,
        status: "working",
        statusMessage: "Gemini CLI task started",
        remoteStopSupported: true,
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

function discoveryProvider(name, dataDir, candidates = []) {
  return {
    name,
    probe() {
      const executable = findExecutable([name], candidates);
      return { engine: name, installed: Boolean(executable || existsSync(dataDir)), running: false,
        available: false, supportsPush: false, detail: "Discovery only; use a registered inbox for dispatch", dataDir, executable };
    },
  };
}

export function createDefaultProviders() {
  const list = [
    createAntigravityAdapter(),
    createCodexAdapter(),
    createClaudeAdapter(),
    createGeminiCliAdapter(),
    discoveryProvider("dsh", path.join(os.homedir(), ".dsh", "sessions"), process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd")] : []),
    discoveryProvider("workbuddy", path.join(os.homedir(), ".workbuddy")),
  ];
  return new Map(list.map((p) => [p.name, p]));
}
