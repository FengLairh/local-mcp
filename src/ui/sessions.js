import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);

import {
  discoverAgentProjects,
  normalizeProjectPathKey,
  readAntigravityWorkspaceMap,
  readZCodeProjectIndexMap,
} from "../agents/projects.js";
import { isPidAlive, isUuid, killProcessTree } from "../agents/providers.js";
import { sanitizeSensitiveText } from "../agents/store.js";
import { listArmedEngineSessions, readArmedEngineSession, readArmedZCodeSession } from "../agents/zcode-inbox.js";

const ACTIVE_MTIME_WINDOW_MS = 85_000;
const MAX_SESSIONS_PER_ENGINE = 24;

function readByteSlice(filePath, offset, length) {
  let fd = -1;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    if (st.size <= 0) return { text: "", size: 0, mtimeMs: st.mtimeMs };
    const start = offset < 0 ? Math.max(0, st.size + offset) : Math.min(offset, st.size);
    const toRead = Math.min(length, Math.max(0, st.size - start));
    if (toRead <= 0) return { text: "", size: st.size, mtimeMs: st.mtimeMs };
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, start);
    return {
      text: buf.subarray(0, bytesRead).toString("utf8"),
      size: st.size,
      mtimeMs: st.mtimeMs,
      truncatedHead: start > 0,
    };
  } catch {
    return { text: "", size: 0, mtimeMs: 0, truncatedHead: false };
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

function readJsonLinesWindow(filePath, { headBytes = 32768, tailBytes = 98304 } = {}) {
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return { headLines: [], tailLines: [], mtimeMs: 0, size: 0 };
  }
  if (st.size <= headBytes + tailBytes) {
    const whole = readByteSlice(filePath, 0, st.size);
    const lines = whole.text.split(/\r?\n/).filter(Boolean);
    return { headLines: lines, tailLines: lines, mtimeMs: st.mtimeMs, size: st.size };
  }
  const head = readByteSlice(filePath, 0, headBytes);
  const tail = readByteSlice(filePath, -tailBytes, tailBytes);
  const headRaw = head.text.split(/\r?\n/);
  headRaw.pop();
  const tailRaw = tail.text.split(/\r?\n/);
  if (tail.truncatedHead) tailRaw.shift();
  return {
    headLines: headRaw.filter(Boolean),
    tailLines: tailRaw.filter(Boolean),
    mtimeMs: st.mtimeMs,
    size: st.size,
  };
}

function stripInjectedXml(raw) {
  let text = String(raw || "");
  text = text.replace(
    /<(?:system-reminder|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions|EPHEMERAL_MESSAGE)>[\s\S]*?<\/(?:system-reminder|SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions|EPHEMERAL_MESSAGE)>/gi,
    ""
  );
  text = text.replace(/^#\s*AGENTS\.md instructions for[^\n]*\n[\s\S]*?<\/INSTRUCTIONS>\s*/i, "");
  text = text.replace(/^Time sampled while preparing turn \d+[^\n]*(?:\nBrowser time zone[^\n]*)?(?:\nElapsed since[^\n]*)?\s*/i, "");
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) text = reqMatch[1];
  return sanitizeSensitiveText(text).trim();
}

function summarizeTitle(text, fallback = "") {
  const clean = stripInjectedXml(text)
    .replace(/^\[Task [^\]]+\]\s*/i, "")
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return fallback;
  return clean.length > 54 ? `${clean.slice(0, 54)}...` : clean;
}

function extractContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const item of content) {
    if (typeof item === "string") {
      parts.push(item);
    } else if (item && typeof item === "object") {
      if (
        (item.type === "text" || item.type === "input_text" || item.type === "output_text") &&
        typeof item.text === "string"
      ) {
        parts.push(item.text);
      }
    }
  }
  return parts.join("\n");
}

const DETAIL_PRIORITY_KEYS = [
  "description",
  "title",
  "objective",
  "task",
  "question",
  "command",
  "cmd",
  "script",
  "query",
  "queries",
  "pattern",
  "url",
  "file_path",
  "TargetFile",
  "AbsolutePath",
  "DirectoryPath",
  "SearchPath",
  "SearchDirectory",
  "path",
  "target",
  "agent",
  "action",
  "prompt",
  "message",
];

function classifyToolVariant(rawName) {
  const raw = String(rawName || "tool").trim();
  const base = raw.includes(":") ? raw.split(":").pop() : raw.includes("__") ? raw.split("__").pop() : raw;
  const n = base.toLowerCase();

  if (
    n === "read" ||
    n === "read_file" ||
    n === "read_image" ||
    n === "view_file" ||
    n === "list_directory" ||
    n === "list_dir" ||
    n === "computer_status" ||
    n.endsWith("_inspect") ||
    n === "get_goal" ||
    n === "schedule_list" ||
    n === "schedule_view" ||
    n === "job_list" ||
    n === "job_output" ||
    n === "terminal_read" ||
    n === "terminal_list"
  ) {
    return "read";
  }
  if (
    n === "edit" ||
    n === "edit_file" ||
    n === "apply_patch" ||
    n === "replace_file_content" ||
    n === "multi_replace_file_content" ||
    n === "multi_edit" ||
    n === "notebook_edit" ||
    n === "delete_file" ||
    n === "move_file"
  ) {
    return "edit";
  }
  if (n === "write" || n === "write_file" || n === "write_to_file" || n === "transfer_file") {
    return "write";
  }
  if (
    n === "bash" ||
    n === "pwsh" ||
    n === "shell" ||
    n === "run_shell" ||
    n === "run_powershell" ||
    n === "run_command" ||
    n === "exec_command" ||
    n === "write_stdin" ||
    n === "local_shell_call" ||
    n === "code_diagnostics" ||
    n === "run_code" ||
    n === "cua_run_code" ||
    n === "terminal_open"
  ) {
    return "bash";
  }
  if (
    n === "grep" ||
    n === "glob" ||
    n === "search_files" ||
    n === "find_by_name" ||
    n === "grep_search" ||
    n === "cache_search"
  ) {
    return "search";
  }
  if (
    n === "web_search" ||
    n === "web_fetch" ||
    n === "multi_search" ||
    n === "platform_search" ||
    n === "advanced_search" ||
    n === "domain_search" ||
    n === "video_search" ||
    n === "research" ||
    n === "weather" ||
    n === "search" ||
    n === "browse"
  ) {
    return "web";
  }
  if (
    n === "subagent" ||
    n === "subagent_fork" ||
    n.startsWith("agent_") ||
    n === "send_message" ||
    n === "list_agents" ||
    n === "wait_agent" ||
    n === "spawn_teammate" ||
    n === "workflow" ||
    n === "invoke_subagent"
  ) {
    return "agent";
  }
  if (n === "todo_write" || n === "update_plan" || n === "create_goal" || n === "update_goal") {
    return "todo";
  }
  if (n === "ask_user_question" || n === "ask_question" || n === "request_user_input") {
    return "ask";
  }
  return "others";
}

function parseArgsSafe(rawArgs) {
  if (!rawArgs) return { obj: null, rawText: "" };
  if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    try {
      return { obj: rawArgs, rawText: JSON.stringify(rawArgs, null, 2) };
    } catch {
      return { obj: rawArgs, rawText: "" };
    }
  }
  const str = String(rawArgs).trim();
  if (!str) return { obj: null, rawText: "" };
  if (str.startsWith("{")) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { obj: parsed, rawText: str };
      }
    } catch {}
  }
  return { obj: null, rawText: str };
}

function formatCompactPath(filePath, cwd = "") {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const normRaw = raw.replace(/\\/g, "/");
  const normCwd = String(cwd || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (normCwd && normRaw.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
    return normRaw.slice(normCwd.length + 1);
  }
  const parts = normRaw.split("/").filter(Boolean);
  if (parts.length <= 3) return normRaw;
  return `.../${parts.slice(-3).join("/")}`;
}

function extractPatchMeta(patchText, cwd = "") {
  const lines = String(patchText || "").replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    const m1 = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/);
    const m2 = !m1 ? line.match(/^\+\+\+\s+(?:b\/)?(.+)$/) : null;
    const target = (m1?.[1] || m2?.[1] || "").trim();
    if (target && target !== "/dev/null") {
      const cleanTarget = formatCompactPath(target, cwd);
      if (cleanTarget && !files.includes(cleanTarget)) files.push(cleanTarget);
    }
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return {
    files,
    added,
    removed,
    preview: lines.slice(0, 48).join("\n").slice(0, 1600),
  };
}

function buildEditDiffPreview(oldStr, newStr) {
  const oldLines = String(oldStr || "").replace(/\r\n/g, "\n").split("\n");
  const newLines = String(newStr || "").replace(/\r\n/g, "\n").split("\n");
  const removed = oldStr ? oldLines.length : 0;
  const added = newStr ? newLines.length : 0;
  const previewLines = [];
  for (const l of oldLines.slice(0, 18)) previewLines.push(`-${l}`);
  if (oldLines.length > 18) previewLines.push(`... (-${oldLines.length - 18} lines)`);
  for (const l of newLines.slice(0, 22)) previewLines.push(`+${l}`);
  if (newLines.length > 22) previewLines.push(`... (+${newLines.length - 22} lines)`);
  return {
    added,
    removed,
    preview: previewLines.join("\n").slice(0, 1600),
  };
}

function extractExitCode(outputText, metaDetail = "") {
  const combined = `${metaDetail || ""}\n${outputText || ""}`;
  const m =
    combined.match(/\[exit code:\s*(-?\d+)\]/i) ||
    combined.match(/\bexit code:\s*(-?\d+)\b/i) ||
    combined.match(/Process exited with code\s+(-?\d+)/i) ||
    combined.match(/"exit_?code"\s*:\s*(-?\d+)/i);
  if (!m) return null;
  const code = Number(m[1]);
  return Number.isFinite(code) ? code : null;
}

function cleanToolOutput(rawOutput) {
  let txt = String(rawOutput || "");
  if (!txt) return "";
  // Unwrap DSH <path>...<content> wrapper cleanly if present
  const contentMatch = txt.match(/<content>\n?([\s\S]*?)(?:\n?\(End of file[^\n]*\))?\s*<\/content>/i);
  if (contentMatch) txt = contentMatch[1];
  txt = sanitizeSensitiveText(txt).trim();
  if (txt.length <= 1600) return txt;
  return `${txt.slice(0, 900)}\n...\n${txt.slice(-600)}`;
}

function normalizeToolStep(raw, cwd = "") {
  const rawName = String(raw.name || "tool").trim();
  const shortName = rawName.includes("__") ? rawName.split("__").pop() : rawName;
  const variant = classifyToolVariant(shortName);
  const { obj, rawText } = parseArgsSafe(raw.arguments ?? raw.detail ?? "");

  let summary = "";
  let suffix = "";
  let diffAdded = 0;
  let diffRemoved = 0;
  let inputPreview = "";
  let isDiff = false;

  if (variant === "read") {
    const p = obj?.file_path || obj?.path || obj?.AbsolutePath || obj?.DirectoryPath || "";
    summary = formatCompactPath(p, cwd);
    const start = obj?.offset ?? obj?.startLine ?? obj?.StartLine;
    const limit = obj?.limit ?? obj?.maxLines;
    const end = obj?.endLine ?? obj?.EndLine ?? (start && limit ? Number(start) + Number(limit) - 1 : null);
    if (start && end) suffix = `L${start}-${end}`;
    else if (start) suffix = `L${start}+`;
  } else if (variant === "edit") {
    const patchStr = obj?.patch || (!obj && rawText.includes("*** Begin Patch") ? rawText : "");
    if (patchStr) {
      const pm = extractPatchMeta(patchStr, cwd);
      summary = pm.files.slice(0, 2).join(", ") + (pm.files.length > 2 ? ` +${pm.files.length - 2}` : "");
      diffAdded = pm.added;
      diffRemoved = pm.removed;
      inputPreview = pm.preview;
      isDiff = true;
    } else {
      const p = obj?.file_path || obj?.path || obj?.TargetFile || "";
      summary = formatCompactPath(p, cwd);
      const oldS = obj?.old_string ?? obj?.TargetContent ?? "";
      const newS = obj?.new_string ?? obj?.ReplacementContent ?? obj?.content ?? "";
      if (oldS || newS) {
        const dm = buildEditDiffPreview(oldS, newS);
        diffAdded = dm.added;
        diffRemoved = dm.removed;
        inputPreview = dm.preview;
        isDiff = true;
      } else if (Array.isArray(obj?.edits) && obj.edits.length > 0) {
        suffix = `${obj.edits.length} edits`;
        const dm = buildEditDiffPreview(obj.edits[0].old_string || "", obj.edits[0].new_string || "");
        diffAdded = dm.added;
        diffRemoved = dm.removed;
        inputPreview = dm.preview;
        isDiff = true;
      }
    }
  } else if (variant === "write") {
    const p = obj?.file_path || obj?.path || obj?.TargetFile || "";
    summary = formatCompactPath(p, cwd);
    if (typeof obj?.content === "string" || typeof obj?.Content === "string") {
      const body = obj.content ?? obj.Content;
      diffAdded = body.split(/\r?\n/).length;
      inputPreview = body.slice(0, 1200);
    }
  } else if (variant === "bash") {
    const cmd =
      obj?.command ||
      obj?.cmd ||
      obj?.script ||
      obj?.CommandLine ||
      (Array.isArray(obj?.command) ? obj.command.join(" ") : "") ||
      (!obj ? rawText : "");
    const cmdStr = Array.isArray(cmd) ? cmd.join(" ") : String(cmd || "").trim();
    const desc = String(obj?.description || obj?.intent || "").trim();
    summary = (desc || cmdStr.replace(/\s+/g, " ")).slice(0, 140);
    if (cmdStr) inputPreview = `$ ${cmdStr.slice(0, 1200)}`;
  } else if (variant === "search") {
    const pat = obj?.pattern || obj?.query || obj?.Pattern || obj?.Query || "";
    const target = formatCompactPath(obj?.path || obj?.SearchPath || obj?.SearchDirectory || "", cwd);
    summary = String(pat || target || "").slice(0, 120);
    if (pat && target) suffix = target;
  } else if (variant === "web") {
    if (Array.isArray(obj?.queries) && obj.queries.length > 0) {
      summary = obj.queries.join(", ").slice(0, 130);
    } else if (obj?.query || obj?.question) {
      summary = String(obj.query || obj.question).slice(0, 130);
    } else if (obj?.url) {
      summary = String(obj.url).replace(/^https?:\/\//i, "").slice(0, 120);
    }
  } else if (variant === "todo" && Array.isArray(obj?.todos)) {
    const done = obj.todos.filter((t) => t?.status === "completed").length;
    const active = obj.todos.find((t) => t?.status === "in_progress");
    summary = active?.content ? String(active.content).slice(0, 110) : `${done}/${obj.todos.length}`;
    if (active?.content) suffix = `${done}/${obj.todos.length}`;
    inputPreview = obj.todos
      .map((t) => `[${t?.status === "completed" ? "x" : t?.status === "in_progress" ? "/" : " "}] ${t?.content || ""}`)
      .join("\n")
      .slice(0, 1200);
  } else if (variant === "ask" && Array.isArray(obj?.questions) && obj.questions[0]?.question) {
    summary = String(obj.questions[0].question).slice(0, 130);
  }

  if (!summary && obj) {
    for (const k of DETAIL_PRIORITY_KEYS) {
      const val = obj[k];
      if (typeof val === "string" && val.trim()) {
        summary = val.replace(/\s+/g, " ").trim().slice(0, 130);
        break;
      } else if (Array.isArray(val) && val.length > 0 && typeof val[0] === "string") {
        summary = val.join(", ").slice(0, 130);
        break;
      }
    }
  }
  if (!summary) {
    summary = (!obj && rawText ? rawText.replace(/\s+/g, " ").slice(0, 120) : "") || shortName;
  }

  if (!inputPreview && rawText) {
    if (obj) {
      try {
        inputPreview = sanitizeSensitiveText(JSON.stringify(obj, null, 2)).slice(0, 1200);
      } catch {
        inputPreview = sanitizeSensitiveText(rawText).slice(0, 1200);
      }
    } else {
      inputPreview = sanitizeSensitiveText(rawText).slice(0, 1200);
    }
  } else if (inputPreview) {
    inputPreview = sanitizeSensitiveText(inputPreview);
  }

  const outputPreview = cleanToolOutput(raw.output || "");
  const exitCode = raw.exitCode !== undefined && raw.exitCode !== null
    ? Number(raw.exitCode)
    : extractExitCode(raw.output || "", raw.metaDetail || "");

  let status = raw.status || "ok";
  if (raw.isError || (exitCode !== null && exitCode !== 0)) {
    status = "error";
  }

  return {
    stepKind: "tool",
    id: String(raw.id || ""),
    name: shortName,
    variant,
    summary: sanitizeSensitiveText(summary),
    suffix: sanitizeSensitiveText(suffix),
    diffAdded,
    diffRemoved,
    exitCode,
    durationMs: Number.isFinite(raw.durationMs) && raw.durationMs > 0 ? Math.round(raw.durationMs) : 0,
    status,
    isDiff,
    inputPreview,
    outputPreview,
    time: raw.time || "",
  };
}

function summarizeThinkingPreview(text) {
  const clean = stripInjectedXml(text).replace(/\*\*/g, "").trim();
  if (!clean) return "";
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim()) || clean;
  return firstLine.trim().slice(0, 120);
}

function foldTimelineItems(rawItems, opts = {}) {
  const maxItems = typeof opts === "number" ? opts : opts.maxItems || 48;
  const sessionStatus = typeof opts === "object" && opts ? opts.sessionStatus || "ready" : "ready";
  const cwd = typeof opts === "object" && opts ? opts.cwd || "" : "";

  const folded = [];
  let pendingSteps = [];
  let groupStartTime = "";
  let groupEndTime = "";
  let explicitDurationMs = 0;

  const flushProcessGroup = (hasSubsequentRecoveryOrAnswer = false) => {
    if (!pendingSteps.length) return;
    const tools = pendingSteps.filter((s) => s.stepKind === "tool");
    const thinkingSteps = pendingSteps.filter((s) => s.stepKind === "thinking");

    // Silent recovered-error denoising (DSH / Codex rule):
    // If an earlier tool failed, and a later tool succeeded or an assistant reply followed cleanly, mark intermediate errors as recovered.
    for (let i = 0; i < tools.length; i += 1) {
      if (tools[i].status === "error") {
        const laterToolOk = tools.slice(i + 1).some((t) => t.status === "ok");
        if (laterToolOk || (hasSubsequentRecoveryOrAnswer && sessionStatus !== "error")) {
          tools[i].recovered = true;
        }
      }
    }

    const catMap = new Map();
    for (const t of tools) {
      catMap.set(t.variant, (catMap.get(t.variant) || 0) + 1);
    }
    const categories = Array.from(catMap.entries())
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count);

    let durationMs = explicitDurationMs;
    if (!durationMs && groupStartTime && groupEndTime) {
      const delta = Date.parse(groupEndTime) - Date.parse(groupStartTime);
      if (Number.isFinite(delta) && delta >= 1000 && delta < 7_200_000) {
        durationMs = delta;
      }
    }
    if (!durationMs) {
      durationMs = tools.reduce((acc, t) => acc + (t.durationMs || 0), 0);
    }

    const lastStep = pendingSteps[pendingSteps.length - 1];
    const latestSummary =
      lastStep.stepKind === "tool"
        ? { variant: lastStep.variant, text: lastStep.summary }
        : { variant: "thinking", text: lastStep.preview || "" };

    const unrecoveredError = tools.some((t) => t.status === "error" && !t.recovered);

    folded.push({
      kind: "process_group",
      count: tools.length,
      stepCount: pendingSteps.length,
      thinkingCount: thinkingSteps.length,
      categories,
      durationMs,
      active: false,
      unrecoveredError,
      latestSummary,
      steps: pendingSteps.slice(-36),
      tools: tools.slice(-36),
      time: groupEndTime || groupStartTime || "",
    });

    pendingSteps = [];
    groupStartTime = "";
    groupEndTime = "";
    explicitDurationMs = 0;
  };

  for (const item of rawItems) {
    if (!item) continue;
    if (item.kind === "turn_duration" && Number.isFinite(item.durationMs) && item.durationMs > 0) {
      explicitDurationMs = Math.max(explicitDurationMs, Math.round(item.durationMs));
      continue;
    }
    if (item.kind === "thinking" || item.kind === "thought") {
      const cleanThink = stripInjectedXml(item.text || "");
      if (!cleanThink) continue;
      const itemTime = item.time || item.timestamp || "";
      if (!groupStartTime && itemTime) groupStartTime = itemTime;
      if (itemTime) groupEndTime = itemTime;
      const prevStep = pendingSteps[pendingSteps.length - 1];
      if (prevStep && prevStep.stepKind === "thinking") {
        prevStep.text = `${prevStep.text}\n\n${cleanThink}`.slice(0, 2400);
        prevStep.preview = summarizeThinkingPreview(prevStep.text);
      } else {
        pendingSteps.push({
          stepKind: "thinking",
          text: cleanThink.slice(0, 2400),
          preview: summarizeThinkingPreview(cleanThink),
          time: itemTime,
        });
      }
      continue;
    }
    if (item.kind === "tool") {
      const itemTime = item.time || item.timestamp || "";
      if (!groupStartTime && itemTime) groupStartTime = itemTime;
      if (itemTime) groupEndTime = itemTime;
      pendingSteps.push(item.stepKind === "tool" ? item : normalizeToolStep(item, cwd));
      continue;
    }

    const cleanText = stripInjectedXml(item.text || "");
    if (!cleanText) continue;

    // Assistant reply or new User input closes the current process group
    flushProcessGroup(item.kind === "assistant");

    const prev = folded[folded.length - 1];
    if (prev && prev.kind === item.kind && prev.text === cleanText) continue;
    folded.push({
      kind: item.kind,
      text: cleanText.slice(0, 8000),
      isStageReply: Boolean(item.isStageReply),
      time: item.time || "",
    });
  }

  flushProcessGroup(false);

  // If the session is currently running/waiting and the tail item is a process_group, mark it live/active!
  const tail = folded[folded.length - 1];
  if (tail && tail.kind === "process_group" && (sessionStatus === "running" || sessionStatus === "waiting")) {
    tail.active = true;
    const lastStep = tail.steps[tail.steps.length - 1];
    if (lastStep && lastStep.stepKind === "tool" && !lastStep.outputPreview && lastStep.status === "ok") {
      lastStep.status = "running";
    }
  }

  return folded.slice(-maxItems);
}

// Per-file summary memoization keyed by filePath -> { mtimeMs, summary }
const SUMMARY_CACHE = new Map();
function withSummaryCache(cacheKey, mtimeMs, needFull, compute) {
  if (!needFull) {
    const hit = SUMMARY_CACHE.get(cacheKey);
    if (hit && hit.mtimeMs === mtimeMs) {
      const summary = { ...hit.summary };
      if (summary.status === "running" && Date.now() - mtimeMs >= ACTIVE_MTIME_WINDOW_MS) {
        summary.status = "ready";
      }
      return summary;
    }
  }
  const result = compute();
  if (!needFull && result) {
    if (SUMMARY_CACHE.size > 400) SUMMARY_CACHE.clear();
    SUMMARY_CACHE.set(cacheKey, { mtimeMs, summary: { ...result } });
  }
  return result;
}

// 1. Antigravity scanner
export function scanAntigravitySessions(homeDir, detailTargetId = "") {
  const brainDir = path.join(homeDir, ".gemini", "antigravity", "brain");
  if (!existsSync(brainDir)) return [];
  let dirs = [];
  try {
    dirs = readdirSync(brainDir)
      .filter((name) => isUuid(name))
      .map((name) => {
        const full = path.join(brainDir, name);
        const logCompact = path.join(full, ".system_generated", "logs", "transcript.jsonl");
        const logFull = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
        const logFile = existsSync(logCompact) ? logCompact : existsSync(logFull) ? logFull : "";
        const st = statSync(logFile || full);
        return { id: name, full, logFile, mtimeMs: st.mtimeMs };
      })
      .filter((d) => d.logFile)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_SESSIONS_PER_ENGINE);
  } catch {
    return [];
  }

  const wsMap = readAntigravityWorkspaceMap(homeDir);
  return dirs.map((d) => {
    const wsInfo = wsMap.get(d.id);
    const needFull = detailTargetId === `antigravity:${d.id}`;
    return withSummaryCache(`ag:${d.logFile}`, d.mtimeMs, needFull, () => {
      const win = readJsonLinesWindow(d.logFile, {
        headBytes: 32768,
        tailBytes: needFull ? 163840 : 32768,
      });
      let title = "";
      for (const line of win.headLines) {
        try {
          const obj = JSON.parse(line);
          if (obj.source === "USER" || obj.type === "USER_INPUT" || (obj.type === "GENERIC" && obj.source === "USER")) {
            title = summarizeTitle(obj.content);
            if (title) break;
          }
        } catch {}
      }

      const entries = [];
      for (const line of win.tailLines) {
        try { entries.push(JSON.parse(line)); } catch {}
      }
      const last = entries[entries.length - 1];
      const ageMs = Date.now() - win.mtimeMs;
      let status = "ready";
      let preview = "";

      for (let i = entries.length - 1; i >= 0; i--) {
        const c = stripInjectedXml(entries[i]?.content || "");
        if (c) {
          preview = c.replace(/\s+/g, " ").slice(0, 140);
          break;
        }
      }

      if (last) {
        const toolCalls = Array.isArray(last.tool_calls) ? last.tool_calls : [];
        const hasAsk = toolCalls.some((tc) => tc?.name === "ask_question");
        if (hasAsk && ageMs < 86_400_000) {
          status = "waiting";
        } else if (
          ageMs < ACTIVE_MTIME_WINDOW_MS &&
          !(last.type === "PLANNER_RESPONSE" && toolCalls.length === 0 && last.status === "DONE")
        ) {
          status = "running";
        }
      }

      let timeline = undefined;
      if (needFull) {
        const rawItems = [];
        const toolMap = new Map();
        for (const e of entries) {
          const time = e.created_at || "";
          if (e.source === "USER" || e.type === "USER_INPUT") {
            rawItems.push({ kind: "user", text: e.content || "", time });
          } else if (e.type === "PLANNER_RESPONSE") {
            if (e.thought || e.thinking) {
              rawItems.push({ kind: "thinking", text: e.thought || e.thinking, time });
            }
            const tcs = Array.isArray(e.tool_calls) ? e.tool_calls : [];
            if (e.content) {
              rawItems.push({
                kind: "assistant",
                text: e.content,
                isStageReply: tcs.length > 0,
                time,
              });
            }
            for (const tc of tcs) {
              const step = normalizeToolStep(
                {
                  id: tc?.id || "",
                  name: tc?.name || "tool",
                  arguments: tc?.args ?? tc?.arguments ?? "",
                  time,
                },
                ""
              );
              rawItems.push({ kind: "tool", ...step });
              if (step.id) toolMap.set(step.id, step);
            }
          } else if ((e.type === "TOOL_RESPONSE" || e.source === "TOOL") && e.tool_call_id) {
            const target = toolMap.get(String(e.tool_call_id));
            if (target) {
              target.outputPreview = cleanToolOutput(e.content || e.output || "");
              if (e.is_error || e.status === "ERROR") target.status = "error";
            }
          }
        }
        timeline = foldTimelineItems(rawItems, { sessionStatus: status });
      }

      if (!title) title = summarizeTitle(preview, `会话 ${d.id.slice(0, 8)}`);

      const resolvedCwd = wsInfo?.cwd || "";
      return {
        id: `antigravity:${d.id}`,
        sessionId: d.id,
        engine: "antigravity",
        title,
        cwd: resolvedCwd,
        ...(wsInfo?.projectName ? { projectName: wsInfo.projectName } : resolvedCwd ? { projectName: path.basename(resolvedCwd) } : {}),
        status,
        updatedAt: new Date(win.mtimeMs).toISOString(),
        mtimeMs: win.mtimeMs,
        preview,
        canReply: true,
        canStop: false,
        timeline,
      };
    });
  });
}

// 2. Codex scanner (handles 100MB+ rollout JSONL via bounded byte slices)
function listRecentCodexFiles(codexRoot, limit = MAX_SESSIONS_PER_ENGINE) {
  const out = [];
  if (!existsSync(codexRoot)) return out;
  try {
    const years = readdirSync(codexRoot).filter((x) => /^\d{4}$/.test(x)).sort().reverse();
    for (const y of years) {
      const yDir = path.join(codexRoot, y);
      const months = readdirSync(yDir).filter((x) => /^\d{2}$/.test(x)).sort().reverse();
      for (const m of months) {
        const mDir = path.join(yDir, m);
        const days = readdirSync(mDir).filter((x) => /^\d{2}$/.test(x)).sort().reverse();
        for (const d of days) {
          const dDir = path.join(mDir, d);
          const files = readdirSync(dDir)
            .filter((f) => f.endsWith(".jsonl"))
            .map((f) => {
              const full = path.join(dDir, f);
              const st = statSync(full);
              return { full, name: f, mtimeMs: st.mtimeMs };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
          for (const item of files) {
            out.push(item);
            if (out.length >= limit) return out;
          }
        }
      }
    }
  } catch {}
  return out;
}

function extractCodexHeadMeta(filePath, fileName) {
  const slice = readByteSlice(filePath, 0, 4096).text;
  const sidMatch = slice.match(/"session_id"\s*:\s*"([^"]+)"/) || slice.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i);
  const cwdMatch = slice.match(/"cwd"\s*:\s*"((?:\\.|[^"\\])*)"/);
  let cwd = "";
  if (cwdMatch) {
    try { cwd = JSON.parse(`"${cwdMatch[1]}"`); } catch { cwd = cwdMatch[1]; }
  }
  const fnUuid = fileName.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  const sessionId = sidMatch ? sidMatch[1] : fnUuid ? fnUuid[1] : fileName.replace(/\.jsonl$/i, "");
  return { sessionId, cwd };
}

export function scanCodexSessions(homeDir, detailTargetId = "") {
  const codexRoot = path.join(homeDir, ".codex", "sessions");
  const files = listRecentCodexFiles(codexRoot, MAX_SESSIONS_PER_ENGINE);
  return files.map((f) => {
    const { sessionId, cwd } = extractCodexHeadMeta(f.full, f.name);
    const fullId = `codex:${sessionId}`;
    const needFull = detailTargetId === fullId;
    return withSummaryCache(`codex:${f.full}`, f.mtimeMs, needFull, () => {
      const headChunk = readByteSlice(f.full, 0, 229376).text;
      const headLines = headChunk.split(/\r?\n/);
      headLines.pop();
      const tailBytes = needFull ? 262144 : 65536;
      const tailSlice = readByteSlice(f.full, -tailBytes, tailBytes);
      const tailLines = tailSlice.text.split(/\r?\n/);
      if (tailSlice.truncatedHead) tailLines.shift();

      let title = "";
      for (let idx = 1; idx < headLines.length; idx++) {
        const line = headLines[idx];
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === "event_msg" && obj.payload?.type === "user_message" && obj.payload?.message) {
            const cand = summarizeTitle(obj.payload.message);
            if (cand) { title = cand; break; }
          }
          if (obj.type === "response_item" && obj.payload?.type === "message" && obj.payload?.role === "user") {
            const cand = summarizeTitle(extractContentText(obj.payload.content));
            if (cand) { title = cand; break; }
          }
        } catch {}
      }

      let lastMeaningfulType = "";
      let preview = "";
      let model = "";
      let contextTokens = 0;
      let contextWindow = 0;
      let quotaPct = null;
      let quotaLabel = "";
      const rawItems = [];
      const callMap = new Map();

      for (const line of tailLines) {
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          const time = obj.timestamp || "";
          if (obj.type === "turn_context" && obj.payload) {
            const m = obj.payload.model || obj.payload.collaboration_mode?.settings?.model;
            if (m) model = String(m);
          } else if (obj.type === "event_msg" && obj.payload?.type === "token_count") {
            const info = obj.payload.info;
            const lastU = info?.last_token_usage || info?.total_token_usage;
            if (lastU && Number.isFinite(Number(lastU.total_tokens))) {
              contextTokens = Number(lastU.total_tokens);
            } else if (lastU && Number.isFinite(Number(lastU.input_tokens))) {
              contextTokens = Number(lastU.input_tokens) + Number(lastU.cached_input_tokens || 0);
            }
            if (Number.isFinite(Number(info?.model_context_window)) && Number(info.model_context_window) > 0) {
              contextWindow = Number(info.model_context_window);
            }
            const rl = obj.payload.rate_limits;
            if (rl?.primary && Number.isFinite(Number(rl.primary.used_percent))) {
              quotaPct = Math.round(Number(rl.primary.used_percent));
              const sec = rl.secondary && Number.isFinite(Number(rl.secondary.used_percent))
                ? ` / 7d ${Math.round(Number(rl.secondary.used_percent))}%`
                : "";
              quotaLabel = `5h ${quotaPct}%${sec}`;
            }
          } else if (obj.type === "event_msg" && obj.payload?.type === "task_complete") {
            lastMeaningfulType = "task_complete";
            if (obj.payload.last_agent_message) {
              preview = stripInjectedXml(obj.payload.last_agent_message).replace(/\s+/g, " ").slice(0, 140);
            }
          } else if (obj.type === "response_item" && obj.payload) {
            const p = obj.payload;
            if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
              const txt = extractContentText(p.content);
              const clean = stripInjectedXml(txt);
              if (clean) {
                lastMeaningfulType = p.role === "assistant" ? "assistant_message" : "user_message";
                preview = clean.replace(/\s+/g, " ").slice(0, 140);
                if (!title && p.role === "user") title = summarizeTitle(clean);
                if (needFull) {
                  rawItems.push({
                    kind: p.role,
                    text: clean,
                    isStageReply: p.phase === "commentary",
                    time,
                  });
                }
              }
            } else if (p.type === "reasoning") {
              lastMeaningfulType = "reasoning";
              if (needFull && Array.isArray(p.summary)) {
                const sTxt = p.summary
                  .map((s) => (typeof s?.text === "string" ? s.text : ""))
                  .filter(Boolean)
                  .join("\n");
                if (sTxt) rawItems.push({ kind: "thinking", text: sTxt, time });
              }
            } else if (
              p.type === "custom_tool_call" ||
              p.type === "function_call" ||
              p.type === "local_shell_call"
            ) {
              lastMeaningfulType = "tool_call";
              if (needFull) {
                const argsVal =
                  p.arguments ??
                  p.input ??
                  (p.action?.command ? { command: p.action.command, workdir: p.action.working_directory } : "");
                const step = normalizeToolStep(
                  {
                    id: p.call_id || p.id || "",
                    name: p.name || (p.type === "local_shell_call" ? "shell" : "tool"),
                    arguments: argsVal,
                    time,
                  },
                  cwd
                );
                rawItems.push({ kind: "tool", ...step });
                if (step.id) callMap.set(step.id, step);
              }
            } else if (
              needFull &&
              (p.type === "custom_tool_call_output" ||
                p.type === "function_call_output" ||
                p.type === "local_shell_call_output")
            ) {
              const target = callMap.get(String(p.call_id || ""));
              if (target) {
                const outStr = typeof p.output === "string" ? p.output : JSON.stringify(p.output || "");
                target.outputPreview = cleanToolOutput(outStr);
                const code = extractExitCode(outStr);
                if (code !== null) {
                  target.exitCode = code;
                  if (code !== 0) target.status = "error";
                }
              }
            }
          }
        } catch {}
      }

      const ageMs = Date.now() - f.mtimeMs;
      const status =
        ageMs < ACTIVE_MTIME_WINDOW_MS && lastMeaningfulType && lastMeaningfulType !== "task_complete"
          ? "running"
          : "ready";

      if (!title) {
        title = cwd ? `${path.basename(cwd)} · ${sessionId.slice(0, 8)}` : `Codex ${sessionId.slice(0, 8)}`;
      }

      const usage =
        model || contextTokens > 0 || contextWindow > 0 || quotaPct !== null
          ? {
              ...(model ? { model } : {}),
              ...(contextTokens > 0 ? { contextTokens } : {}),
              ...(contextWindow > 0 ? { contextWindow } : {}),
              ...(quotaPct !== null ? { quotaPct, quotaLabel } : {}),
            }
          : undefined;

      return {
        id: fullId,
        sessionId,
        engine: "codex",
        title,
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status,
        updatedAt: new Date(f.mtimeMs).toISOString(),
        mtimeMs: f.mtimeMs,
        preview,
        ...(usage ? { usage } : {}),
        canReply: true,
        canStop: false,
        timeline: needFull ? foldTimelineItems(rawItems, { sessionStatus: status, cwd }) : undefined,
      };
    });
  });
}

// 3. Claude Code scanner
export function scanClaudeSessions(homeDir, detailTargetId = "") {
  const projectsRoot = path.join(homeDir, ".claude", "projects");
  if (!existsSync(projectsRoot)) return [];
  const candidates = [];
  try {
    for (const proj of readdirSync(projectsRoot)) {
      const pDir = path.join(projectsRoot, proj);
      let st;
      try { st = statSync(pDir); } catch { continue; }
      if (!st.isDirectory()) continue;
      for (const f of readdirSync(pDir)) {
        if (!f.endsWith(".jsonl")) continue;
        const full = path.join(pDir, f);
        try {
          const fst = statSync(full);
          if (fst.size > 0) candidates.push({ full, name: f, mtimeMs: fst.mtimeMs });
        } catch {}
      }
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const claudeInboxRoot = path.join(homeDir, ".local-mcp", "mesh-inbox", "claude");
  return candidates.slice(0, MAX_SESSIONS_PER_ENGINE).map((f) => {
    const sessionId = f.name.replace(/\.jsonl$/i, "");
    const fullId = `claude:${sessionId}`;
    const needFull = detailTargetId === fullId;
    const armed = readArmedEngineSession("claude", sessionId, { inboxRoot: claudeInboxRoot });
    const base = withSummaryCache(`claude:${f.full}`, f.mtimeMs, needFull, () => {
      const win = readJsonLinesWindow(f.full, {
        headBytes: 32768,
        tailBytes: needFull ? 229376 : 49152,
      });

      let cwd = "";
      let customTitle = "";
      let firstPrompt = "";

      for (const line of win.headLines) {
        try {
          const obj = JSON.parse(line);
          if (!cwd && obj.cwd) cwd = String(obj.cwd);
          if (obj.type === "custom-title" && obj.customTitle) customTitle = String(obj.customTitle);
          if (!firstPrompt && obj.type === "user" && obj.message?.content) {
            const txt = extractContentText(obj.message.content);
            const clean = summarizeTitle(txt);
            if (clean) firstPrompt = clean;
          }
        } catch {}
      }

      let preview = "";
      let lastTurnRole = "";
      let model = "";
      let contextTokens = 0;
      const rawItems = [];
      const toolMap = new Map();

      for (const line of win.tailLines) {
        try {
          const obj = JSON.parse(line);
          if (!cwd && obj.cwd) cwd = String(obj.cwd);
          if (obj.type === "custom-title" && obj.customTitle) customTitle = String(obj.customTitle);
          const time = obj.timestamp || "";
          if (obj.type === "user" && obj.message) {
            const content = obj.message.content;
            if (Array.isArray(content) && needFull) {
              for (const c of content) {
                if (c?.type === "tool_result" && c.tool_use_id) {
                  const target = toolMap.get(String(c.tool_use_id));
                  if (target) {
                    const outStr = extractContentText(c.content) || String(c.content || "");
                    target.outputPreview = cleanToolOutput(outStr);
                    if (c.is_error) target.status = "error";
                  }
                }
              }
            }
            const isToolResultOnly =
              Array.isArray(content) && content.length > 0 && content.every((c) => c?.type === "tool_result");
            if (!isToolResultOnly) {
              const txt = stripInjectedXml(extractContentText(content));
              if (txt) {
                lastTurnRole = "user";
                preview = txt.replace(/\s+/g, " ").slice(0, 140);
                if (needFull) rawItems.push({ kind: "user", text: txt, time });
              }
            }
          } else if (obj.type === "assistant" && obj.message) {
            if (obj.message.model) model = String(obj.message.model);
            const u = obj.message.usage;
            if (u && typeof u === "object") {
              const inTok =
                Number(u.input_tokens || 0) +
                Number(u.cache_read_input_tokens || 0) +
                Number(u.cache_creation_input_tokens || 0);
              if (inTok > 0) contextTokens = inTok;
            }
            const content = obj.message.content;
            if (Array.isArray(content)) {
              const hasToolUse = content.some((b) => b?.type === "tool_use");
              for (const block of content) {
                if (block?.type === "thinking" && block.thinking && needFull) {
                  rawItems.push({ kind: "thinking", text: block.thinking, time });
                } else if (block?.type === "tool_use") {
                  lastTurnRole = "tool_use";
                  if (needFull) {
                    const step = normalizeToolStep(
                      {
                        id: block.id || "",
                        name: block.name || "tool",
                        arguments: block.input || {},
                        time,
                      },
                      cwd
                    );
                    rawItems.push({ kind: "tool", ...step });
                    if (step.id) toolMap.set(step.id, step);
                  }
                } else if (block?.type === "text" && block.text) {
                  const clean = stripInjectedXml(block.text);
                  if (clean) {
                    lastTurnRole = "assistant";
                    preview = clean.replace(/\s+/g, " ").slice(0, 140);
                    if (needFull) {
                      rawItems.push({
                        kind: "assistant",
                        text: clean,
                        isStageReply: hasToolUse,
                        time,
                      });
                    }
                  }
                }
              }
            } else if (typeof content === "string") {
              const clean = stripInjectedXml(content);
              if (clean) {
                lastTurnRole = "assistant";
                preview = clean.replace(/\s+/g, " ").slice(0, 140);
                if (needFull) rawItems.push({ kind: "assistant", text: clean, time });
              }
            }
          }
        } catch {}
      }

      const ageMs = Date.now() - f.mtimeMs;
      const status =
        ageMs < ACTIVE_MTIME_WINDOW_MS && (lastTurnRole === "user" || lastTurnRole === "tool_use")
          ? "running"
          : "ready";

      const title =
        summarizeTitle(customTitle) ||
        firstPrompt ||
        (cwd ? `${path.basename(cwd)} · ${sessionId.slice(0, 8)}` : `Claude ${sessionId.slice(0, 8)}`);

      const usage =
        model || contextTokens > 0
          ? {
              ...(model ? { model } : {}),
              ...(contextTokens > 0 ? { contextTokens } : {}),
              ...(contextTokens > 0 ? { contextWindow: 200000 } : {}),
            }
          : undefined;

      return {
        id: fullId,
        sessionId,
        engine: "claude",
        title,
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status,
        updatedAt: new Date(f.mtimeMs).toISOString(),
        mtimeMs: f.mtimeMs,
        preview,
        ...(usage ? { usage } : {}),
        canReply: true,
        canStop: false,
        timeline: needFull ? foldTimelineItems(rawItems, { sessionStatus: status, cwd }) : undefined,
      };
    });
    return {
      ...base,
      inboxArmed: Boolean(armed),
      ...(armed?.pid ? { watcherPid: armed.pid } : {}),
    };
  });
}

// 4. DSH (DeepSeek Harness) scanner
const DSH_IGNORED_USER_SOURCES = new Set([
  "agent-instructions",
  "runtime-context",
  "skill-catalog",
  "time-context",
  "dsh-session-title-llm",
  "user-approval",
]);

export function scanDshSessions(homeDir, detailTargetId = "") {
  const sessRoot = path.join(homeDir, ".dsh", "sessions");
  if (!existsSync(sessRoot)) return [];
  const cacheRoot = path.join(homeDir, ".dsh", "storages", "session_projcache", "sessions");
  const candidates = [];

  try {
    for (const wsSlug of readdirSync(sessRoot)) {
      const wsDir = path.join(sessRoot, wsSlug);
      let wst;
      try { wst = statSync(wsDir); } catch { continue; }
      if (!wst.isDirectory()) continue;
      for (const sDirName of readdirSync(wsDir)) {
        const isPrefixed = sDirName.startsWith("session-");
        if (!isPrefixed && !isUuid(sDirName)) continue;
        const sessionId = sDirName;
        const zstdFile = path.join(wsDir, sDirName, "session.v4.jsonl.zstd");
        try {
          const zst = statSync(zstdFile);
          candidates.push({ sessionId, dirName: sDirName, zstdFile, mtimeMs: zst.mtimeMs, size: zst.size });
        } catch {}
      }
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const canDecompress = typeof zlib.zstdDecompressSync === "function";

  return candidates.slice(0, MAX_SESSIONS_PER_ENGINE).map((c) => {
    const fullId = `dsh:${c.sessionId}`;
    const needFull = detailTargetId === fullId;
    return withSummaryCache(`dsh:${c.zstdFile}`, c.mtimeMs, needFull, () => {
      let cwd = "";
      let openTurn = false;
      let title = "";
      for (const cacheName of [`${c.sessionId}.json`, `${c.dirName}.json`]) {
        const cacheFile = path.join(cacheRoot, cacheName);
        if (existsSync(cacheFile)) {
          try {
            const meta = JSON.parse(readFileSync(cacheFile, "utf8"));
            cwd = String(meta?.record?.identity?.cwd || cwd || "");
            openTurn = meta?.record?.rows?.turnBoundary?.val?.openTurnStartSeq != null;
            const cachedTitle = meta?.record?.rows?.title?.val?.title || meta?.record?.rows?.sessionTitle?.val?.title;
            if (cachedTitle) title = summarizeTitle(cachedTitle);
            break;
          } catch {}
        }
      }

      let preview = "";
      let model = "";
      let contextTokens = 0;
      let contextWindow = 0;
      const rawItems = [];
      const toolMap = new Map();
      let currentTurnStartMs = 0;

      const sizeLimit = needFull ? 8 * 1024 * 1024 : 3 * 1024 * 1024;
      if (canDecompress && c.size > 0 && c.size <= sizeLimit) {
        try {
          const rawText = zlib
            .zstdDecompressSync(readFileSync(c.zstdFile), {
              maxOutputLength: needFull ? 24 * 1024 * 1024 : 8 * 1024 * 1024,
            })
            .toString("utf8");
          const lines = rawText.split(/\r?\n/).filter(Boolean);
          for (const line of lines) {
            try {
              const obj = JSON.parse(line);
              const t = obj.time ? new Date(obj.time).toISOString() : "";
              if (obj.type === "session" && !cwd && obj.cwd) {
                cwd = String(obj.cwd);
              } else if (obj.type === "session/title" && obj.data?.title) {
                title = summarizeTitle(obj.data.title);
              } else if (obj.type === "turn/start") {
                openTurn = true;
                currentTurnStartMs = Number(obj.time) || 0;
              } else if (obj.type === "turn/end") {
                openTurn = false;
                if (obj.data?.model) model = String(obj.data.model);
                const tu = obj.data?.usage;
                if (tu && typeof tu === "object") {
                  const tok = Number(tu.inputTokens || tu.input_tokens || tu.totalTokens || tu.total_tokens || 0);
                  if (tok > 0) contextTokens = tok;
                  const cw = Number(tu.contextWindow || tu.context_window || 0);
                  if (cw > 0) contextWindow = cw;
                }
                if (needFull && currentTurnStartMs > 0 && Number(obj.time) > currentTurnStartMs) {
                  rawItems.push({
                    kind: "turn_duration",
                    durationMs: Number(obj.time) - currentTurnStartMs,
                    time: t,
                  });
                }
                currentTurnStartMs = 0;
              } else if (obj.type === "user/message" && obj.data) {
                const srcKind = String(obj.data?.source?.kind || "user");
                if (DSH_IGNORED_USER_SOURCES.has(srcKind)) continue;
                const txt = extractContentText(obj.data.content) || String(obj.data.content || "");
                const clean = stripInjectedXml(txt);
                if (clean) {
                  if (!title) title = summarizeTitle(clean);
                  preview = clean.replace(/\s+/g, " ").slice(0, 140);
                  if (needFull) rawItems.push({ kind: "user", text: clean, time: t });
                }
              } else if (obj.type === "assistant/message" && obj.data?.message) {
                if (obj.data.message.model) model = String(obj.data.message.model);
                const mu = obj.data.message.usage || obj.data.message?.source?.replayState?.response?.usage;
                if (mu && typeof mu === "object") {
                  const tok = Number(mu.inputTokens || mu.input_tokens || mu.prompt_tokens || mu.totalTokens || 0);
                  if (tok > 0) contextTokens = tok;
                }
                const content = obj.data.message.content ?? obj.data.message;
                if (Array.isArray(content)) {
                  const hasToolCalls =
                    obj.data.message?.source?.replayState?.response?.stopReason === "toolUse" ||
                    content.some((b) => b?.type === "tool-call" || b?.type === "tool_use");
                  for (const block of content) {
                    if ((block?.type === "thinking" || block?.type === "reasoning") && needFull) {
                      const th = block.thinking || block.text || "";
                      if (th) rawItems.push({ kind: "thinking", text: th, time: t });
                    } else if (block?.type === "text" && typeof block.text === "string") {
                      const clean = stripInjectedXml(block.text);
                      if (clean) {
                        preview = clean.replace(/\s+/g, " ").slice(0, 140);
                        if (needFull) {
                          rawItems.push({
                            kind: "assistant",
                            text: clean,
                            isStageReply: hasToolCalls,
                            time: t,
                          });
                        }
                      }
                    }
                  }
                } else {
                  const txt = extractContentText(content);
                  const clean = stripInjectedXml(txt);
                  if (clean) {
                    preview = clean.replace(/\s+/g, " ").slice(0, 140);
                    if (needFull) rawItems.push({ kind: "assistant", text: clean, time: t });
                  }
                }
              } else if (obj.type === "tool/call" && needFull) {
                const callId = String(obj.data?.callId || "");
                const step = normalizeToolStep(
                  {
                    id: callId,
                    name: obj.data?.name || "tool",
                    arguments: obj.data?.arguments || "",
                    time: t,
                  },
                  cwd
                );
                rawItems.push({ kind: "tool", ...step });
                if (callId) toolMap.set(callId, step);
              } else if (obj.type === "job/settled" && needFull) {
                const callId = String(obj.data?.toolCall?.callId || obj.data?.toolCall?.rootCallId || "");
                const target = callId ? toolMap.get(callId) : null;
                if (target) {
                  if (Number(obj.data?.finishedAt) > Number(obj.data?.startedAt)) {
                    target.durationMs = Math.round(Number(obj.data.finishedAt) - Number(obj.data.startedAt));
                  }
                  const code = extractExitCode("", String(obj.data?.detail || ""));
                  if (code !== null) {
                    target.exitCode = code;
                    if (code !== 0) target.status = "error";
                  }
                }
              } else if (obj.type === "tool/result" && needFull) {
                const callId = String(obj.data?.message?.toolCallId || obj.data?.message?.source?.callId || "");
                const target = callId ? toolMap.get(callId) : null;
                if (target) {
                  const outTxt = extractContentText(obj.data?.message?.content);
                  target.outputPreview = cleanToolOutput(outTxt);
                  const code = extractExitCode(outTxt);
                  if (code !== null) target.exitCode = code;
                  if (obj.data?.message?.isError || (target.exitCode !== null && target.exitCode !== 0)) {
                    target.status = "error";
                  }
                }
              }
            } catch {}
          }
        } catch {}
      }

      const ageMs = Date.now() - c.mtimeMs;
      const status = openTurn && ageMs < ACTIVE_MTIME_WINDOW_MS ? "running" : "ready";
      if (!title) {
        const shortId = (c.sessionId.startsWith("session-") ? c.sessionId.slice("session-".length) : c.sessionId).slice(0, 8);
        title = cwd ? `${path.basename(cwd)} · ${shortId}` : `DSH ${shortId}`;
      }

      const usage =
        model || contextTokens > 0 || contextWindow > 0
          ? {
              ...(model ? { model } : {}),
              ...(contextTokens > 0 ? { contextTokens } : {}),
              ...(contextWindow > 0 ? { contextWindow } : {}),
            }
          : undefined;

      return {
        id: fullId,
        sessionId: c.sessionId,
        engine: "dsh",
        title,
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status,
        updatedAt: new Date(c.mtimeMs).toISOString(),
        mtimeMs: c.mtimeMs,
        preview,
        ...(usage ? { usage } : {}),
        canReply: false,
        canStop: false,
        timeline: needFull ? foldTimelineItems(rawItems, { sessionStatus: status, cwd }) : undefined,
      };
    });
  });
}

// 5. OpenCode scanner
export function scanOpenCodeSessions(homeDir, detailTargetId = "") {
  const storageRoot = path.join(homeDir, ".local", "share", "opencode", "storage");
  const sessionRoot = path.join(storageRoot, "session");
  if (!existsSync(sessionRoot)) return [];
  const items = [];
  try {
    for (const proj of readdirSync(sessionRoot)) {
      const pDir = path.join(sessionRoot, proj);
      let st;
      try { st = statSync(pDir); } catch { continue; }
      if (!st.isDirectory()) continue;
      for (const f of readdirSync(pDir)) {
        if (!f.endsWith(".json")) continue;
        const full = path.join(pDir, f);
        try {
          const fst = statSync(full);
          const data = JSON.parse(readFileSync(full, "utf8"));
          const sid = String(data.id || f.replace(/\.json$/i, ""));
          items.push({
            sid,
            title: summarizeTitle(data.title || "", `OpenCode ${sid.slice(0, 8)}`),
            cwd: String(data.directory || ""),
            mtimeMs: Number(data.time?.updated) || fst.mtimeMs,
          });
        } catch {}
      }
    }
  } catch {}

  return items
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_SESSIONS_PER_ENGINE)
    .map((item) => {
      const fullId = `opencode:${item.sid}`;
      const needFull = detailTargetId === fullId;
      let preview = "";
      let timeline = undefined;
      if (needFull) {
        const msgDir = path.join(storageRoot, "message", item.sid);
        const rawItems = [];
        if (existsSync(msgDir)) {
          try {
            const msgFiles = readdirSync(msgDir)
              .filter((x) => x.endsWith(".json"))
              .map((x) => JSON.parse(readFileSync(path.join(msgDir, x), "utf8")))
              .sort((a, b) => (Number(a.time?.created) || 0) - (Number(b.time?.created) || 0))
              .slice(-30);
            for (const msg of msgFiles) {
              const role = msg.role === "user" ? "user" : "assistant";
              const t = msg.time?.created ? new Date(msg.time.created).toISOString() : "";
              const partDir = path.join(storageRoot, "part", String(msg.id || ""));
              if (!existsSync(partDir)) continue;
              const parts = readdirSync(partDir)
                .filter((x) => x.endsWith(".json"))
                .map((x) => JSON.parse(readFileSync(path.join(partDir, x), "utf8")));
              for (const part of parts) {
                if (part.type === "text" && part.text) {
                  const clean = stripInjectedXml(part.text);
                  if (clean) {
                    preview = clean.replace(/\s+/g, " ").slice(0, 140);
                    rawItems.push({ kind: role, text: clean, time: t });
                  }
                } else if (part.type === "reasoning" && part.text) {
                  rawItems.push({ kind: "thinking", text: part.text, time: t });
                } else if (part.type === "tool" && part.tool) {
                  rawItems.push({
                    kind: "tool",
                    ...normalizeToolStep(
                      {
                        id: part.callID || part.id || "",
                        name: part.tool,
                        arguments: part.state?.input || {},
                        output: part.state?.output || part.state?.error || "",
                        isError: part.state?.status === "error",
                        time: t,
                      },
                      item.cwd
                    ),
                  });
                }
              }
            }
          } catch {}
        }
        timeline = foldTimelineItems(rawItems, { sessionStatus: "ready", cwd: item.cwd });
      }
      return {
        id: fullId,
        sessionId: item.sid,
        engine: "opencode",
        title: item.title,
        cwd: item.cwd,
        ...(item.cwd ? { projectName: path.basename(item.cwd) } : {}),
        status: "ready",
        updatedAt: new Date(item.mtimeMs).toISOString(),
        mtimeMs: item.mtimeMs,
        preview,
        canReply: false,
        canStop: false,
        timeline,
      };
    });
}

// 5b. WorkBuddy scanner
export function scanWorkBuddySessions(homeDir) {
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  if (!existsSync(dbPath)) return [];
  const sqlite = getSqliteSync();
  if (!sqlite?.DatabaseSync) return [];
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT id, cwd, title, custom_title, status, updated_at, created_at FROM sessions WHERE deleted_at IS NULL AND cwd != '' ORDER BY updated_at DESC LIMIT ?"
      )
      .all(MAX_SESSIONS_PER_ENGINE);
    return rows.map((row) => {
      const sid = String(row.id || "").trim();
      const cwd = String(row.cwd || "").trim();
      const updatedMs = Number(row.updated_at) || Number(row.created_at) || Date.now();
      return {
        id: `workbuddy:${sid}`,
        sessionId: sid,
        engine: "workbuddy",
        title: summarizeTitle(row.custom_title || row.title || "", cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `WorkBuddy ${sid.slice(0, 8)}`),
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status: /running|working|pending/i.test(String(row.status || "")) ? "running" : "ready",
        updatedAt: new Date(updatedMs).toISOString(),
        mtimeMs: updatedMs,
        preview: summarizeTitle(row.title || "", ""),
        canReply: true,
        canStop: false,
      };
    });
  } catch {
    return [];
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

// 5c. Gemini CLI scanner
export function scanGeminiSessions(homeDir) {
  const tmpRoot = path.join(homeDir, ".gemini", "tmp");
  if (!existsSync(tmpRoot)) return [];
  const results = [];
  try {
    for (const sub of readdirSync(tmpRoot)) {
      const subDir = path.join(tmpRoot, sub);
      let rootCwd = "";
      const rootFile = path.join(subDir, ".project_root");
      if (existsSync(rootFile)) {
        try { rootCwd = readFileSync(rootFile, "utf8").trim(); } catch {}
      }
      const chatsDir = path.join(subDir, "chats");
      if (!existsSync(chatsDir)) continue;
      for (const f of readdirSync(chatsDir)) {
        if (!f.endsWith(".json")) continue;
        const fp = path.join(chatsDir, f);
        try {
          const st = statSync(fp);
          const data = JSON.parse(readFileSync(fp, "utf8"));
          const sid = String(data.sessionId || f.replace(/\.json$/i, ""));
          const cwd = String(data.cwd || rootCwd || "");
          const msgs = Array.isArray(data.messages) ? data.messages : [];
          const firstUser = msgs.find((m) => m?.role === "user" || m?.type === "user");
          const firstTxt = extractContentText(firstUser?.parts || firstUser?.content || "");
          results.push({
            id: `gemini:${sid}`,
            sessionId: sid,
            engine: "gemini",
            title: summarizeTitle(firstTxt, cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `Gemini ${sid.slice(0, 8)}`),
            cwd,
            ...(cwd ? { projectName: path.basename(cwd) } : {}),
            status: "ready",
            updatedAt: new Date(st.mtimeMs).toISOString(),
            mtimeMs: st.mtimeMs,
            preview: summarizeTitle(firstTxt, ""),
            canReply: true,
            canStop: false,
          });
        } catch {}
      }
    }
  } catch {}
  return results.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SESSIONS_PER_ENGINE);
}

let cachedSqliteModule;
function getSqliteSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = require("node:sqlite");
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

// 6. ZCode scanner (reads ~/.zcode/cli/db/db.sqlite read-only)
export function scanZCodeSessions(homeDir, detailTargetId = "", { inboxRoot } = {}) {
  const dbPath = path.join(homeDir, ".zcode", "cli", "db", "db.sqlite");
  if (!existsSync(dbPath)) return [];
  const sqlite = getSqliteSync();
  if (!sqlite?.DatabaseSync) return [];
  const effectiveInboxRoot = inboxRoot !== undefined ? inboxRoot : path.join(homeDir, ".zcode", "mesh-inbox");

  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT id, directory, title, time_created, time_updated, last_outcome FROM session WHERE parent_id IS NULL AND time_deleted IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?"
      )
      .all(MAX_SESSIONS_PER_ENGINE);

    const previewStmt = db.prepare(
      "SELECT p.data AS pdata, m.data AS mdata FROM part p JOIN message m ON p.message_id = m.id WHERE p.session_id = ? ORDER BY m.sequence DESC, p.sequence DESC LIMIT 12"
    );
    const msgsStmt = db.prepare(
      "SELECT id, sequence, data FROM message WHERE session_id = ? ORDER BY sequence ASC"
    );
    const partsStmt = db.prepare(
      "SELECT id, message_id, sequence, data FROM part WHERE session_id = ? ORDER BY sequence ASC"
    );

    const zcodeIdx = readZCodeProjectIndexMap(homeDir);
    const now = Date.now();
    return rows.map((row) => {
      const sid = String(row.id || "").trim();
      const fullId = `zcode:${sid}`;
      const idxMeta = zcodeIdx.get(sid);
      const rawDir = String(row.directory || "").trim();
      const cwd = rawDir && !/[\\/]draft-[a-f0-9-]+$/i.test(rawDir) ? rawDir : idxMeta?.cwd || rawDir;
      const updatedMs = Number(row.time_updated) || Number(row.time_created) || now;
      const needFull = detailTargetId === fullId;
      const ageMs = now - updatedMs;
      const status = row.last_outcome == null && ageMs < ACTIVE_MTIME_WINDOW_MS ? "running" : "ready";
      let title = summarizeTitle(row.title || "");
      let preview = "";

      const recentParts = previewStmt.all(sid);
      for (const item of recentParts) {
        try {
          const m = JSON.parse(item.mdata || "{}");
          const p = JSON.parse(item.pdata || "{}");
          if (m?.metadata?.runtimeMessage || m?.visibility === "model-only" || p?.synthetic) continue;
          if (p?.type === "text" && typeof p.text === "string") {
            const clean = stripInjectedXml(p.text);
            if (clean) {
              preview = clean.replace(/\s+/g, " ").slice(0, 140);
              break;
            }
          }
        } catch {}
      }

      let timeline;
      if (needFull) {
        const rawItems = [];
        const msgRows = msgsStmt.all(sid);
        const partRows = partsStmt.all(sid);
        const partsByMsg = new Map();
        for (const pr of partRows) {
          const list = partsByMsg.get(pr.message_id) || [];
          list.push(pr);
          partsByMsg.set(pr.message_id, list);
        }
        for (const mr of msgRows) {
          let mObj = null;
          try { mObj = JSON.parse(mr.data || "{}"); } catch {}
          if (!mObj || mObj?.metadata?.runtimeMessage || mObj?.visibility === "model-only") continue;
          const role = mObj.role;
          const mTime = mObj.time?.created ? new Date(Number(mObj.time.created)).toISOString() : "";
          const mParts = partsByMsg.get(mr.id) || [];
          const hasTools = mParts.some((pr) => {
            try { return JSON.parse(pr.data || "{}")?.type === "tool"; } catch { return false; }
          });

          for (const pr of mParts) {
            let pObj = null;
            try { pObj = JSON.parse(pr.data || "{}"); } catch {}
            if (!pObj || pObj.synthetic) continue;
            if (role === "user" && pObj.type === "text" && typeof pObj.text === "string") {
              const clean = stripInjectedXml(pObj.text);
              if (clean) {
                if (!title) title = summarizeTitle(clean);
                rawItems.push({ kind: "user", text: clean, time: mTime });
              }
            } else if (role === "assistant") {
              if ((pObj.type === "reasoning" || pObj.type === "thinking") && typeof pObj.text === "string" && pObj.text) {
                rawItems.push({ kind: "thinking", text: pObj.text, time: mTime });
              } else if (pObj.type === "text" && typeof pObj.text === "string") {
                const clean = stripInjectedXml(pObj.text);
                if (clean) {
                  rawItems.push({ kind: "assistant", text: clean, isStageReply: hasTools, time: mTime });
                }
              } else if (pObj.type === "tool") {
                const state = pObj.state || {};
                const step = normalizeToolStep(
                  {
                    id: pObj.callID || pr.id,
                    name: pObj.tool || "tool",
                    arguments: state.input || {},
                    time: mTime,
                  },
                  cwd
                );
                if (typeof state.output === "string" && state.output) {
                  step.outputPreview = cleanToolOutput(state.output);
                }
                if (state.status === "error") step.status = "error";
                rawItems.push({ kind: "tool", ...step });
              }
            }
          }
        }
        timeline = foldTimelineItems(rawItems, { sessionStatus: status, cwd });
      }

      if (!title) {
        title = cwd ? `${path.basename(cwd)} · ${sid.slice(0, 12)}` : `ZCode ${sid.slice(0, 12)}`;
      }
      const armed = effectiveInboxRoot ? readArmedZCodeSession(sid, { inboxRoot: effectiveInboxRoot }) : null;

      return {
        id: fullId,
        sessionId: sid,
        engine: "zcode",
        title,
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status,
        updatedAt: new Date(updatedMs).toISOString(),
        mtimeMs: updatedMs,
        preview,
        inboxArmed: Boolean(armed),
        ...(armed ? { watcherPid: armed.pid } : {}),
        canReply: false,
        canStop: false,
        timeline,
      };
    });
  } catch {
    return [];
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}

export function scanSessionIdsByEngine(engine, homeDir, { limit = 200 } = {}) {
  const cleanEngine = String(engine || "").trim().toLowerCase();
  const maxItems = Math.max(1, Math.min(Number(limit) || 200, 500));
  if (!cleanEngine || !homeDir) return [];

  if (cleanEngine === "antigravity") {
    const brainDir = path.join(homeDir, ".gemini", "antigravity", "brain");
    if (!existsSync(brainDir)) return [];
    try {
      return readdirSync(brainDir)
        .filter((name) => isUuid(name))
        .map((name) => {
          const full = path.join(brainDir, name);
          try {
            const st = statSync(full);
            return st.isDirectory() ? { sessionId: name, mtimeMs: st.mtimeMs } : null;
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, maxItems)
        .map((item) => ({ engine: "antigravity", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
    } catch {
      return [];
    }
  }

  if (cleanEngine === "codex") {
    const codexRoot = path.join(homeDir, ".codex", "sessions");
    return listRecentCodexFiles(codexRoot, maxItems)
      .map((f) => {
        const { sessionId } = extractCodexHeadMeta(f.full, f.name);
        return sessionId ? { engine: "codex", sessionId, updatedAt: new Date(f.mtimeMs).toISOString() } : null;
      })
      .filter(Boolean);
  }

  if (cleanEngine === "claude") {
    const projectsRoot = path.join(homeDir, ".claude", "projects");
    const items = [];
    if (existsSync(projectsRoot)) {
      try {
        for (const proj of readdirSync(projectsRoot)) {
          const pDir = path.join(projectsRoot, proj);
          let st;
          try { st = statSync(pDir); } catch { continue; }
          if (!st.isDirectory()) continue;
          for (const f of readdirSync(pDir)) {
            if (!f.endsWith(".jsonl")) continue;
            const full = path.join(pDir, f);
            try {
              const fst = statSync(full);
              if (fst.size > 0) {
                items.push({ sessionId: f.replace(/\.jsonl$/i, ""), mtimeMs: fst.mtimeMs });
              }
            } catch {}
          }
        }
      } catch {}
    }
    const armed = listArmedEngineSessions("claude", { homeDir });
    for (const a of armed) {
      if (a?.session) items.push({ sessionId: a.session, mtimeMs: a.heartbeatAt || Date.now() });
    }
    return items
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxItems)
      .map((item) => ({ engine: "claude", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
  }

  if (cleanEngine === "dsh") {
    const sessRoot = path.join(homeDir, ".dsh", "sessions");
    if (!existsSync(sessRoot)) return [];
    const items = [];
    try {
      for (const wsSlug of readdirSync(sessRoot)) {
        const wsDir = path.join(sessRoot, wsSlug);
        let wst;
        try { wst = statSync(wsDir); } catch { continue; }
        if (!wst.isDirectory()) continue;
        for (const sDirName of readdirSync(wsDir)) {
          if (!sDirName.startsWith("session-") && !isUuid(sDirName)) continue;
          const zstdFile = path.join(wsDir, sDirName, "session.v4.jsonl.zstd");
          try {
            const zst = statSync(zstdFile);
            items.push({ sessionId: sDirName, mtimeMs: zst.mtimeMs });
          } catch {}
        }
      }
    } catch {
      return [];
    }
    return items
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxItems)
      .map((item) => ({ engine: "dsh", sessionId: item.sessionId, updatedAt: new Date(item.mtimeMs).toISOString() }));
  }

  if (cleanEngine === "opencode") {
    const sessionRoot = path.join(homeDir, ".local", "share", "opencode", "storage", "session");
    if (!existsSync(sessionRoot)) return [];
    const files = [];
    try {
      for (const proj of readdirSync(sessionRoot)) {
        const pDir = path.join(sessionRoot, proj);
        let st;
        try { st = statSync(pDir); } catch { continue; }
        if (!st.isDirectory()) continue;
        for (const f of readdirSync(pDir)) {
          if (!f.endsWith(".json")) continue;
          const full = path.join(pDir, f);
          try {
            const fst = statSync(full);
            files.push({ full, name: f, mtimeMs: fst.mtimeMs });
          } catch {}
        }
      }
    } catch {
      return [];
    }
    return files
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxItems)
      .map((f) => {
        let sid = f.name.replace(/\.json$/i, "");
        try {
          const data = JSON.parse(readFileSync(f.full, "utf8"));
          if (data?.id) sid = String(data.id);
        } catch {}
        return { engine: "opencode", sessionId: sid, updatedAt: new Date(f.mtimeMs).toISOString() };
      });
  }

  if (cleanEngine === "zcode") {
    const out = [];
    const dbPath = path.join(homeDir, ".zcode", "cli", "db", "db.sqlite");
    const sqlite = existsSync(dbPath) ? getSqliteSync() : null;
    if (sqlite?.DatabaseSync) {
      let db = null;
      try {
        db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
        const rows = db
          .prepare(
            "SELECT id, time_updated, time_created FROM session WHERE parent_id IS NULL AND time_deleted IS NULL AND time_archived IS NULL ORDER BY time_updated DESC LIMIT ?"
          )
          .all(maxItems);
        for (const row of rows) {
          const sid = String(row.id || "").trim();
          if (!sid) continue;
          const ts = Number(row.time_updated) || Number(row.time_created) || Date.now();
          out.push({ engine: "zcode", sessionId: sid, updatedAt: new Date(ts).toISOString() });
        }
      } catch {} finally {
        if (db) {
          try { db.close(); } catch {}
        }
      }
    }
    const armed = listArmedEngineSessions("zcode", { homeDir });
    for (const a of armed) {
      if (a?.session) {
        out.push({ engine: "zcode", sessionId: a.session, updatedAt: new Date(a.heartbeatAt || Date.now()).toISOString() });
      }
    }
    return out.slice(0, maxItems);
  }

  if (cleanEngine === "workbuddy") {
    const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
    if (!existsSync(dbPath)) return [];
    const sqlite = getSqliteSync();
    if (!sqlite?.DatabaseSync) return [];
    let db = null;
    try {
      db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare(
          "SELECT id, updated_at, created_at FROM sessions WHERE deleted_at IS NULL AND cwd != '' ORDER BY updated_at DESC LIMIT ?"
        )
        .all(maxItems);
      return rows
        .map((row) => {
          const sid = String(row.id || "").trim();
          if (!sid) return null;
          const ts = Number(row.updated_at) || Number(row.created_at) || Date.now();
          return { engine: "workbuddy", sessionId: sid, updatedAt: new Date(ts).toISOString() };
        })
        .filter(Boolean);
    } catch {
      return [];
    } finally {
      if (db) {
        try { db.close(); } catch {}
      }
    }
  }

  if (cleanEngine === "gemini") {
    const tmpRoot = path.join(homeDir, ".gemini", "tmp");
    if (!existsSync(tmpRoot)) return [];
    const files = [];
    try {
      for (const sub of readdirSync(tmpRoot)) {
        const chatsDir = path.join(tmpRoot, sub, "chats");
        if (!existsSync(chatsDir)) continue;
        for (const f of readdirSync(chatsDir)) {
          if (!f.endsWith(".json")) continue;
          const fp = path.join(chatsDir, f);
          try {
            const st = statSync(fp);
            files.push({ fp, name: f, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    } catch {
      return [];
    }
    return files
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, maxItems)
      .map((f) => {
        let sid = f.name.replace(/\.json$/i, "");
        try {
          const data = JSON.parse(readFileSync(f.fp, "utf8"));
          if (data?.sessionId) sid = String(data.sessionId);
        } catch {}
        return { engine: "gemini", sessionId: sid, updatedAt: new Date(f.mtimeMs).toISOString() };
      });
  }

  return [];
}
export function createSessionController({ config, agentHub, homeDir = os.homedir() }) {
  const events = new EventEmitter();
  events.setMaxListeners(50);

  // Map<sessionFullId, Array<{ id, prompt, createdAt }>>
  const followUpQueues = new Map();
  let draining = false;

  const emitChange = (payload = { type: "sessions_updated" }) => {
    events.emit("change", { ...payload, time: new Date().toISOString() });
  };

  const onHubChange = (ev) => {
    emitChange(ev || { type: "sessions_updated" });
  };
  agentHub?.events?.on?.("change", onHubChange);

  function mapTaskStatusToUi(task) {
    if (!task) return "ready";
    if (task.status === "working") {
      if (task.pid && !isPidAlive(task.pid)) return "error";
      return "running";
    }
    if (task.status === "input_required") return "waiting";
    if (task.status === "failed") return "error";
    return "ready";
  }

  function collectAll({ engineFilter = "", runningOnly = false, projectFilter = "", detailId = "" } = {}) {
    const disabledSet = new Set(
      (Array.isArray(config.state.disabledSessionEngines) ? config.state.disabledSessionEngines : []).map((e) =>
        String(e || "").trim().toLowerCase()
      )
    );
    const probes = agentHub.probeEngines().filter((p) => !disabledSet.has(String(p.engine || "").toLowerCase()));
    const probeMap = new Map(probes.map((p) => [p.engine, p]));
    const registered = agentHub.store.listRegistered({});

    const rawList = [
      ...(disabledSet.has("antigravity") ? [] : scanAntigravitySessions(homeDir, detailId)),
      ...(disabledSet.has("codex") ? [] : scanCodexSessions(homeDir, detailId)),
      ...(disabledSet.has("claude") ? [] : scanClaudeSessions(homeDir, detailId)),
      ...(disabledSet.has("dsh") ? [] : scanDshSessions(homeDir, detailId)),
      ...(disabledSet.has("opencode") ? [] : scanOpenCodeSessions(homeDir, detailId)),
      ...(disabledSet.has("zcode") ? [] : scanZCodeSessions(homeDir, detailId)),
      ...(disabledSet.has("workbuddy") ? [] : scanWorkBuddySessions(homeDir)),
      ...(disabledSet.has("gemini") ? [] : scanGeminiSessions(homeDir)),
      ...(agentHub.acpManager?.listKnownSessions?.() || []).filter(
        (s) => !disabledSet.has(String(s.engine || "").toLowerCase())
      ),
    ];

    // Attach reply capability from live provider probes or registered agents
    for (const item of rawList) {
      const p = probeMap.get(item.engine);
      if (item.transport === "acp") {
        item.canReply = true;
        item.acpSupported = true;
        item.foregroundPush = false;
        item.queueSupported = true;
      } else if (item.engine === "zcode") {
        if (item.inboxArmed) {
          item.canReply = true;
          item.foregroundPush = true;
          item.queueSupported = true;
          item.transport = "zcode_inbox";
        } else if (p?.available && p?.supportsPush) {
          item.canReply = true;
          item.foregroundPush = Boolean(p.windowDetected);
          item.queueSupported = false;
          item.transport = p.windowDetected ? "cua_ui" : p.bundledBin ? "zcode_cli" : "inbox";
        }
      } else if (item.engine === "claude") {
        if (item.inboxArmed) {
          item.canReply = true;
          item.foregroundPush = true;
          item.queueSupported = true;
          item.transport = "claude_inbox";
        } else if (p?.available && p?.supportsPush) {
          item.canReply = true;
          item.foregroundPush = Boolean(p.windowDetected);
          item.queueSupported = false;
          item.transport = p.windowDetected ? "cua_ui" : p.bundledBin ? "claude_cli" : "inbox";
        }
      } else if (p?.available && p?.supportsPush) {
        item.canReply = true;
        item.foregroundPush = Boolean(p.foregroundPush);
        item.queueSupported = Boolean(p.queueSupported);
        item.transport = p.transport || "";
      } else if (item.engine === "dsh") {
        const reg = registered.find(
          (r) => r.engine === "dsh" && (!item.cwd || !r.workspace || path.resolve(r.workspace) === path.resolve(item.cwd))
        );
        if (reg) {
          item.canReply = true;
          item.registeredAgentId = reg.agentId;
        }
      } else if (item.engine === "antigravity" && p?.acpSupported) {
        item.canReply = true;
        item.acpSupported = true;
      }
    }

    const byKey = new Map();
    for (const s of rawList) {
      if (s?.id && !byKey.has(s.id)) byKey.set(s.id, s);
    }

    const buildAcpRawItems = (acpEvents, taskCwd) => {
      if (!Array.isArray(acpEvents?.items)) return null;
      const out = [];
      for (const ev of acpEvents.items) {
        if (!ev) continue;
        if (ev.kind === "thought" || ev.kind === "thinking") {
          out.push({ kind: "thinking", text: ev.text || "", time: ev.timestamp || "" });
        } else if (ev.kind === "user" || ev.kind === "assistant") {
          out.push({ kind: ev.kind, text: ev.text || "", time: ev.timestamp || "" });
        } else if (ev.kind === "plan" && Array.isArray(ev.entries)) {
          out.push({
            kind: "tool",
            name: "update_plan",
            arguments: {
              todos: ev.entries.map((entry) => ({
                content: entry?.content || entry?.title || "",
                status: entry?.status || "pending",
              })),
            },
            status: "ok",
            time: ev.timestamp || "",
          });
        } else if (ev.kind === "tool") {
          const diffObj = ev.diff || (Array.isArray(ev.diffs) ? ev.diffs[0] : null);
          const args = diffObj
            ? {
                file_path: ev.filePath || diffObj.path || "",
                old_string: diffObj.oldText ?? "",
                new_string: diffObj.newText ?? "",
              }
            : ev.rawInput !== undefined
            ? ev.rawInput
            : ev.input || ev.title || "";
          const step = normalizeToolStep(
            {
              id: ev.toolCallId || "",
              name: diffObj ? "edit_file" : ev.name || "acp_tool",
              arguments: args,
              output: ev.output || "",
              status: ev.status === "error" ? "error" : ev.status === "running" ? "running" : "ok",
              isError: ev.status === "error",
              time: ev.timestamp || "",
            },
            taskCwd
          );
          if (!diffObj && ev.title && ev.title !== step.summary && (!step.summary || step.summary === step.name)) {
            step.summary = sanitizeSensitiveText(ev.title).slice(0, 140);
          }
          out.push({ kind: "tool", ...step });
        }
      }
      return out;
    };

    // Overlay live tasks from AgentHub store (newest last so latest task wins)
    const tasks = agentHub.store.listTasks({ limit: 60 }).reverse();
    for (const task of tasks) {
      const sid = task.sessionId || "";
      const key = sid ? `${task.engine}:${sid}` : `task:${task.taskId}`;
      const taskUiStatus = mapTaskStatusToUi(task);
      const alivePid = Boolean(task.pid && isPidAlive(task.pid));
      const existing = byKey.get(key);
      const needFull = detailId === key;
      const acpTimeline = needFull || task.transport === "acp" ? agentHub.acpManager?.readTaskTimeline?.(task.taskId) : null;
      const pendingPermission =
        task.status === "input_required"
          ? task.inputRequests?.acp_permission || acpTimeline?.pendingPermission || null
          : null;

      if (existing) {
        existing.activeTaskId = task.taskId;
        if (task.transport) existing.transport = task.transport;
        if (taskUiStatus === "running" || taskUiStatus === "waiting") {
          existing.status = taskUiStatus;
        } else if (taskUiStatus === "error" && Date.now() - Date.parse(task.lastUpdatedAt || 0) < 300_000) {
          existing.status = "error";
        }
        existing.pendingPermission = pendingPermission;
        existing.canStop = Boolean(
          existing.status === "running" && (alivePid || task.remoteStopSupported)
        );
        if (needFull && acpTimeline?.items?.length) {
          const acpRaw = buildAcpRawItems(acpTimeline, task.cwd || existing.cwd || "");
          if (acpRaw) {
            existing.timeline = foldTimelineItems(acpRaw, {
              sessionStatus: existing.status,
              cwd: task.cwd || existing.cwd || "",
            });
          }
        }
        const taskTs = Date.parse(task.lastUpdatedAt || task.createdAt || "") || 0;
        if (taskTs > existing.mtimeMs) {
          existing.mtimeMs = taskTs;
          existing.updatedAt = new Date(taskTs).toISOString();
        }
        if (!existing.cwd && task.cwd) existing.cwd = task.cwd;
      } else {
        const ts = Date.parse(task.lastUpdatedAt || task.createdAt || "") || Date.now();
        const outPreview = sanitizeSensitiveText(task.result?.summary || task.statusMessage || "").slice(0, 140);
        let timeline;
        if (needFull) {
          const acpRaw = buildAcpRawItems(acpTimeline, task.cwd || "");
          timeline = acpRaw
            ? foldTimelineItems(acpRaw, { sessionStatus: taskUiStatus, cwd: task.cwd || "" })
            : foldTimelineItems([
                { kind: "user", text: task.prompt || "", time: task.createdAt },
                ...(task.result?.summary
                  ? [{ kind: "assistant", text: task.result.summary, time: task.lastUpdatedAt }]
                  : []),
              ]);
        }
        const probeForEngine = probeMap.get(task.engine);
        byKey.set(key, {
          id: key,
          sessionId: sid || task.taskId,
          activeTaskId: task.taskId,
          engine: task.engine || "custom",
          title: summarizeTitle(task.title && !task.title.startsWith("Task ") ? task.title : task.prompt, `任务 ${task.taskId.slice(0, 8)}`),
          cwd: task.cwd || "",
          status: taskUiStatus,
          transport: task.transport || probeForEngine?.transport || "",
          acpSupported: Boolean(probeForEngine?.acpSupported || task.transport === "acp"),
          updatedAt: new Date(ts).toISOString(),
          mtimeMs: ts,
          preview: outPreview,
          pendingPermission,
          canReply: Boolean(
            sid &&
              (probeForEngine?.available || probeForEngine?.acpSupported || task.transport === "acp")
          ),
          canStop: Boolean(taskUiStatus === "running" && (alivePid || task.remoteStopSupported)),
          timeline,
        });
      }
    }

    // Attach queued follow-up counts
    for (const [id, session] of byKey.entries()) {
      const q = followUpQueues.get(id) || [];
      session.queuedCount = q.length;
      if (detailId === id) {
        session.queuedItems = q;
        if (session.activeTaskId && (!session.timeline || session.timeline.length === 0)) {
          const out = agentHub.store.readTaskOutput(session.activeTaskId, { cursor: 0, maxChars: 8000 });
          const task = agentHub.store.getTask(session.activeTaskId);
          const items = [];
          if (task?.prompt) items.push({ kind: "user", text: task.prompt, time: task.createdAt });
          const outText = out?.text || out?.chunk || "";
          if (outText) items.push({ kind: "assistant", text: outText, time: task?.lastUpdatedAt || "" });
          session.timeline = foldTimelineItems(items);
        }
      }
    }

    let list = Array.from(byKey.values())
      .filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()))
      .sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (b.status === "running" && a.status !== "running") return 1;
      return b.mtimeMs - a.mtimeMs;
    });

    const projects = discoverAgentProjects({
      homeDir,
      allowedRoots: config.state.allowedRoots,
      sessions: list,
      registryDir: agentHub.store?.baseDir || "",
    });

    if (engineFilter && engineFilter !== "all") {
      list = list.filter((s) => s.engine === engineFilter);
    }
    if (runningOnly) {
      list = list.filter((s) => s.status === "running" || s.status === "waiting");
    }
    const cleanProjFilter = String(projectFilter || "").trim();
    if (cleanProjFilter && cleanProjFilter !== "all") {
      const targetKey = normalizeProjectPathKey(cleanProjFilter);
      const lowerFilter = cleanProjFilter.toLowerCase();
      list = list.filter((s) => {
        if (s.cwd && normalizeProjectPathKey(s.cwd) === targetKey) return true;
        const bn = s.projectName || (s.cwd ? path.basename(s.cwd) : "");
        return bn && bn.toLowerCase() === lowerFilter;
      });
    }

    return {
      projects,
      sessions: list.map(({ mtimeMs, ...rest }) => rest),
      engines: probes.map((p) => ({
        engine: p.engine,
        installed: Boolean(p.installed),
        available: Boolean(p.available),
        cliInstalled: Boolean(p.cliInstalled),
        cliReady: Boolean(p.cliReady),
        desktopInstalled: Boolean(p.desktopInstalled),
        desktopRunning: Boolean(p.desktopRunning),
        activationMode: p.activationMode || (p.available ? "cli_ready" : "not_installed"),
        supportsPush: Boolean(p.supportsPush),
        foregroundPush: Boolean(p.foregroundPush),
        queueSupported: Boolean(p.queueSupported),
        bundledBin: Boolean(p.bundledBin),
        windowDetected: Boolean(p.windowDetected),
        transport: p.transport || "none",
        acpSupported: Boolean(p.acpSupported),
        acpCommand: p.acpCommand || "",
        protocolVersion: p.acpSupported ? p.protocolVersion ?? 1 : null,
        foregroundHint: p.foregroundHint || "",
        issue: p.issue ?? null,
        nextStep: p.nextStep || "",
      })),
    };
  }

  async function dispatchFollowUpNow(session, prompt) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入内容");
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }

    const cwd = session.cwd
      ? await config.resolveAllowedPath(session.cwd, { mustExist: true }).catch(() => config.state.allowedRoots[0] || config.state.cwd)
      : config.state.allowedRoots[0] || config.state.cwd;

    if (session.registeredAgentId) {
      const res = await agentHub.dispatchTask({
        target: session.registeredAgentId,
        prompt: cleanPrompt,
        cwd,
        from_agent: "web-ui",
      });
      emitChange({ type: "session_dispatched", sessionId: session.id });
      return res;
    }

    const provider = agentHub.providers.get(session.engine);
    const probe = provider?.probe();
    const isAcpSession = Boolean(
      session.transport === "acp" ||
        probe?.transport === "acp" ||
        agentHub.acpManager?.hasSession?.(session.sessionId) ||
        (session.engine === "antigravity" && !probe?.running && probe?.acpSupported)
    );
    if (isAcpSession) {
      const res = await agentHub.dispatchTask({
        target: `${session.engine}:${session.sessionId}`,
        engine: session.engine,
        prompt: cleanPrompt,
        cwd,
        profile: "acp",
        from_agent: "web-ui",
      });
      emitChange({ type: "session_dispatched", sessionId: session.id, taskId: res?.task?.taskId, transport: "acp" });
      return res;
    }
    if (!provider || !probe?.available || typeof provider.pushMessage !== "function") {
      throw new Error(probe?.nextStep || "当前工具不支持直接继续对话");
    }

    const task = agentHub.store.createTask({
      engine: session.engine,
      targetAgent: `${session.engine}:${session.sessionId.slice(0, 8)}`,
      fromAgent: "web-ui",
      sessionId: session.sessionId,
      title: summarizeTitle(cleanPrompt, session.title),
      prompt: cleanPrompt,
      cwd,
      remoteStopSupported: session.engine !== "antigravity",
    });

    const pushRes = await agentHub.pushTask(provider, task, {
      targetId: session.sessionId,
      title: "远程工作台追问",
      message: cleanPrompt,
      cwd,
      asUser: true,
      taskId: task.taskId,
      store: agentHub.store,
    });
    if (pushRes?.pid) {
      agentHub.store.updateTask(task.taskId, { pid: pushRes.pid, remoteStopSupported: true });
    }
    emitChange({
      type: "session_dispatched",
      sessionId: session.id,
      taskId: task.taskId,
      transport: pushRes?.transport,
      foregroundVisible: pushRes?.foregroundVisible,
    });
    return {
      ok: true,
      queued: Boolean(pushRes?.queued),
      taskId: task.taskId,
      ...(pushRes?.transport ? { transport: pushRes.transport } : {}),
      ...(typeof pushRes?.foregroundVisible === "boolean" ? { foregroundVisible: pushRes.foregroundVisible } : {}),
    };
  }

  async function drainQueues() {
    if (draining || followUpQueues.size === 0) return;
    draining = true;
    try {
      const { sessions } = collectAll();
      const map = new Map(sessions.map((s) => [s.id, s]));
      for (const [id, queue] of followUpQueues.entries()) {
        if (!queue.length) {
          followUpQueues.delete(id);
          continue;
        }
        const cur = map.get(id);
        if (!cur) {
          followUpQueues.delete(id);
          continue;
        }
        if (cur.status !== "running") {
          const nextItem = queue.shift();
          if (!queue.length) followUpQueues.delete(id);
          try {
            await dispatchFollowUpNow(cur, nextItem.prompt);
          } catch {
            // Leave remaining items untouched if dispatch fails
          }
        }
      }
    } finally {
      draining = false;
    }
  }

  const queueTimer = setInterval(() => {
    void drainQueues();
  }, 2500);
  queueTimer.unref?.();

  async function createProject({
    project = "",
    name = "",
    path: explicitPath = "",
    parent_dir = "",
    git_init = true,
    engines,
  } = {}) {
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }
    const result = await agentHub.manageProject(
      {
        action: "create",
        project,
        name,
        path: explicitPath,
        parent_dir,
        git_init: git_init !== false,
        ...(Array.isArray(engines) ? { engines } : {}),
      },
      { caller: { id: "web-ui" } }
    );
    emitChange({ type: "projects_updated", path: result.project?.path || "" });
    return result;
  }

  async function createNewSession({
    engine,
    project = "",
    cwd = "",
    createProject: shouldCreateProject = false,
    gitInit = true,
    prompt,
    newSession = true,
  }) {
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入任务内容");
    const cleanProj = String(project || "").trim();
    const resolvedCwd =
      cleanProj || shouldCreateProject
        ? undefined
        : await config.resolveAllowedPath(cwd || config.state.allowedRoots[0] || ".", { mustExist: true });
    const res = await agentHub.dispatchTask({
      engine: String(engine || "auto").trim(),
      prompt: cleanPrompt,
      ...(cleanProj ? { project: cleanProj } : {}),
      ...(resolvedCwd ? { cwd: resolvedCwd } : cwd ? { cwd } : {}),
      ...(shouldCreateProject ? { create_project: true, git_init: gitInit !== false } : {}),
      new_session: newSession !== false,
      title: summarizeTitle(cleanPrompt, "新建会话"),
      from_agent: "web-ui",
    });
    const task = res.task || {};
    const newId = task.sessionId ? `${task.engine}:${task.sessionId}` : `task:${task.taskId}`;
    emitChange({ type: "session_created", sessionId: newId });
    return { ok: true, sessionKey: newId, task };
  }

  async function sendToSession({ id, prompt, forceQueue = false }) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入内容");
    const { sessions, engines } = collectAll({ detailId: id });
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Error("未找到对应会话");
    const engineMeta = engines.find((e) => e.engine === session.engine);
    const supportsLiveConcurrentPush = Boolean(
      session.engine === "antigravity" || engineMeta?.foregroundPush || engineMeta?.queueSupported
    );

    // Separate queue vs live push when a non-concurrent CLI session is currently running
    if (forceQueue || (session.status === "running" && !supportsLiveConcurrentPush)) {
      const list = followUpQueues.get(id) || [];
      const entry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        prompt: cleanPrompt,
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
      followUpQueues.set(id, list);
      emitChange({ type: "session_queued", sessionId: id });
      return { ok: true, queued: true, queuedCount: list.length };
    }

    return dispatchFollowUpNow(session, cleanPrompt);
  }

  function clearQueue(id) {
    followUpQueues.delete(id);
    emitChange({ type: "queue_cleared", sessionId: id });
    return { ok: true };
  }

  async function stopSession({ id }) {
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }
    followUpQueues.delete(id);
    const { sessions } = collectAll({ detailId: id });
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Error("未找到对应会话");

    if (session.activeTaskId) {
      const res = await agentHub.getOrUpdateResult({
        task_id: session.activeTaskId,
        action: "cancel",
        message: "Stopped from Web UI",
      });
      emitChange({ type: "session_stopped", sessionId: id });
      return { ok: true, stopped: true, detail: res.task?.statusMessage || "" };
    }

    // Fallback if task record has PID
    if (session.pid && isPidAlive(session.pid)) {
      const killed = await killProcessTree(session.pid);
      emitChange({ type: "session_stopped", sessionId: id });
      return { ok: true, stopped: killed };
    }

    return { ok: true, stopped: false };
  }

  async function respondToPermission({ id = "", taskId = "", requestId = "", optionId = "", allow, cancelled = false } = {}) {
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }
    let resolvedTaskId = String(taskId || "").trim();
    let resolvedSessionId = "";
    if (id) {
      const { sessions } = collectAll({ detailId: id });
      const found = sessions.find((s) => s.id === id);
      if (found) {
        if (!resolvedTaskId && found.activeTaskId) resolvedTaskId = found.activeTaskId;
        if (found.sessionId) resolvedSessionId = found.sessionId;
      }
    }
    const res = agentHub.respondToAcpPermission({
      taskId: resolvedTaskId,
      sessionId: resolvedSessionId,
      requestId,
      optionId,
      allow,
      cancelled: Boolean(cancelled),
    });
    if (!res.ok) {
      throw new Error(res.error || "未找到待审批的 ACP 权限请求");
    }
    emitChange({ type: "session_permission_resolved", sessionId: id || resolvedSessionId, taskId: res.taskId });
    return res;
  }

  function close() {
    clearInterval(queueTimer);
    agentHub?.events?.off?.("change", onHubChange);
  }

  return {
    events,
    listSessions: (opts) => collectAll(opts),
    getSessionDetail: (id) => {
      const { sessions, engines } = collectAll({ detailId: id });
      const found = sessions.find((s) => s.id === id) || null;
      return { session: found, engines };
    },
    createProject,
    createNewSession,
    sendToSession,
    clearQueue,
    stopSession,
    respondToPermission,
    close,
  };
}
