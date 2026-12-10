import { execFile } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { EventEmitter } from "node:events";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

import { getEngineModelCatalog, getEngineModelCatalogSync, normalizeEffortToken } from "../agents/model-catalog.js";
import {
  discoverAgentProjects,
  normalizeProjectPathKey,
  readAntigravityWorkspaceMap,
  readZCodeProjectIndexMap,
} from "../agents/projects.js";
import { isPidAlive, isUuid, killProcessTree } from "../agents/providers.js";
import { sanitizeSensitiveText } from "../agents/store.js";
import { listArmedEngineSessions, readArmedEngineSession, readArmedZCodeSession } from "../agents/zcode-inbox.js";
import {
  cleanToolOutput as cleanToolOutputBase,
  convertDshExtraEvent,
  enrichToolStepWithOutput,
  extractCollabHintFromCall,
  extractExitCode,
  normalizeToolStep as normalizeToolStepBase,
  parseInboundCollabHeader,
  unwrapStructuredToolOutput,
} from "./tool-normalizer.js";
import { buildSessionCollaborationContext } from "./collab-nodes.js";
import { foldTimelineItems as foldTimelineItemsBase } from "./turn-folding.js";
import { createStepDetailStore, stripTimelineStepPayloads } from "./step-details.js";
import {
  annotateSessionsWithProjects,
  buildFastDshIndexEntries,
  hydrateDshEntryIfNeeded,
  listAllCodexRolloutFiles,
  loadCodexThreadHistoryItems,
  paginateSessionsIndex,
  readCodexSqliteThreads,
} from "./session-index.js";
import { collectOpenCodeQuota, collectZCodeQuota } from "./engine-quota.js";
import { openUiDb } from "./ui-db.js";

const ACTIVE_MTIME_WINDOW_MS = 85_000;
const MAX_SESSIONS_PER_ENGINE = 500;
const DAY_MS = 86_400_000;
const TURNS_PARSER_VERSION = 3;

function cleanToolOutput(rawOutput) {
  return cleanToolOutputBase(rawOutput, sanitizeSensitiveText);
}

function normalizeToolStep(raw, cwd = "") {
  return normalizeToolStepBase(raw, cwd, { sanitize: sanitizeSensitiveText });
}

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

function streamJsonLines(filePath, onLine, { chunkSize = 262144, maxLineBytes = 4 * 1024 * 1024 } = {}) {
  let fd = -1;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    if (st.size <= 0) return { mtimeMs: st.mtimeMs, size: 0 };
    const buf = Buffer.allocUnsafe(chunkSize);
    let carry = Buffer.alloc(0);
    while (true) {
      const bytesRead = readSync(fd, buf, 0, chunkSize, null);
      if (bytesRead <= 0) break;
      const chunk = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      let start = 0;
      while (true) {
        const nl = chunk.indexOf(10, start);
        if (nl === -1) break;
        const end = nl > start && chunk[nl - 1] === 13 ? nl - 1 : nl;
        const len = end - start;
        if (len > 0 && len <= maxLineBytes) {
          onLine(chunk.toString("utf8", start, end));
        }
        start = nl + 1;
      }
      carry = start < chunk.length && chunk.length - start <= maxLineBytes ? Buffer.from(chunk.subarray(start)) : Buffer.alloc(0);
    }
    if (carry.length > 0 && carry.length <= maxLineBytes) {
      let end = carry.length;
      if (end > 0 && carry[end - 1] === 13) end -= 1;
      if (end > 0) onLine(carry.toString("utf8", 0, end));
    }
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return { mtimeMs: 0, size: 0 };
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch {}
    }
  }
}

function streamBufferLines(buf, onLine, { maxLineBytes = 4 * 1024 * 1024 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return;
  let start = 0;
  while (start < buf.length) {
    const nl = buf.indexOf(10, start);
    const lineEnd = nl === -1 ? buf.length : nl;
    const end = lineEnd > start && buf[lineEnd - 1] === 13 ? lineEnd - 1 : lineEnd;
    if (end > start && end - start <= maxLineBytes) {
      onLine(buf.toString("utf8", start, end));
    }
    if (nl === -1) break;
    start = nl + 1;
  }
}

function formatCodexWindowLabel(windowMinutes, fallback = "5h") {
  const mins = Number(windowMinutes);
  if (!Number.isFinite(mins) || mins <= 0) return fallback;
  if (mins === 300) return "5h";
  if (mins === 10080) return "7d";
  if (mins === 43200) return "30d";
  if (mins % 1440 === 0) return `${Math.round(mins / 1440)}d`;
  if (mins % 60 === 0) return `${Math.round(mins / 60)}h`;
  return `${mins}m`;
}

function parseCodexRateLimits(rl) {
  if (!rl || typeof rl !== "object") return null;
  const parseBucket = (b, fallbackWindow) => {
    if (!b || !Number.isFinite(Number(b.used_percent))) return null;
    const usedPercent = Math.max(0, Math.min(100, Math.round(Number(b.used_percent))));
    const windowMinutes = Number(b.window_minutes) || 0;
    const window = formatCodexWindowLabel(windowMinutes, fallbackWindow);
    const resetSec = Number(b.resets_at) || 0;
    return {
      window,
      windowMinutes,
      usedPercent,
      remainingPercent: Math.max(0, 100 - usedPercent),
      resetAt: resetSec > 0 ? new Date(resetSec * 1000).toISOString() : "",
    };
  };
  const primary = parseBucket(rl.primary, "5h");
  const secondary = parseBucket(rl.secondary, "7d");
  if (!primary && !secondary) return null;
  const parts = [];
  if (primary) parts.push(`${primary.window} ${primary.usedPercent}%`);
  if (secondary) parts.push(`${secondary.window} ${secondary.usedPercent}%`);
  return {
    quotaPct: primary ? primary.usedPercent : secondary ? secondary.usedPercent : null,
    quotaLabel: parts.join(" / "),
    rateLimits: {
      planType: rl.plan_type ? String(rl.plan_type) : "",
      ...(primary ? { primary } : {}),
      ...(secondary ? { secondary } : {}),
      ...(rl.credits && typeof rl.credits === "object" ? { credits: rl.credits } : {}),
    },
  };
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

export function foldTimelineItems(rawItems, opts = {}) {
  const optObj = typeof opts === "number" ? { maxItems: opts } : opts || {};
  return foldTimelineItemsBase(rawItems, {
    ...optObj,
    stripInjectedXml,
    sanitize: sanitizeSensitiveText,
  });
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
    if (SUMMARY_CACHE.size > 4000) {
      let drop = 500;
      for (const k of SUMMARY_CACHE.keys()) {
        SUMMARY_CACHE.delete(k);
        if (--drop <= 0) break;
      }
    }
    SUMMARY_CACHE.set(cacheKey, { mtimeMs, summary: { ...result } });
  }
  return result;
}

function parseAntigravityEntries(linesOrStream, { wsInfo, id, logFile, mtimeMs, size = 0, needFull = false, collabCtx = null } = {}) {
  let title = "";
  let inboundCollabHint = null;
  let last = null;
  let preview = "";
  let model = "";
  let contextTokens = 0;
  let outputTokens = 0;
  let totalOutputTokens = 0;
  const rawItems = [];
  const toolMap = new Map();

  const processLine = (line) => {
    if (!line) return;
    let e;
    try { e = JSON.parse(line); } catch { return; }
    last = e;
    const time = e.created_at || "";
    if (!title && (e.source === "USER" || e.type === "USER_INPUT" || (e.type === "GENERIC" && e.source === "USER"))) {
      if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(e.content);
      title = summarizeTitle(e.content);
    }
    if (e.model) model = String(e.model);
    const inTok = Number(e.input_tokens || 0) + Number(e.cache_read_tokens || 0);
    if (inTok > 0) contextTokens = inTok;
    const outTok = Number(e.output_tokens || 0);
    if (outTok > 0) {
      outputTokens = outTok;
      totalOutputTokens += outTok;
    }
    const c = stripInjectedXml(e.content || "");
    if (c) preview = c.replace(/\s+/g, " ").slice(0, 140);

    if (!needFull) return;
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
          wsInfo?.cwd || ""
        );
        const toolItem = { kind: "tool", ...step };
        rawItems.push(toolItem);
        if (toolItem.id) toolMap.set(toolItem.id, toolItem);
      }
    } else if ((e.type === "TOOL_RESPONSE" || e.source === "TOOL") && e.tool_call_id) {
      const target = toolMap.get(String(e.tool_call_id));
      if (target) {
        enrichToolStepWithOutput(target, e.content || e.output || "", {
          isError: Boolean(e.is_error || e.status === "ERROR"),
          sanitize: sanitizeSensitiveText,
        });
      }
    }
  };

  let resolvedMtime = mtimeMs;
  let resolvedSize = size;
  if (typeof linesOrStream === "function") {
    const st = linesOrStream(processLine);
    if (st?.mtimeMs) resolvedMtime = st.mtimeMs;
    if (st?.size >= 0) resolvedSize = st.size;
  } else {
    for (const line of linesOrStream.headLines || []) {
      try {
        const obj = JSON.parse(line);
        if (!title && (obj.source === "USER" || obj.type === "USER_INPUT" || (obj.type === "GENERIC" && obj.source === "USER"))) {
          if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(obj.content);
          title = summarizeTitle(obj.content);
          if (title) break;
        }
      } catch {}
    }
    for (const line of linesOrStream.tailLines || []) {
      processLine(line);
    }
  }

  const ageMs = Date.now() - resolvedMtime;
  const lastToolCalls = Array.isArray(last?.tool_calls) ? last.tool_calls : [];
  const agTerminalDone = Boolean(
    last &&
      ((last.type === "PLANNER_RESPONSE" && lastToolCalls.length === 0 && last.status === "DONE") ||
        last.type === "TASK_COMPLETE" ||
        last.status === "DONE")
  );
  let status = "ready";
  if (last) {
    const hasAsk = lastToolCalls.some((tc) => tc?.name === "ask_question");
    if (hasAsk && ageMs < 86_400_000) {
      status = "waiting";
    } else if (ageMs < ACTIVE_MTIME_WINDOW_MS && !agTerminalDone) {
      status = "running";
    }
  }

  if (!title) title = summarizeTitle(preview, `会话 ${id.slice(0, 8)}`);
  const resolvedCwd = wsInfo?.cwd || "";
  const usage =
    model || contextTokens > 0 || outputTokens > 0
      ? {
          ...(model ? { model } : {}),
          ...(contextTokens > 0 ? { contextTokens } : {}),
          ...(outputTokens > 0 ? { outputTokens } : {}),
          ...(totalOutputTokens > 0 ? { totalTokens: contextTokens + totalOutputTokens } : {}),
        }
      : undefined;

  return {
    id: `antigravity:${id}`,
    sessionId: id,
    engine: "antigravity",
    title,
    cwd: resolvedCwd,
    ...(wsInfo?.projectName ? { projectName: wsInfo.projectName } : resolvedCwd ? { projectName: path.basename(resolvedCwd) } : {}),
    status,
    ...(agTerminalDone ? { _logTerminalDone: true } : {}),
    updatedAt: new Date(resolvedMtime).toISOString(),
    mtimeMs: resolvedMtime,
    sourcePath: logFile,
    sourceMtimeMs: resolvedMtime,
    sourceSize: resolvedSize,
    preview,
    ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
    ...(usage ? { usage } : {}),
    canReply: true,
    canStop: false,
    timeline: needFull
      ? foldTimelineItems(rawItems, {
          maxItems: 0,
          sessionStatus: status,
          cwd: resolvedCwd,
          collabCtx,
          currentSessionId: `antigravity:${id}`,
        })
      : undefined,
  };
}

function parseSingleAntigravityDir(d, wsInfo, needFull = false, { collabCtx = null } = {}) {
  return withSummaryCache(`ag:${d.logFile}`, d.mtimeMs, needFull, () => {
    if (needFull) {
      return parseAntigravityEntries((onLine) => streamJsonLines(d.logFile, onLine), {
        wsInfo,
        id: d.id,
        logFile: d.logFile,
        mtimeMs: d.mtimeMs,
        size: d.size || 0,
        needFull: true,
        collabCtx,
      });
    }
    const win = readJsonLinesWindow(d.logFile, {
      headBytes: 32768,
      tailBytes: 32768,
    });
    return parseAntigravityEntries(win, {
      wsInfo,
      id: d.id,
      logFile: d.logFile,
      mtimeMs: win.mtimeMs || d.mtimeMs,
      size: win.size || d.size || 0,
      needFull: false,
      collabCtx,
    });
  });
}

function loadAntigravitySessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  const full = path.join(homeDir, ".gemini", "antigravity", "brain", sessionId);
  const logCompact = path.join(full, ".system_generated", "logs", "transcript.jsonl");
  const logFull = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
  const logFile =
    existingMeta?.sourcePath && existsSync(existingMeta.sourcePath)
      ? existingMeta.sourcePath
      : existsSync(logCompact)
      ? logCompact
      : existsSync(logFull)
      ? logFull
      : "";
  if (!logFile) return null;
  try {
    const st = statSync(logFile);
    const wsMap = readAntigravityWorkspaceMap(homeDir);
    return parseSingleAntigravityDir(
      { id: sessionId, full, logFile, mtimeMs: st.mtimeMs, size: st.size },
      wsMap.get(sessionId),
      true,
      { collabCtx }
    );
  } catch {
    return null;
  }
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
        return { id: name, full, logFile, mtimeMs: st.mtimeMs, size: st.size || 0 };
      })
      .filter((d) => d.logFile)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_SESSIONS_PER_ENGINE);
  } catch {
    return [];
  }

  const wsMap = readAntigravityWorkspaceMap(homeDir);
  return dirs.map((d, idx) => {
    const wsInfo = wsMap.get(d.id);
    const needFull = detailTargetId === `antigravity:${d.id}`;
    if (!needFull && idx >= 48) {
      const hit = SUMMARY_CACHE.get(`ag:${d.logFile}`);
      if (hit && hit.mtimeMs === d.mtimeMs) {
        return { ...hit.summary };
      }
      const resolvedCwd = wsInfo?.cwd || "";
      return {
        id: `antigravity:${d.id}`,
        sessionId: d.id,
        engine: "antigravity",
        title: wsInfo?.projectName ? `${wsInfo.projectName} · ${d.id.slice(0, 8)}` : `会话 ${d.id.slice(0, 8)}`,
        cwd: resolvedCwd,
        ...(wsInfo?.projectName ? { projectName: wsInfo.projectName } : resolvedCwd ? { projectName: path.basename(resolvedCwd) } : {}),
        status: "ready",
        updatedAt: new Date(d.mtimeMs).toISOString(),
        mtimeMs: d.mtimeMs,
        sourcePath: d.logFile,
        sourceMtimeMs: d.mtimeMs,
        sourceSize: d.size,
        preview: "",
        canReply: true,
        canStop: false,
      };
    }
    return parseSingleAntigravityDir(d, wsInfo, needFull);
  });
}

// 2. Codex scanner (handles SQLite threads + 100MB+ rollout JSONL sorted strictly by mtime)
function listRecentCodexFiles(codexRoot, limit = MAX_SESSIONS_PER_ENGINE) {
  return listAllCodexRolloutFiles(codexRoot).slice(0, limit);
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

function parseCodexRolloutFile(fileInfo, { sessionId, cwd, needFull = false, collabCtx = null } = {}) {
  const fullId = `codex:${sessionId}`;
  return withSummaryCache(`codex:${fileInfo.full}`, fileInfo.mtimeMs, needFull, () => {
    let title = "";
    let inboundCollabHint = null;
    let lastMeaningfulType = "";
    let preview = "";
    let model = "";
    let contextTokens = 0;
    let contextWindow = 0;
    let quotaPct = null;
    let quotaLabel = "";
    let rateLimits = undefined;
    const rawItems = [];
    const callMap = new Map();
    const outboundCollabHints = [];
    const seenOutRefs = new Set();
    let resolvedSize = Number(fileInfo.size) || 0;
    let resolvedMtime = Number(fileInfo.mtimeMs) || 0;

    const processLine = (line) => {
      if (!line) return;
      let obj;
      try { obj = JSON.parse(line); } catch { return; }
      const time = obj.timestamp || "";
      if (obj.type === "event_msg" && obj.payload?.type === "user_message" && obj.payload?.message) {
        if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(obj.payload.message);
        const cand = summarizeTitle(obj.payload.message);
        if (cand && !title) title = cand;
      } else if (obj.type === "turn_context" && obj.payload) {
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
        const parsedRl = parseCodexRateLimits(obj.payload.rate_limits);
        if (parsedRl) {
          quotaPct = parsedRl.quotaPct;
          quotaLabel = parsedRl.quotaLabel;
          rateLimits = parsedRl.rateLimits;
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
            if (p.role === "user" && !inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(clean);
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
          p.type === "local_shell_call" ||
          p.type === "web_search_call"
        ) {
          lastMeaningfulType = "tool_call";
          const argsVal =
            p.arguments ??
            p.input ??
            (p.action?.command ? { command: p.action.command, workdir: p.action.working_directory } : p.action || "");
          if (outboundCollabHints.length < 6) {
            const cHint = extractCollabHintFromCall(p.name, argsVal);
            if (cHint && !seenOutRefs.has(cHint.targetRef)) {
              seenOutRefs.add(cHint.targetRef);
              outboundCollabHints.push(cHint);
            }
          }
          if (needFull) {
            const step = normalizeToolStep(
              {
                id: p.call_id || p.id || "",
                name: p.name || (p.type === "local_shell_call" ? "local_shell_call" : p.type === "web_search_call" ? "web_search" : "tool"),
                arguments: argsVal,
                time,
              },
              cwd
            );
            const toolItem = { kind: "tool", ...step };
            rawItems.push(toolItem);
            if (toolItem.id) callMap.set(toolItem.id, toolItem);
          }
        } else if (
          needFull &&
          (p.type === "custom_tool_call_output" ||
            p.type === "function_call_output" ||
            p.type === "local_shell_call_output")
        ) {
          const target = callMap.get(String(p.call_id || ""));
          if (target) {
            enrichToolStepWithOutput(target, p.output, {
              sanitize: sanitizeSensitiveText,
            });
          }
        }
      }
    };

    if (needFull) {
      const st = streamJsonLines(fileInfo.full, processLine);
      if (st.mtimeMs) resolvedMtime = st.mtimeMs;
      if (st.size >= 0) resolvedSize = st.size;
    } else {
      const headChunk = readByteSlice(fileInfo.full, 0, 229376).text;
      const headLines = headChunk.split(/\r?\n/);
      headLines.pop();
      const tailSlice = readByteSlice(fileInfo.full, -65536, 65536);
      if (tailSlice.size >= 0) resolvedSize = tailSlice.size;
      if (tailSlice.mtimeMs) resolvedMtime = tailSlice.mtimeMs;
      const tailLines = tailSlice.text.split(/\r?\n/);
      if (tailSlice.truncatedHead) tailLines.shift();

      for (let idx = 1; idx < headLines.length; idx++) {
        const line = headLines[idx];
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === "event_msg" && obj.payload?.type === "user_message" && obj.payload?.message) {
            if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(obj.payload.message);
            const cand = summarizeTitle(obj.payload.message);
            if (cand) { title = cand; break; }
          }
          if (obj.type === "response_item" && obj.payload?.type === "message" && obj.payload?.role === "user") {
            const msgTxt = extractContentText(obj.payload.content);
            if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(msgTxt);
            const cand = summarizeTitle(msgTxt);
            if (cand) { title = cand; break; }
          }
        } catch {}
      }
      for (const line of tailLines) {
        processLine(line);
      }
    }

    const ageMs = Date.now() - resolvedMtime;
    const codexTerminalDone = lastMeaningfulType === "task_complete";
    const status =
      ageMs < ACTIVE_MTIME_WINDOW_MS && lastMeaningfulType && !codexTerminalDone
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
            ...(rateLimits ? { rateLimits } : {}),
          }
        : undefined;

    return {
      id: fullId,
      sessionId,
      engine: "codex",
      title,
      cwd,
      ...(cwd ? { projectName: path.basename(cwd) } : {}),
      rolloutPath: fileInfo.full,
      sourcePath: fileInfo.full,
      sourceMtimeMs: resolvedMtime,
      sourceSize: resolvedSize,
      status,
      ...(codexTerminalDone ? { _logTerminalDone: true } : {}),
      updatedAt: new Date(resolvedMtime).toISOString(),
      mtimeMs: resolvedMtime,
      preview,
      ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
      ...(outboundCollabHints.length > 0 ? { outboundCollabHints } : {}),
      ...(usage ? { usage } : {}),
      canReply: true,
      canStop: false,
      timeline: needFull
        ? foldTimelineItems(rawItems, {
            maxItems: 0,
            sessionStatus: status,
            cwd,
            collabCtx,
            currentSessionId: fullId,
          })
        : undefined,
    };
  });
}

function loadCodexSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  let rolloutPath = existingMeta?.rolloutPath || existingMeta?.sourcePath || "";
  if (rolloutPath && !existsSync(rolloutPath)) rolloutPath = "";
  if (!rolloutPath) {
    const codexRoot = path.join(homeDir, ".codex", "sessions");
    const files = listAllCodexRolloutFiles(codexRoot);
    const match = files.find((f) => f.name.includes(sessionId)) || files.find((f) => extractCodexHeadMeta(f.full, f.name).sessionId === sessionId);
    if (match) rolloutPath = match.full;
  }

  if (rolloutPath && existsSync(rolloutPath)) {
    try {
      const st = statSync(rolloutPath);
      const headMeta = extractCodexHeadMeta(rolloutPath, path.basename(rolloutPath));
      const parsed = parseCodexRolloutFile(
        { full: rolloutPath, name: path.basename(rolloutPath), mtimeMs: st.mtimeMs, size: st.size },
        { sessionId: headMeta.sessionId || sessionId, cwd: headMeta.cwd || existingMeta?.cwd || "", needFull: true, collabCtx }
      );
      if (parsed) {
        return {
          ...(existingMeta || {}),
          ...parsed,
          title: parsed.title || existingMeta?.title,
        };
      }
    } catch {}
  }

  const base = existingMeta || readCodexSqliteThreads(homeDir, { limit: MAX_SESSIONS_PER_ENGINE }).find((r) => r.sessionId === sessionId);
  if (!base) return null;
  const rawItems = loadCodexThreadHistoryItems(homeDir, sessionId, base.cwd || "", {
    limit: 0,
    sanitize: sanitizeSensitiveText,
    stripInjectedXml,
  });
  return {
    ...base,
    timeline: Array.isArray(rawItems)
      ? foldTimelineItems(rawItems, {
          maxItems: 0,
          sessionStatus: base.status || "ready",
          cwd: base.cwd || "",
          collabCtx,
          currentSessionId: `codex:${sessionId}`,
        })
      : [],
  };
}

export function scanCodexSessions(homeDir, detailTargetId = "") {
  const codexRoot = path.join(homeDir, ".codex", "sessions");
  const sqliteRows = readCodexSqliteThreads(homeDir, { limit: MAX_SESSIONS_PER_ENGINE });
  const files = listRecentCodexFiles(codexRoot, MAX_SESSIONS_PER_ENGINE);

  const bySid = new Map();
  for (const row of sqliteRows) {
    bySid.set(row.sessionId, row);
  }

  const hasSqlite = sqliteRows.length > 0;
  const eagerParseCount = hasSqlite ? 24 : files.length;

  for (let idx = 0; idx < files.length; idx += 1) {
    const f = files[idx];
    const fnUuid = f.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    const quickSid = fnUuid ? fnUuid[1] : "";
    const existing = quickSid ? bySid.get(quickSid) : null;
    const fullId = quickSid ? `codex:${quickSid}` : "";
    const needFull = Boolean(detailTargetId && fullId && detailTargetId === fullId);

    if (needFull || !existing || idx < eagerParseCount) {
      const { sessionId, cwd } = extractCodexHeadMeta(f.full, f.name);
      const targetFull = `codex:${sessionId}`;
      const isTarget = detailTargetId === targetFull;
      const parsed = parseCodexRolloutFile(f, { sessionId, cwd: cwd || existing?.cwd || "", needFull: isTarget });
      if (parsed) {
        const merged = existing
          ? {
              ...existing,
              ...parsed,
              title: parsed.title || existing.title,
              preview: parsed.preview || existing.preview,
              mtimeMs: Math.max(existing.mtimeMs || 0, parsed.mtimeMs || 0),
              updatedAt: new Date(Math.max(existing.mtimeMs || 0, parsed.mtimeMs || 0)).toISOString(),
            }
          : parsed;
        bySid.set(sessionId, merged);
      }
    } else if (existing) {
      if (f.mtimeMs > (existing.mtimeMs || 0)) {
        existing.mtimeMs = f.mtimeMs;
        existing.updatedAt = new Date(f.mtimeMs).toISOString();
      }
      if (!existing.rolloutPath) existing.rolloutPath = f.full;
    }
  }

  const out = Array.from(bySid.values()).sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  if (detailTargetId && detailTargetId.startsWith("codex:")) {
    const targetSid = detailTargetId.slice("codex:".length);
    const idx = out.findIndex((x) => x.sessionId === targetSid);
    if (idx >= 0 && !out[idx].timeline) {
      const detailed = loadCodexSessionDetail(homeDir, targetSid, out[idx]);
      if (detailed) out[idx] = detailed;
    }
  }
  return out.slice(0, MAX_SESSIONS_PER_ENGINE);
}

// 3. Claude Code scanner
// 3. Claude Code scanner & full streaming loader
function parseSingleClaudeJsonl(f, { sessionId, needFull = false, collabCtx = null } = {}) {
  const fullId = `claude:${sessionId}`;
  return withSummaryCache(`claude:${f.full}`, f.mtimeMs, needFull, () => {
    let cwd = "";
    let customTitle = "";
    let firstPrompt = "";
    let inboundCollabHint = null;
    let preview = "";
    let lastTurnRole = "";
    let model = "";
    let contextTokens = 0;
    let outputTokens = 0;
    const rawItems = [];
    const toolMap = new Map();
    const outboundCollabHints = [];
    const seenOutRefs = new Set();
    let resolvedMtime = Number(f.mtimeMs) || 0;
    let resolvedSize = Number(f.size) || 0;

    const processLine = (line, isTailOrFull = true) => {
      if (!line) return;
      let obj;
      try { obj = JSON.parse(line); } catch { return; }
      if (!cwd && obj.cwd) cwd = String(obj.cwd);
      if (obj.type === "custom-title" && obj.customTitle) customTitle = String(obj.customTitle);
      if (!firstPrompt && obj.type === "user" && obj.message?.content) {
        const txt = extractContentText(obj.message.content);
        if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(txt);
        const clean = summarizeTitle(txt);
        if (clean) firstPrompt = clean;
      }
      if (!isTailOrFull) return;

      const time = obj.timestamp || "";
      if (obj.type === "user" && obj.message) {
        const content = obj.message.content;
        if (Array.isArray(content) && needFull) {
          for (const c of content) {
            if (c?.type === "tool_result" && c.tool_use_id) {
              const target = toolMap.get(String(c.tool_use_id));
              if (target) {
                const outStr = extractContentText(c.content) || String(c.content || "");
                enrichToolStepWithOutput(target, outStr, {
                  isError: Boolean(c.is_error),
                  sanitize: sanitizeSensitiveText,
                });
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
            if (!inboundCollabHint) inboundCollabHint = parseInboundCollabHeader(txt);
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
          if (Number(u.output_tokens || 0) > 0) outputTokens = Number(u.output_tokens);
        }
        const content = obj.message.content;
        if (Array.isArray(content)) {
          const hasToolUse = content.some((b) => b?.type === "tool_use");
          for (const block of content) {
            if (block?.type === "thinking" && block.thinking && needFull) {
              rawItems.push({ kind: "thinking", text: block.thinking, time });
            } else if (block?.type === "tool_use") {
              lastTurnRole = "tool_use";
              if (outboundCollabHints.length < 6) {
                const cHint = extractCollabHintFromCall(block.name, block.input);
                if (cHint && !seenOutRefs.has(cHint.targetRef)) {
                  seenOutRefs.add(cHint.targetRef);
                  outboundCollabHints.push(cHint);
                }
              }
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
                const toolItem = { kind: "tool", ...step };
                rawItems.push(toolItem);
                if (toolItem.id) toolMap.set(toolItem.id, toolItem);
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
    };

    if (needFull) {
      const st = streamJsonLines(f.full, (line) => processLine(line, true));
      if (st.mtimeMs) resolvedMtime = st.mtimeMs;
      if (st.size >= 0) resolvedSize = st.size;
    } else {
      const win = readJsonLinesWindow(f.full, {
        headBytes: 32768,
        tailBytes: 49152,
      });
      if (win.mtimeMs) resolvedMtime = win.mtimeMs;
      if (win.size >= 0) resolvedSize = win.size;
      for (const line of win.headLines) processLine(line, false);
      for (const line of win.tailLines) processLine(line, true);
    }

    const ageMs = Date.now() - resolvedMtime;
    const claudeTerminalDone = lastTurnRole === "assistant";
    const status =
      ageMs < ACTIVE_MTIME_WINDOW_MS && (lastTurnRole === "user" || lastTurnRole === "tool_use")
        ? "running"
        : "ready";

    const title =
      summarizeTitle(customTitle) ||
      firstPrompt ||
      (cwd ? `${path.basename(cwd)} · ${sessionId.slice(0, 8)}` : `Claude ${sessionId.slice(0, 8)}`);

    const usage =
      model || contextTokens > 0 || outputTokens > 0
        ? {
            ...(model ? { model } : {}),
            ...(contextTokens > 0 ? { contextTokens } : {}),
            ...(contextTokens > 0 ? { contextWindow: 200000 } : {}),
            ...(outputTokens > 0 ? { outputTokens } : {}),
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
      ...(claudeTerminalDone ? { _logTerminalDone: true } : {}),
      updatedAt: new Date(resolvedMtime).toISOString(),
      mtimeMs: resolvedMtime,
      sourcePath: f.full,
      sourceMtimeMs: resolvedMtime,
      sourceSize: resolvedSize,
      preview,
      ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
      ...(outboundCollabHints.length > 0 ? { outboundCollabHints } : {}),
      ...(usage ? { usage } : {}),
      canReply: true,
      canStop: false,
      timeline: needFull
        ? foldTimelineItems(rawItems, {
            maxItems: 0,
            sessionStatus: status,
            cwd,
            collabCtx,
            currentSessionId: fullId,
          })
        : undefined,
    };
  });
}

function loadClaudeSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  let filePath = existingMeta?.sourcePath || "";
  if (filePath && !existsSync(filePath)) filePath = "";
  if (!filePath) {
    const projectsRoot = path.join(homeDir, ".claude", "projects");
    if (existsSync(projectsRoot)) {
      try {
        for (const proj of readdirSync(projectsRoot)) {
          const candidate = path.join(projectsRoot, proj, `${sessionId}.jsonl`);
          if (existsSync(candidate)) {
            filePath = candidate;
            break;
          }
        }
      } catch {}
    }
  }
  if (!filePath) return null;
  try {
    const st = statSync(filePath);
    const base = parseSingleClaudeJsonl({ full: filePath, name: path.basename(filePath), mtimeMs: st.mtimeMs, size: st.size }, { sessionId, needFull: true, collabCtx });
    const claudeInboxRoot = path.join(homeDir, ".local-mcp", "mesh-inbox", "claude");
    const armed = readArmedEngineSession("claude", sessionId, { inboxRoot: claudeInboxRoot });
    return {
      ...base,
      inboxArmed: Boolean(armed),
      ...(armed?.pid ? { watcherPid: armed.pid } : {}),
    };
  } catch {
    return null;
  }
}

export function scanClaudeSessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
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
          if (fst.size > 0) candidates.push({ full, name: f, mtimeMs: fst.mtimeMs, size: fst.size });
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
    const base = parseSingleClaudeJsonl(f, { sessionId, needFull, collabCtx: needFull ? collabCtx : null });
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

function parseSingleDshZstd(homeDir, candidate, { needFull = false, collabCtx = null } = {}) {
  const cacheRoot = path.join(homeDir, ".dsh", "storages", "session_projcache", "sessions");
  const fullId = `dsh:${candidate.sessionId}`;
  const canDecompress = typeof zlib.zstdDecompressSync === "function";
  return withSummaryCache(`dsh:${candidate.zstdFile}`, candidate.mtimeMs, needFull, () => {
    let cwd = "";
    let openTurn = false;
    let title = "";
    for (const cacheName of [`${candidate.sessionId}.json`, `${candidate.dirName || candidate.sessionId}.json`]) {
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
    let waitingApproval = false;
    let sawAssistantMessage = false;
    const rawItems = [];
    const toolMap = new Map();
    let currentTurnStartMs = 0;

    const sizeLimit = needFull ? 64 * 1024 * 1024 : 3 * 1024 * 1024;
    if (canDecompress && candidate.size > 0 && candidate.size <= sizeLimit) {
      try {
        const rawBuf = zlib.zstdDecompressSync(readFileSync(candidate.zstdFile), {
          maxOutputLength: needFull ? 128 * 1024 * 1024 : 8 * 1024 * 1024,
        });
        streamBufferLines(rawBuf, (line) => {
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
              waitingApproval = false;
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
            } else if (obj.type === "approval/asked") {
              waitingApproval = true;
              if (needFull) {
                const evItem = convertDshExtraEvent(obj, { cwd, toolMap, sanitize: sanitizeSensitiveText });
                if (evItem) rawItems.push(evItem);
              }
            } else if (obj.type === "approval/decided") {
              waitingApproval = false;
              if (needFull) convertDshExtraEvent(obj, { cwd, toolMap, sanitize: sanitizeSensitiveText });
            } else if ((obj.type === "command/run" || obj.type === "command/done" || obj.type === "todo/write") && needFull) {
              const evItem = convertDshExtraEvent(obj, { cwd, toolMap, sanitize: sanitizeSensitiveText });
              if (evItem) rawItems.push(evItem);
            } else if (obj.type === "user/message" && obj.data) {
              const srcKind = String(obj.data?.source?.kind || "user");
              if (DSH_IGNORED_USER_SOURCES.has(srcKind)) return;
              const txt = extractContentText(obj.data.content) || String(obj.data.content || "");
              const clean = stripInjectedXml(txt);
              if (clean) {
                if (!title) title = summarizeTitle(clean);
                preview = clean.replace(/\s+/g, " ").slice(0, 140);
                if (needFull) rawItems.push({ kind: "user", text: clean, time: t });
              }
            } else if (obj.type === "assistant/message" && obj.data?.message) {
              sawAssistantMessage = true;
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
              const toolItem = { kind: "tool", ...step };
              rawItems.push(toolItem);
              if (callId) toolMap.set(callId, toolItem);
            } else if (obj.type === "job/settled" && needFull) {
              const callId = String(obj.data?.toolCall?.callId || obj.data?.toolCall?.rootCallId || "");
              const target = callId ? toolMap.get(callId) : null;
              if (target) {
                const dur =
                  Number(obj.data?.finishedAt) > Number(obj.data?.startedAt)
                    ? Math.round(Number(obj.data.finishedAt) - Number(obj.data.startedAt))
                    : 0;
                const code = extractExitCode("", String(obj.data?.detail || ""));
                if (dur > 0) target.durationMs = dur;
                if (code !== null) {
                  target.exitCode = code;
                  target.stats = { ...(target.stats || {}), exitCode: code };
                  if (code !== 0) target.status = "error";
                }
              }
            } else if (obj.type === "tool/result" && needFull) {
              const callId = String(obj.data?.message?.toolCallId || obj.data?.message?.source?.callId || "");
              const target = callId ? toolMap.get(callId) : null;
              if (target) {
                const outTxt = extractContentText(obj.data?.message?.content);
                enrichToolStepWithOutput(target, outTxt, {
                  isError: Boolean(obj.data?.message?.isError),
                  sanitize: sanitizeSensitiveText,
                });
              }
            }
          } catch {}
        });
      } catch {}
    }

    const ageMs = Date.now() - candidate.mtimeMs;
    const dshTerminalDone = !openTurn && !waitingApproval && Boolean(preview || sawAssistantMessage);
    const status =
      waitingApproval && ageMs < DAY_MS
        ? "waiting"
        : openTurn && ageMs < ACTIVE_MTIME_WINDOW_MS
        ? "running"
        : "ready";
    if (!title) {
      const shortId = (candidate.sessionId.startsWith("session-") ? candidate.sessionId.slice("session-".length) : candidate.sessionId).slice(0, 8);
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
      sessionId: candidate.sessionId,
      engine: "dsh",
      title,
      cwd,
      ...(cwd ? { projectName: path.basename(cwd) } : {}),
      status,
      ...(dshTerminalDone ? { _logTerminalDone: true } : {}),
      updatedAt: new Date(candidate.mtimeMs).toISOString(),
      mtimeMs: candidate.mtimeMs,
      sourcePath: candidate.zstdFile,
      sourceMtimeMs: candidate.mtimeMs,
      sourceSize: candidate.size || 0,
      preview,
      ...(usage ? { usage } : {}),
      canReply: false,
      canStop: false,
      timeline: needFull
        ? foldTimelineItems(rawItems, { maxItems: 0, sessionStatus: status, cwd, collabCtx, currentSessionId: fullId })
        : undefined,
    };
  });
}

function loadDshSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  let zstdFile = existingMeta?._dshMeta?.zstdFile || existingMeta?.sourcePath || "";
  let size = existingMeta?._dshMeta?.size || existingMeta?.sourceSize || 0;
  let mtimeMs = existingMeta?.mtimeMs || 0;
  if (!zstdFile || !existsSync(zstdFile)) {
    const found = buildFastDshIndexEntries(homeDir, { limit: MAX_SESSIONS_PER_ENGINE }).find((x) => x.sessionId === sessionId);
    if (!found?._dshMeta?.zstdFile) return existingMeta || null;
    zstdFile = found._dshMeta.zstdFile;
    size = found._dshMeta.size;
    mtimeMs = found.mtimeMs;
  } else {
    try {
      const st = statSync(zstdFile);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {}
  }
  return parseSingleDshZstd(homeDir, { sessionId, dirName: sessionId, zstdFile, size, mtimeMs }, { needFull: true, collabCtx });
}

export function scanDshSessions(homeDir, detailTargetId = "") {
  const entries = buildFastDshIndexEntries(homeDir, { limit: MAX_SESSIONS_PER_ENGINE });
  if (!entries.length) return [];

  return entries.map((entry, idx) => {
    const needFull = detailTargetId === entry.id;
    const missingCache = !entry._dshMeta?.hasCache;
    if (needFull || (missingCache && idx < 16)) {
      const parsed = parseSingleDshZstd(
        homeDir,
        {
          sessionId: entry.sessionId,
          dirName: entry._dshMeta?.dirName || entry.sessionId,
          zstdFile: entry._dshMeta.zstdFile,
          size: entry._dshMeta.size,
          mtimeMs: entry.mtimeMs,
        },
        { needFull }
      );
      if (parsed) return { ...parsed, _dshMeta: entry._dshMeta };
    }
    return entry;
  });
}

// 5. OpenCode scanner & direct loader
function loadOpenCodeSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
  const storageRoot = path.join(homeDir, ".local", "share", "opencode", "storage");
  const msgDir = path.join(storageRoot, "message", sessionId);
  let cwd = existingMeta?.cwd || "";
  let title = existingMeta?.title || `OpenCode ${sessionId.slice(0, 8)}`;
  let mtimeMs = existingMeta?.mtimeMs || 0;
  let preview = "";
  let model = "";
  let contextTokens = 0;
  const rawItems = [];

  if (existsSync(msgDir)) {
    try {
      const msgFiles = readdirSync(msgDir)
        .filter((x) => x.endsWith(".json"))
        .map((x) => JSON.parse(readFileSync(path.join(msgDir, x), "utf8")))
        .sort((a, b) => (Number(a.time?.created) || 0) - (Number(b.time?.created) || 0));
      for (const msg of msgFiles) {
        if (msg.modelID || msg.model?.modelID) model = String(msg.modelID || msg.model?.modelID);
        const tokIn = Number(msg.tokens?.input || 0) + Number(msg.tokens?.cache?.read || 0);
        if (tokIn > 0) contextTokens = tokIn;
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
                cwd
              ),
            });
          }
        }
      }
    } catch {}
  }

  const usage =
    model || contextTokens > 0
      ? { ...(model ? { model } : {}), ...(contextTokens > 0 ? { contextTokens } : {}) }
      : existingMeta?.usage;
  return {
    ...(existingMeta || {}),
    id: `opencode:${sessionId}`,
    sessionId,
    engine: "opencode",
    title,
    cwd,
    ...(cwd ? { projectName: path.basename(cwd) } : {}),
    status: existingMeta?.status || "ready",
    updatedAt: mtimeMs ? new Date(mtimeMs).toISOString() : new Date().toISOString(),
    mtimeMs,
    sourcePath: msgDir,
    sourceMtimeMs: mtimeMs,
    preview: preview || existingMeta?.preview || "",
    ...(usage ? { usage } : {}),
    canReply: false,
    canStop: false,
    timeline: foldTimelineItems(rawItems, {
      maxItems: 0,
      sessionStatus: "ready",
      cwd,
      collabCtx,
      currentSessionId: `opencode:${sessionId}`,
    }),
  };
}

export function scanOpenCodeSessions(homeDir, detailTargetId = "", { collabCtx = null } = {}) {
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
            full,
            size: fst.size,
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
      const base = {
        id: fullId,
        sessionId: item.sid,
        engine: "opencode",
        title: item.title,
        cwd: item.cwd,
        ...(item.cwd ? { projectName: path.basename(item.cwd) } : {}),
        status: "ready",
        updatedAt: new Date(item.mtimeMs).toISOString(),
        mtimeMs: item.mtimeMs,
        sourcePath: item.full,
        sourceMtimeMs: item.mtimeMs,
        sourceSize: item.size,
        preview: "",
        canReply: false,
        canStop: false,
      };
      if (detailTargetId === fullId) {
        return loadOpenCodeSessionDetail(homeDir, item.sid, base, { collabCtx });
      }
      return base;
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
    const now = Date.now();
    return rows.map((row) => {
      const sid = String(row.id || "").trim();
      const cwd = String(row.cwd || "").trim();
      const updatedMs = Number(row.updated_at) || Number(row.created_at) || now;
      const isWorkingFlag = /running|working|pending/i.test(String(row.status || ""));
      const ageMs = now - updatedMs;
      const wbStatus = isWorkingFlag && ageMs < 15 * 60_000 ? "running" : "ready";
      return {
        id: `workbuddy:${sid}`,
        sessionId: sid,
        engine: "workbuddy",
        title: summarizeTitle(row.custom_title || row.title || "", cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `WorkBuddy ${sid.slice(0, 8)}`),
        cwd,
        ...(cwd ? { projectName: path.basename(cwd) } : {}),
        status: wbStatus,
        ...(!isWorkingFlag ? { _logTerminalDone: true } : {}),
        updatedAt: new Date(updatedMs).toISOString(),
        mtimeMs: updatedMs,
        sourceMtimeMs: updatedMs,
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

// 5c. Gemini CLI scanner & detail loader
function parseGeminiChatFile(fp, rootCwd = "", needFull = false) {
  const st = statSync(fp);
  const data = JSON.parse(readFileSync(fp, "utf8"));
  const sid = String(data.sessionId || path.basename(fp).replace(/\.json$/i, ""));
  const cwd = String(data.cwd || rootCwd || "");
  const msgs = Array.isArray(data.messages) ? data.messages : [];
  const firstUser = msgs.find((m) => m?.role === "user" || m?.type === "user");
  const firstTxt = extractContentText(firstUser?.parts || firstUser?.content || "");
  let model = "";
  let contextTokens = 0;
  const rawItems = [];

  for (const m of msgs) {
    if (!m) continue;
    if (m.model) model = String(m.model);
    if (m.usageMetadata?.promptTokenCount) contextTokens = Number(m.usageMetadata.promptTokenCount);
    if (!needFull) continue;
    const time = m.timestamp || "";
    const role = m.role === "user" || m.type === "user" ? "user" : "assistant";
    const text = stripInjectedXml(extractContentText(m.parts || m.content || ""));
    if (text) rawItems.push({ kind: role, text, time });
  }

  const usage =
    model || contextTokens > 0
      ? { ...(model ? { model } : {}), ...(contextTokens > 0 ? { contextTokens } : {}) }
      : undefined;

  return {
    id: `gemini:${sid}`,
    sessionId: sid,
    engine: "gemini",
    title: summarizeTitle(firstTxt, cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `Gemini ${sid.slice(0, 8)}`),
    cwd,
    ...(cwd ? { projectName: path.basename(cwd) } : {}),
    status: "ready",
    updatedAt: new Date(st.mtimeMs).toISOString(),
    mtimeMs: st.mtimeMs,
    sourcePath: fp,
    sourceMtimeMs: st.mtimeMs,
    sourceSize: st.size,
    preview: summarizeTitle(firstTxt, ""),
    ...(usage ? { usage } : {}),
    canReply: true,
    canStop: false,
    ...(needFull ? { timeline: foldTimelineItems(rawItems, { maxItems: 0, sessionStatus: "ready", cwd }) } : {}),
  };
}

function loadGeminiSessionDetail(homeDir, sessionId, existingMeta = null) {
  if (existingMeta?.sourcePath && existsSync(existingMeta.sourcePath)) {
    try {
      return parseGeminiChatFile(existingMeta.sourcePath, existingMeta.cwd || "", true);
    } catch {}
  }
  const tmpRoot = path.join(homeDir, ".gemini", "tmp");
  if (!existsSync(tmpRoot)) return existingMeta || null;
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
          const data = JSON.parse(readFileSync(fp, "utf8"));
          const sid = String(data.sessionId || f.replace(/\.json$/i, ""));
          if (sid === sessionId) {
            return parseGeminiChatFile(fp, rootCwd, true);
          }
        } catch {}
      }
    }
  } catch {}
  return existingMeta || null;
}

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
          results.push(parseGeminiChatFile(fp, rootCwd, false));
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
export function scanZCodeSessions(homeDir, detailTargetId = "", { inboxRoot, collabCtx = null } = {}) {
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
    return rows.map((row, idx) => {
      const sid = String(row.id || "").trim();
      const fullId = `zcode:${sid}`;
      const idxMeta = zcodeIdx.get(sid);
      const rawDir = String(row.directory || "").trim();
      const cwd = rawDir && !/[\\/]draft-[a-f0-9-]+$/i.test(rawDir) ? rawDir : idxMeta?.cwd || rawDir;
      const updatedMs = Number(row.time_updated) || Number(row.time_created) || now;
      const needFull = detailTargetId === fullId;

      const base = withSummaryCache(`zcode:${dbPath}:${sid}`, updatedMs, needFull, () => {
        const ageMs = now - updatedMs;
        const zcodeTerminalDone = row.last_outcome != null;
        const status = !zcodeTerminalDone && ageMs < ACTIVE_MTIME_WINDOW_MS ? "running" : "ready";
        let title = summarizeTitle(row.title || "");
        let preview = "";

        if (needFull || idx < 24) {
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
        }

        let timeline;
        let model = "";
        let contextTokens = 0;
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
            if (mObj.modelID || mObj.model?.modelID) model = String(mObj.modelID || mObj.model?.modelID);
            const tIn = Number(mObj.tokens?.input || 0) + Number(mObj.tokens?.cache?.read || 0);
            if (tIn > 0) contextTokens = tIn;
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
                      output: typeof state.output === "string" ? state.output : "",
                      isError: state.status === "error",
                      time: mTime,
                    },
                    cwd
                  );
                  rawItems.push({ kind: "tool", ...step });
                }
              }
            }
          }
          timeline = foldTimelineItems(rawItems, {
            maxItems: 0,
            sessionStatus: status,
            cwd,
            collabCtx,
            currentSessionId: fullId,
          });
        }

        if (!title) {
          title = cwd ? `${path.basename(cwd)} · ${sid.slice(0, 12)}` : `ZCode ${sid.slice(0, 12)}`;
        }

        const usage =
          model || contextTokens > 0
            ? { ...(model ? { model } : {}), ...(contextTokens > 0 ? { contextTokens } : {}) }
            : undefined;

        return {
          id: fullId,
          sessionId: sid,
          engine: "zcode",
          title,
          cwd,
          ...(cwd ? { projectName: path.basename(cwd) } : {}),
          status,
          ...(zcodeTerminalDone ? { _logTerminalDone: true } : {}),
          updatedAt: new Date(updatedMs).toISOString(),
          mtimeMs: updatedMs,
          sourcePath: dbPath,
          sourceMtimeMs: updatedMs,
          preview,
          ...(usage ? { usage } : {}),
          canReply: false,
          canStop: false,
          timeline,
        };
      });

      const armed = effectiveInboxRoot ? readArmedZCodeSession(sid, { inboxRoot: effectiveInboxRoot }) : null;
      return {
        ...base,
        inboxArmed: Boolean(armed),
        ...(armed ? { watcherPid: armed.pid } : {}),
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

function loadZCodeSessionDetail(homeDir, sessionId, existingMeta = null, { inboxRoot, collabCtx = null } = {}) {
  const found = scanZCodeSessions(homeDir, `zcode:${sessionId}`, { inboxRoot, collabCtx }).find((s) => s.sessionId === sessionId);
  return found || existingMeta || null;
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
function sliceTurnsPageInMemory(allTurns, { before = 0, limit = 30 } = {}) {
  const list = Array.isArray(allTurns) ? allTurns : [];
  const indexed = list.map((t, idx) => ({ ...t, seq: Number(t.seq) || idx + 1 }));
  const totalTurns = indexed.length;
  const pageLimit = Math.max(1, Math.min(200, Number(limit) || 30));
  const cursorBefore = Number(before) || 0;
  const filtered = cursorBefore > 0 ? indexed.filter((t) => t.seq < cursorBefore) : indexed;
  const timeline = filtered.slice(-pageLimit);
  const oldestSeq = timeline.length > 0 ? timeline[0].seq : 0;
  const newestSeq = timeline.length > 0 ? timeline[timeline.length - 1].seq : 0;
  const olderCount = oldestSeq > 1 ? indexed.filter((t) => t.seq < oldestSeq).length : 0;
  return {
    timeline,
    totalTurns,
    oldestSeq,
    newestSeq,
    hasOlder: olderCount > 0,
    olderCount,
  };
}

function readLatestCodexRateLimits(homeDir, maxFiles = 8) {
  const codexRoot = path.join(homeDir, ".codex", "sessions");
  const files = listAllCodexRolloutFiles(codexRoot).slice(0, maxFiles);
  for (const f of files) {
    const slice = readByteSlice(f.full, -131072, 131072);
    const lines = slice.text.split(/\r?\n/);
    if (slice.truncatedHead) lines.shift();
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i];
      if (!line || !line.includes("rate_limits")) continue;
      try {
        const obj = JSON.parse(line);
        if (obj.type === "event_msg" && obj.payload?.type === "token_count" && obj.payload.rate_limits) {
          const parsed = parseCodexRateLimits(obj.payload.rate_limits);
          if (parsed) {
            return {
              ...parsed,
              sessionId: extractCodexHeadMeta(f.full, f.name).sessionId,
              updatedAt: new Date(f.mtimeMs).toISOString(),
            };
          }
        }
      } catch {}
    }
  }
  return null;
}

export function createSessionController({ config, agentHub, homeDir = os.homedir(), dbPath, env = process.env, fetchFn } = {}) {
  const events = new EventEmitter();
  events.setMaxListeners(50);

  const resolvedDbPath =
    dbPath !== undefined
      ? dbPath
      : process.env.LOCALMCP_UI_DB_PATH !== undefined
      ? process.env.LOCALMCP_UI_DB_PATH
      : path.join(homeDir, ".local-mcp", "ui-cache.sqlite");
  const uiDb = resolvedDbPath ? openUiDb(resolvedDbPath) : null;
  const stepDetailStore = createStepDetailStore({ dbPath: resolvedDbPath });

  // Map<sessionFullId, Array<{ id, prompt, model, effort, mode, createdAt }>>
  const followUpQueues = new Map();
  const discoveredCollabHints = new Map();
  let draining = false;
  let snapshotCache = null;
  let projectsCache = null;
  let bgSyncTimer = null;
  let bgSyncRunning = false;
  let quotaCache = null;
  let quotaInflight = null;
  let closed = false;
  const taskReconcileCooldown = new Map();
  const taskReconcileInflight = new Set();

  function scheduleTaskInspectReconcile(task, { reason = "", markDone = false, markCancelled = false, markFailed = false, summary = "" } = {}) {
    if (closed || !task?.taskId) return;
    if (markDone || markCancelled || markFailed) {
      const patch = markDone
        ? {
            status: "completed",
            pid: null,
            statusMessage: reason || "Completed from session log",
            result: { summary: summary || "Completed", sessionId: task.sessionId || "" },
          }
        : markFailed
        ? {
            status: "failed",
            pid: null,
            statusMessage: reason || "Background process exited",
            error: { code: -32000, message: reason || "Background process exited." },
          }
        : {
            status: "cancelled",
            pid: null,
            statusMessage: reason || "Superseded by newer session task",
          };
      try {
        agentHub.store.updateTask(task.taskId, patch);
      } catch {}
      return;
    }

    if (typeof agentHub._refreshTask !== "function") return;
    const now = Date.now();
    const lastAt = taskReconcileCooldown.get(task.taskId) || 0;
    if (taskReconcileInflight.has(task.taskId) || now - lastAt < 12_000 || taskReconcileInflight.size >= 3) {
      return;
    }
    taskReconcileCooldown.set(task.taskId, now);
    taskReconcileInflight.add(task.taskId);
    const tmr = setTimeout(() => {
      if (closed) {
        taskReconcileInflight.delete(task.taskId);
        return;
      }
      void Promise.resolve(agentHub._refreshTask(task.taskId))
        .catch(() => {})
        .finally(() => {
          taskReconcileInflight.delete(task.taskId);
        });
    }, 0);
    tmr.unref?.();
  }

  const invalidateSnapshot = ({ includeProjects = false } = {}) => {
    snapshotCache = null;
    if (includeProjects) projectsCache = null;
  };

  const emitChange = (payload = { type: "sessions_updated" }) => {
    invalidateSnapshot({
      includeProjects: payload?.type === "projects_updated" || payload?.type === "session_created",
    });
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

  function formatEngineViews(probes) {
    return probes.map((p) => ({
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
    }));
  }

  function buildAcpRawItems(acpEvents, taskCwd) {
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
  }

  function attachReplyCapabilities(items, probeMap, registered) {
    for (const item of items) {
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
  }

  function stripInternalSession(s) {
    if (!s) return s;
    const { mtimeMs, _dshMeta, _logTerminalDone, rolloutPath, source, sourcePath, sourceMtimeMs, sourceSize, ...rest } = s;
    return rest;
  }

  function mergeCollabSummaries(hubSum, hintSum) {
    if (!hubSum && !hintSum) return undefined;
    if (!hubSum) return hintSum;
    if (!hintSum) return hubSum;
    const peers = [];
    const seen = new Set();
    for (const p of [...(hubSum.peers || []), ...(hintSum.peers || [])]) {
      const k = p?.id || `${p?.engine || ""}:${p?.title || ""}`;
      if (!k || seen.has(k)) continue;
      seen.add(k);
      peers.push(p);
      if (peers.length >= 4) break;
    }
    return {
      dispatchedCount: Math.max(Number(hubSum.dispatchedCount || 0), Number(hintSum.dispatchedCount || 0)),
      runningCount: Math.max(Number(hubSum.runningCount || 0), Number(hintSum.runningCount || 0)),
      receivedCount: Math.max(Number(hubSum.receivedCount || 0), Number(hintSum.receivedCount || 0)),
      peers,
    };
  }

  function extractCollabSummaryFromTimeline(timeline) {
    let dispatchedCount = 0;
    let runningCount = 0;
    let receivedCount = 0;
    const peers = [];
    const seen = new Set();
    for (const item of Array.isArray(timeline) ? timeline : []) {
      if (item?.kind === "user" && item.inboundCollab) {
        receivedCount += 1;
        const ic = item.inboundCollab;
        const k = ic.fromId || ic.fromRef || ic.fromTitle;
        if (k && !seen.has(k) && peers.length < 4) {
          seen.add(k);
          peers.push({
            id: ic.fromId || "",
            title: ic.fromTitle || ic.fromRef || "Agent",
            engine: ic.fromEngine || "",
            direction: "inbound",
            status: "ok",
          });
        }
      } else if (item?.kind === "process_group" && Array.isArray(item.steps)) {
        for (const st of item.steps) {
          if (st?.stepKind === "collab" && st.collab) {
            const c = st.collab;
            if (c.direction === "inbound") receivedCount += 1;
            else dispatchedCount += 1;
            if (c.status === "running" || c.status === "waiting") runningCount += 1;
            const k = c.peerId || c.peerTitle || c.peerAgentLabel;
            if (k && !seen.has(k) && peers.length < 4) {
              seen.add(k);
              peers.push({
                id: c.peerId || "",
                title: c.peerTitle || c.peerAgentLabel || "Agent",
                engine: c.peerEngine || "",
                direction: c.direction || "outbound",
                status: c.status || "ok",
              });
            }
          }
        }
      }
    }
    if (dispatchedCount === 0 && receivedCount === 0) return null;
    return { dispatchedCount, runningCount, receivedCount, peers };
  }

  function getCachedProjects(sessionsList, { force = false } = {}) {
    const roots = Array.isArray(config.state.allowedRoots) ? config.state.allowedRoots : [];
    const rootsSig = roots.join("|");
    const now = Date.now();
    if (!force && projectsCache && projectsCache.rootsSig === rootsSig && now - projectsCache.at < 15_000) {
      return projectsCache.projects;
    }
    const projects = discoverAgentProjects({
      homeDir,
      allowedRoots: roots,
      sessions: sessionsList,
      registryDir: agentHub.store?.baseDir || "",
    });
    projectsCache = { at: now, rootsSig, projects };
    return projects;
  }

  function getTasksGroupedBySession() {
    const tasks = agentHub.store.listTasks({ limit: 200 });
    tasks.sort((a, b) => {
      const tb = Date.parse(b.lastUpdatedAt || b.createdAt || "") || 0;
      const ta = Date.parse(a.lastUpdatedAt || a.createdAt || "") || 0;
      return tb - ta;
    });
    const grouped = new Map();
    for (const t of tasks) {
      if (!t?.taskId) continue;
      const sid = t.sessionId || "";
      const key = sid ? `${t.engine}:${sid}` : `task:${t.taskId}`;
      let list = grouped.get(key);
      if (!list) {
        list = [];
        grouped.set(key, list);
      }
      list.push(t);
    }
    return grouped;
  }

  function resolveSessionTaskCalibration(tasksForKey, probe, existing, nowMs = Date.now()) {
    if (!Array.isArray(tasksForKey) || tasksForKey.length === 0) return null;

    // Pick newest genuinely alive task if one exists, otherwise strictly the latest task (never resurrect older poisoned tasks)
    const authTask =
      tasksForKey.find(
        (t) =>
          (t.status === "working" || t.status === "input_required") &&
          ((t.pid && isPidAlive(t.pid)) || agentHub.acpManager?.hasTask?.(t.taskId))
      ) || tasksForKey[0];

    for (const older of tasksForKey) {
      if (older === authTask) continue;
      if (older.status !== "working" && older.status !== "input_required") continue;
      const olderAlive = Boolean((older.pid && isPidAlive(older.pid)) || agentHub.acpManager?.hasTask?.(older.taskId));
      if (!olderAlive) {
        const newerDone = authTask.status === "completed";
        scheduleTaskInspectReconcile(older, {
          markDone: newerDone,
          markCancelled: !newerDone,
          reason: newerDone ? "Completed by newer session task" : "Superseded by newer session task",
          summary: authTask.result?.summary || "",
        });
      }
    }

    const hasAlivePid = Boolean(authTask.pid && isPidAlive(authTask.pid));
    const hasDeadPid = Boolean(authTask.pid && !isPidAlive(authTask.pid));
    const isLiveAcp = Boolean(agentHub.acpManager?.hasTask?.(authTask.taskId));
    const isOrphanAcp = Boolean(authTask.transport === "acp" && agentHub.acpManager && !isLiveAcp);
    const taskCreatedMs = Date.parse(authTask.createdAt || authTask.lastUpdatedAt || "") || 0;
    const taskUpdatedMs = Date.parse(authTask.lastUpdatedAt || authTask.createdAt || "") || taskCreatedMs;
    const diskMtimeMs = Number(existing?.sourceMtimeMs || existing?.mtimeMs || 0);
    const rawUiStatus = mapTaskStatusToUi(authTask);

    let effStatus = existing?.status || "ready";
    let showPendingPermission = false;

    if (hasDeadPid) {
      const doneAfterTask = Boolean(existing?._logTerminalDone && diskMtimeMs >= taskCreatedMs - 1000);
      effStatus = doneAfterTask ? "ready" : "error";
      scheduleTaskInspectReconcile(authTask, {
        markDone: doneAfterTask,
        markFailed: !doneAfterTask,
        reason: doneAfterTask ? "Verified completed from session log" : "Background CLI process exited",
        summary: existing?.preview || "",
      });
    } else if (isOrphanAcp) {
      effStatus = existing ? existing.status || "ready" : "error";
      scheduleTaskInspectReconcile(authTask, {
        markFailed: true,
        reason: "ACP session no longer active",
      });
    } else if (rawUiStatus === "running" || rawUiStatus === "waiting") {
      if (hasAlivePid || isLiveAcp) {
        effStatus = rawUiStatus;
        showPendingPermission = authTask.status === "input_required";
      } else {
        const baselineMtime = Number(authTask.baseline?.mtimeMs || 0);
        const updatedAfterBaseline =
          baselineMtime > 0 ? diskMtimeMs > baselineMtime : diskMtimeMs >= taskCreatedMs - 2000;
        const completedOnDisk = Boolean(
          existing && existing._logTerminalDone && existing.status === "ready" && updatedAfterBaseline
        );
        const logStagnantPastTask = Boolean(
          existing &&
            existing.status === "ready" &&
            diskMtimeMs > 0 &&
            diskMtimeMs <= taskCreatedMs + 1000 &&
            nowMs - taskUpdatedMs > 180_000
        );
        const quietSinceMs = nowMs - Math.max(taskUpdatedMs, diskMtimeMs);
        const staleTimeout =
          (nowMs - taskUpdatedMs > 10 * 60_000 && !probe?.desktopRunning && Boolean(existing)) ||
          (Boolean(existing) && quietSinceMs > 30 * 60_000);

        if (completedOnDisk) {
          effStatus = "ready";
          scheduleTaskInspectReconcile(authTask, {
            markDone: true,
            reason: "Verified completed from session DONE log",
            summary: existing.preview || "",
          });
        } else if (logStagnantPastTask || staleTimeout) {
          effStatus = existing?.status || "ready";
          scheduleTaskInspectReconcile(authTask);
        } else {
          effStatus = rawUiStatus;
          showPendingPermission = authTask.status === "input_required";
          if (authTask.engine === "antigravity" || authTask.transport === "dsh_http") {
            scheduleTaskInspectReconcile(authTask);
          }
        }
      }
    } else if (rawUiStatus === "error") {
      effStatus = nowMs - taskUpdatedMs < 300_000 ? "error" : existing?.status || "ready";
    } else {
      // Latest authoritative task reached terminal completed/cancelled state
      effStatus = existing?.status === "waiting" ? "waiting" : "ready";
    }

    const acpTimeline = authTask.transport === "acp" ? agentHub.acpManager?.readTaskTimeline?.(authTask.taskId) : null;
    const pendingPermission = showPendingPermission
      ? authTask.inputRequests?.acp_permission || acpTimeline?.pendingPermission || null
      : null;

    return {
      authTask,
      effStatus,
      hasAlivePid,
      isLiveAcp,
      pendingPermission,
      canStop: Boolean(effStatus === "running" && (hasAlivePid || isLiveAcp || authTask.remoteStopSupported)),
      taskUpdatedMs,
    };
  }

  function applyTasksOverlay(byKey, probeMap) {
    const grouped = getTasksGroupedBySession();
    const touched = [];
    const nowMs = Date.now();

    for (const [key, tasksForKey] of grouped.entries()) {
      const existing = byKey.get(key);
      const auth = resolveSessionTaskCalibration(
        tasksForKey,
        probeMap.get(tasksForKey[0]?.engine),
        existing,
        nowMs
      );
      if (!auth) continue;
      const { authTask, effStatus, canStop, pendingPermission, taskUpdatedMs } = auth;

      if (existing) {
        existing.activeTaskId = authTask.taskId;
        if (authTask.transport) existing.transport = authTask.transport;
        existing.status = effStatus;
        existing.pendingPermission = pendingPermission;
        existing.canStop = canStop;
        if (
          (effStatus === "running" || effStatus === "waiting" || (authTask.status === "completed" && taskUpdatedMs > (existing.mtimeMs || 0))) &&
          taskUpdatedMs > (existing.mtimeMs || 0)
        ) {
          existing.mtimeMs = taskUpdatedMs;
          existing.updatedAt = new Date(taskUpdatedMs).toISOString();
        }
        if (!existing.cwd && authTask.cwd) existing.cwd = authTask.cwd;
        touched.push(existing);
      } else {
        const ts = taskUpdatedMs || Date.now();
        const outPreview = sanitizeSensitiveText(authTask.result?.summary || authTask.statusMessage || "").slice(0, 140);
        const probeForEngine = probeMap.get(authTask.engine);
        const sid = authTask.sessionId || "";
        const item = {
          id: key,
          sessionId: sid || authTask.taskId,
          activeTaskId: authTask.taskId,
          engine: authTask.engine || "custom",
          title: summarizeTitle(
            authTask.title && !authTask.title.startsWith("Task ") ? authTask.title : authTask.prompt,
            `任务 ${authTask.taskId.slice(0, 8)}`
          ),
          cwd: authTask.cwd || "",
          status: effStatus,
          transport: authTask.transport || probeForEngine?.transport || "",
          acpSupported: Boolean(probeForEngine?.acpSupported || authTask.transport === "acp"),
          updatedAt: new Date(ts).toISOString(),
          mtimeMs: ts,
          preview: outPreview,
          pendingPermission,
          canReply: Boolean(
            sid &&
              (probeForEngine?.available || probeForEngine?.acpSupported || authTask.transport === "acp")
          ),
          canStop,
        };
        byKey.set(key, item);
        touched.push(item);
      }
    }

    for (const [id, session] of byKey.entries()) {
      session.queuedCount = (followUpQueues.get(id) || []).length;
      if (!grouped.has(id) && (session.status === "running" || session.status === "waiting")) {
        const ageMs = nowMs - (Number(session.sourceMtimeMs || session.mtimeMs || 0) || 0);
        const maxWin = session.engine === "workbuddy" ? 15 * 60_000 : session.status === "waiting" ? DAY_MS : ACTIVE_MTIME_WINDOW_MS;
        if (ageMs >= maxWin || session._logTerminalDone) {
          session.status = "ready";
          session.canStop = false;
          session.pendingPermission = null;
          touched.push(session);
        }
      }
    }
    return touched;
  }

  function scanDiskSessionsSnapshot({ forceProjects = false } = {}) {
    const disabledList = (Array.isArray(config.state.disabledSessionEngines) ? config.state.disabledSessionEngines : [])
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(Boolean)
      .sort();
    const disabledSig = disabledList.join(",");
    const disabledSet = new Set(disabledList);
    const now = Date.now();
    const probes = agentHub.probeEngines().filter((p) => !disabledSet.has(String(p.engine || "").toLowerCase()));
    const probeMap = new Map(probes.map((p) => [p.engine, p]));
    const registered = agentHub.store.listRegistered({});

    const rawList = [
      ...(disabledSet.has("antigravity") ? [] : scanAntigravitySessions(homeDir, "")),
      ...(disabledSet.has("codex") ? [] : scanCodexSessions(homeDir, "")),
      ...(disabledSet.has("claude") ? [] : scanClaudeSessions(homeDir, "")),
      ...(disabledSet.has("dsh") ? [] : scanDshSessions(homeDir, "")),
      ...(disabledSet.has("opencode") ? [] : scanOpenCodeSessions(homeDir, "")),
      ...(disabledSet.has("zcode") ? [] : scanZCodeSessions(homeDir, "")),
      ...(disabledSet.has("workbuddy") ? [] : scanWorkBuddySessions(homeDir)),
      ...(disabledSet.has("gemini") ? [] : scanGeminiSessions(homeDir)),
      ...(agentHub.acpManager?.listKnownSessions?.() || []).filter(
        (s) => !disabledSet.has(String(s.engine || "").toLowerCase())
      ),
    ];

    attachReplyCapabilities(rawList, probeMap, registered);

    const byKey = new Map();
    for (const s of rawList) {
      if (s?.id && !byKey.has(s.id)) byKey.set(s.id, s);
    }

    applyTasksOverlay(byKey, probeMap);

    const sortedList = Array.from(byKey.values())
      .filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()))
      .sort((a, b) => {
        if (a.status === "running" && b.status !== "running") return -1;
        if (b.status === "running" && a.status !== "running") return 1;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      });

    const collabCtx = applyCollabSummariesToList(sortedList, registered);
    const projectsRaw = getCachedProjects(sortedList, { force: forceProjects });
    if (uiDb) {
      const annotated = annotateSessionsWithProjects(sortedList, projectsRaw);
      const prevFingerprints = uiDb.getSourceFingerprints();
      let changed = prevFingerprints.size !== annotated.length;
      if (!changed) {
        for (const s of annotated) {
          const prev = prevFingerprints.get(s.id);
          if (
            !prev ||
            Math.abs((Number(s.sourceMtimeMs ?? s.mtimeMs) || 0) - prev.sourceMtimeMs) > 0.5 ||
            (Number(s.sourceSize ?? s._dshMeta?.size) || 0) !== prev.sourceSize ||
            Math.abs((Number(s.mtimeMs) || 0) - prev.mtimeMs) > 0.5
          ) {
            changed = true;
            break;
          }
        }
      }
      uiDb.upsertSessions(annotated, { pruneIds: true });
      for (let i = 0; i < sortedList.length; i += 1) {
        if (annotated[i]) {
          sortedList[i].projectKey = annotated[i].projectKey;
          sortedList[i].projectPath = annotated[i].projectPath;
          if (annotated[i].projectName) sortedList[i].projectName = annotated[i].projectName;
          if (annotated[i].isWorktree) sortedList[i].isWorktree = true;
          if (annotated[i].worktreeName) sortedList[i].worktreeName = annotated[i].worktreeName;
        }
      }
      snapshotCache = {
        at: now,
        disabledSig,
        disabledSet,
        probes,
        probeMap,
        registered,
        byKey,
        sortedList,
        collabCtx,
        changedDuringSync: changed,
      };
      return snapshotCache;
    }

    snapshotCache = {
      at: now,
      disabledSig,
      disabledSet,
      probes,
      probeMap,
      registered,
      byKey,
      sortedList,
      collabCtx,
      changedDuringSync: true,
    };
    return snapshotCache;
  }

  function applyCollabSummariesToList(sortedList, registered) {
    const tasks = agentHub.store.listTasks({ limit: 120 }).reverse();
    const collabCtx = buildSessionCollaborationContext({
      sessions: sortedList,
      tasks,
      registered,
    });
    for (const s of sortedList) {
      const hubCollab = collabCtx.collabSummaryBySession.get(s.id) || null;
      const hintCollab = discoveredCollabHints.get(s.id) || null;
      const mergedCollab = mergeCollabSummaries(hubCollab, hintCollab);
      if (mergedCollab) s.collabSummary = mergedCollab;
    }
    return collabCtx;
  }

  function scheduleBackgroundSync() {
    if (closed || !uiDb || bgSyncRunning || bgSyncTimer) return;
    bgSyncTimer = setTimeout(() => {
      bgSyncTimer = null;
      if (closed || bgSyncRunning) return;
      bgSyncRunning = true;
      try {
        const res = scanDiskSessionsSnapshot({ forceProjects: false });
        if (res?.changedDuringSync) {
          events.emit("change", { type: "sessions_updated", source: "background_sync", time: new Date().toISOString() });
        }
      } catch {
      } finally {
        bgSyncRunning = false;
      }
    }, 15);
    bgSyncTimer.unref?.();
  }

  function getSnapshot({ force = false } = {}) {
    const disabledList = (Array.isArray(config.state.disabledSessionEngines) ? config.state.disabledSessionEngines : [])
      .map((e) => String(e || "").trim().toLowerCase())
      .filter(Boolean)
      .sort();
    const disabledSig = disabledList.join(",");
    const now = Date.now();

    if (!force && snapshotCache && snapshotCache.disabledSig === disabledSig && now - snapshotCache.at < 3000) {
      for (const [id, session] of snapshotCache.byKey.entries()) {
        session.queuedCount = (followUpQueues.get(id) || []).length;
      }
      return snapshotCache;
    }

    // Cold-start instant hit from SQLite WAL index + non-blocking background delta inspection
    if (!force && !snapshotCache && uiDb && uiDb.countSessions() > 0) {
      const disabledSet = new Set(disabledList);
      const probes = agentHub.probeEngines().filter((p) => !disabledSet.has(String(p.engine || "").toLowerCase()));
      const probeMap = new Map(probes.map((p) => [p.engine, p]));
      const registered = agentHub.store.listRegistered({});
      const cachedRows = uiDb.getAllSessions().filter((s) => !disabledSet.has(String(s.engine || "").toLowerCase()));

      attachReplyCapabilities(cachedRows, probeMap, registered);
      const byKey = new Map();
      for (const s of cachedRows) {
        if (s?.id && !byKey.has(s.id)) byKey.set(s.id, s);
      }
      const touchedTasks = applyTasksOverlay(byKey, probeMap);
      const sortedList = Array.from(byKey.values()).sort((a, b) => {
        if (a.status === "running" && b.status !== "running") return -1;
        if (b.status === "running" && a.status !== "running") return 1;
        return (b.mtimeMs || 0) - (a.mtimeMs || 0);
      });
      const collabCtx = applyCollabSummariesToList(sortedList, registered);
      if (touchedTasks.length > 0) {
        const projectsForTouched = getCachedProjects(cachedRows);
        uiDb.upsertSessions(annotateSessionsWithProjects(touchedTasks, projectsForTouched), { pruneIds: false });
      }
      snapshotCache = {
        at: now,
        disabledSig,
        disabledSet,
        probes,
        probeMap,
        registered,
        byKey,
        sortedList,
        collabCtx,
        fromColdCache: true,
      };
      scheduleBackgroundSync();
      return snapshotCache;
    }

    return scanDiskSessionsSnapshot({ forceProjects: force });
  }

  function resolveSourceFingerprint(engine, sid, existing) {
    let sourcePath = String(existing?.sourcePath || existing?.rolloutPath || existing?._dshMeta?.zstdFile || "");
    if (engine === "antigravity" && (!sourcePath || !existsSync(sourcePath))) {
      const full = path.join(homeDir, ".gemini", "antigravity", "brain", sid);
      const c1 = path.join(full, ".system_generated", "logs", "transcript.jsonl");
      const c2 = path.join(full, ".system_generated", "logs", "transcript_full.jsonl");
      sourcePath = existsSync(c1) ? c1 : existsSync(c2) ? c2 : "";
    } else if (engine === "dsh" && (!sourcePath || !existsSync(sourcePath))) {
      const found = buildFastDshIndexEntries(homeDir, { limit: MAX_SESSIONS_PER_ENGINE }).find((x) => x.sessionId === sid);
      if (found?._dshMeta?.zstdFile) sourcePath = found._dshMeta.zstdFile;
    }
    if (sourcePath && existsSync(sourcePath)) {
      try {
        const st = statSync(sourcePath);
        if (engine === "zcode") {
          return {
            sourcePath,
            mtimeMs: Number(existing?.sourceMtimeMs || existing?.mtimeMs || st.mtimeMs) || 0,
            size: Number(st.size) || 0,
          };
        }
        return { sourcePath, mtimeMs: Number(st.mtimeMs) || 0, size: Number(st.size) || 0 };
      } catch {}
    }
    if (engine === "codex") {
      const histDb = path.join(homeDir, ".codex", "thread_history_1.sqlite");
      if (existsSync(histDb)) {
        try {
          const st = statSync(histDb);
          return {
            sourcePath: histDb,
            mtimeMs: Number(existing?.mtimeMs || st.mtimeMs) || 0,
            size: Number(st.size) || 0,
          };
        } catch {}
      }
    }
    return {
      sourcePath,
      mtimeMs: Number(existing?.sourceMtimeMs || existing?.mtimeMs) || 0,
      size: Number(existing?.sourceSize) || 0,
    };
  }

  function buildDetailVersion(merged, totalTurns, sourceMtimeMs = 0, sourceSize = 0) {
    const qLen = Number(merged?.queuedCount || 0);
    const permKey = merged?.pendingPermission?.requestId || "";
    const status = String(merged?.status || "ready");
    const canStopBit = merged?.canStop ? 1 : 0;
    const mt = Math.round(Number(sourceMtimeMs || merged?.sourceMtimeMs || merged?.mtimeMs || 0));
    const sz = Number(sourceSize || merged?.sourceSize || 0);
    return `${mt}:${sz}:${Number(totalTurns || 0)}:${status}:${qLen}:${canStopBit}:${permKey}`;
  }

  function loadFullParsedDetailByEngine(engine, sid, existing, { collabCtx = null } = {}) {
    if (engine === "codex") return loadCodexSessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "dsh") return loadDshSessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "antigravity") return loadAntigravitySessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "claude") return loadClaudeSessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "opencode") return loadOpenCodeSessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "zcode") return loadZCodeSessionDetail(homeDir, sid, existing, { collabCtx });
    if (engine === "gemini") return loadGeminiSessionDetail(homeDir, sid, existing);
    return existing ? { ...existing } : null;
  }

  function loadSingleSessionDetail(
    id,
    snap,
    { before = 0, limit = 30, version = "", includeStepDetails = false, bypassTurnCache = false } = {}
  ) {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { session: null, unchanged: false };
    const existing = snap.byKey.get(cleanId) || uiDb?.getSession(cleanId) || null;
    const colonIdx = cleanId.indexOf(":");
    const engine = existing?.engine || (colonIdx > 0 ? cleanId.slice(0, colonIdx) : "");
    const sid = existing?.sessionId || (colonIdx > 0 ? cleanId.slice(colonIdx + 1) : cleanId);
    const collabCtx = snap.collabCtx || null;

    const q = followUpQueues.get(cleanId) || [];

    // 1. Live active task (ACP or streaming task output), calibrated consistently with list overlay
    if (existing?.activeTaskId) {
      const grouped = getTasksGroupedBySession();
      const tasksForKey = grouped.get(cleanId) || [];
      const cal = tasksForKey.length
        ? resolveSessionTaskCalibration(tasksForKey, snap.probeMap.get(engine), existing)
        : null;
      const task = cal?.authTask || agentHub.store.getTask(existing.activeTaskId);
      if (task) {
        const mergedLive = {
          ...existing,
          ...(cal
            ? {
                status: cal.effStatus,
                activeTaskId: task.taskId,
                canStop: cal.canStop,
                pendingPermission: cal.pendingPermission,
              }
            : {}),
          queuedCount: q.length,
          queuedItems: q,
        };
        attachReplyCapabilities([mergedLive], snap.probeMap, snap.registered);
        let liveTimeline = null;
        const acpTimeline = agentHub.acpManager?.readTaskTimeline?.(task.taskId);
        if (acpTimeline?.items?.length) {
          const acpRaw = buildAcpRawItems(acpTimeline, task.cwd || mergedLive.cwd || "");
          if (acpRaw) {
            liveTimeline = foldTimelineItems(acpRaw, {
              maxItems: 0,
              sessionStatus: mergedLive.status,
              cwd: task.cwd || mergedLive.cwd || "",
              collabCtx,
              currentSessionId: cleanId,
            });
          }
        }
        if (
          (!liveTimeline || liveTimeline.length === 0) &&
          (mergedLive.status === "running" || mergedLive.status === "waiting")
        ) {
          const out = agentHub.store.readTaskOutput(task.taskId, { cursor: 0, maxChars: 8000 });
          const items = [];
          if (task.prompt) items.push({ kind: "user", text: task.prompt, time: task.createdAt });
          const outText = out?.text || out?.chunk || task.result?.summary || "";
          if (outText) items.push({ kind: "assistant", text: outText, time: task.lastUpdatedAt || "" });
          liveTimeline = foldTimelineItems(items, {
            maxItems: 0,
            sessionStatus: mergedLive.status,
            cwd: task.cwd || mergedLive.cwd || "",
            collabCtx,
            currentSessionId: cleanId,
          });
        }
        if (Array.isArray(liveTimeline) && liveTimeline.length > 0) {
          const { timeline: slimLive, detailsByStepId } = stripTimelineStepPayloads(liveTimeline);
          const liveVer = buildDetailVersion(
            mergedLive,
            liveTimeline.length,
            Date.parse(task.lastUpdatedAt || "") || mergedLive.mtimeMs,
            liveTimeline.length
          );
          stepDetailStore.saveSessionSteps(cleanId, liveVer, detailsByStepId);
          if (!includeStepDetails && version && !before && version === liveVer) {
            return { unchanged: true, version: liveVer, id: cleanId, session: null };
          }
          const page = sliceTurnsPageInMemory(includeStepDetails ? liveTimeline : slimLive, { before, limit });
          return {
            unchanged: false,
            session: {
              ...stripInternalSession(mergedLive),
              ...page,
              version: liveVer,
            },
          };
        }
      }
    }

    // 2. Fast SQLite turn cache check by (source_mtime_ms, source_size)
    const fp = resolveSourceFingerprint(engine, sid, existing);
    if (
      !includeStepDetails &&
      !bypassTurnCache &&
      uiDb &&
      existing &&
      uiDb.hasValidTurns(cleanId, fp.mtimeMs, fp.size, TURNS_PARSER_VERSION)
    ) {
      const dbRow = uiDb.getSession(cleanId) || existing;
      const merged = {
        ...existing,
        ...dbRow,
        status: existing.status || dbRow.status,
        activeTaskId: existing.activeTaskId || dbRow.activeTaskId,
        pendingPermission: existing.pendingPermission ?? dbRow.pendingPermission ?? null,
        canStop: Boolean(existing.canStop || dbRow.canStop),
        queuedCount: q.length,
        queuedItems: q,
      };
      attachReplyCapabilities([merged], snap.probeMap, snap.registered);
      const curVer = buildDetailVersion(merged, dbRow.totalTurns, fp.mtimeMs, fp.size);
      if (version && !before && version === curVer) {
        return { unchanged: true, version: curVer, id: cleanId, session: null };
      }
      const page = uiDb.getSessionTurnsPage(cleanId, { before, limit });
      return {
        unchanged: false,
        session: {
          ...stripInternalSession(merged),
          ...page,
          version: curVer,
        },
      };
    }

    // 3. Cache miss or source updated -> full streaming parse & persist slim turns + lazy step details
    const detailed = loadFullParsedDetailByEngine(engine, sid, existing, { collabCtx });
    let merged = detailed && existing
      ? {
          ...existing,
          ...detailed,
          title: detailed.title || existing.title,
          cwd: detailed.cwd || existing.cwd,
          projectName: detailed.projectName || existing.projectName,
          usage: detailed.usage || existing.usage,
          activeTaskId: existing.activeTaskId || detailed.activeTaskId,
          transport: existing.transport || detailed.transport,
          pendingPermission: existing.pendingPermission ?? detailed.pendingPermission ?? null,
          canStop: Boolean(existing.canStop || detailed.canStop),
        }
      : detailed || (existing ? { ...existing } : null);

    if (!merged) return { session: null, unchanged: false };
    const tasksForDetail = getTasksGroupedBySession().get(cleanId);
    if (tasksForDetail?.length) {
      const cal = resolveSessionTaskCalibration(tasksForDetail, snap.probeMap.get(engine), merged);
      if (cal) {
        merged.status = cal.effStatus;
        merged.activeTaskId = cal.authTask.taskId;
        merged.canStop = cal.canStop;
        merged.pendingPermission = cal.pendingPermission;
      }
    }
    attachReplyCapabilities([merged], snap.probeMap, snap.registered);
    merged.queuedCount = q.length;
    merged.queuedItems = q;

    const fullTimeline = Array.isArray(merged.timeline) ? merged.timeline : [];
    const { timeline: slimTimeline, detailsByStepId } = stripTimelineStepPayloads(fullTimeline);
    const effMtime = Number(merged.sourceMtimeMs || fp.mtimeMs || merged.mtimeMs) || 0;
    const effSize = Number(merged.sourceSize ?? fp.size) || 0;
    const curVer = buildDetailVersion(merged, fullTimeline.length, effMtime, effSize);
    stepDetailStore.saveSessionSteps(cleanId, curVer, detailsByStepId);

    const hintCollab = extractCollabSummaryFromTimeline(slimTimeline);
    if (hintCollab) {
      discoveredCollabHints.set(cleanId, hintCollab);
      merged.collabSummary = mergeCollabSummaries(merged.collabSummary, hintCollab);
      if (existing) existing.collabSummary = merged.collabSummary;
    }

    if (uiDb) {
      const projectsRaw = getCachedProjects(snap.sortedList);
      const [annotated] = annotateSessionsWithProjects([merged], projectsRaw);
      uiDb.saveSessionTurns(cleanId, {
        sessionObj: annotated || merged,
        turns: slimTimeline,
        sourceMtimeMs: effMtime,
        sourceSize: effSize,
        parserVer: TURNS_PARSER_VERSION,
        usage: merged.usage,
        title: merged.title,
        preview: merged.preview,
        status: merged.status,
      });
      if (!includeStepDetails && version && !before && version === curVer) {
        return { unchanged: true, version: curVer, id: cleanId, session: null };
      }
      const page = includeStepDetails
        ? sliceTurnsPageInMemory(fullTimeline, { before, limit })
        : uiDb.getSessionTurnsPage(cleanId, { before, limit });
      return {
        unchanged: false,
        session: {
          ...stripInternalSession(merged),
          ...page,
          version: curVer,
        },
      };
    }

    const page = sliceTurnsPageInMemory(includeStepDetails ? fullTimeline : slimTimeline, { before, limit });
    return {
      unchanged: false,
      session: {
        ...stripInternalSession(merged),
        ...page,
        version: curVer,
      },
    };
  }

  function getSessionStepDetail(id, stepId) {
    const cleanId = String(id || "").trim();
    const cleanStepId = String(stepId || "").trim();
    if (!cleanId || !cleanStepId) return null;
    const snap = getSnapshot();
    const existing = snap.byKey.get(cleanId) || uiDb?.getSession(cleanId) || null;
    const colonIdx = cleanId.indexOf(":");
    const engine = existing?.engine || (colonIdx > 0 ? cleanId.slice(0, colonIdx) : "");
    const sid = existing?.sessionId || (colonIdx > 0 ? cleanId.slice(colonIdx + 1) : cleanId);
    const canTrustCached = Boolean(existing && existing.status !== "running" && existing.status !== "waiting");
    if (canTrustCached) {
      const fp = resolveSourceFingerprint(engine, sid, existing);
      const effMtime = Math.round(Number(fp.mtimeMs || existing.sourceMtimeMs || existing.mtimeMs || 0));
      const effSize = Number(fp.size ?? existing.sourceSize ?? 0);
      const expectedPrefix = `${effMtime}:${effSize}:`;
      const cachedVer = stepDetailStore.getSessionVersion(cleanId);
      if (cachedVer && cachedVer.startsWith(expectedPrefix)) {
        const hit = stepDetailStore.getStepDetail(cleanId, cleanStepId, cachedVer);
        if (hit) {
          return { sessionId: cleanId, step: hit };
        }
      }
    }
    const loaded = loadSingleSessionDetail(cleanId, snap, { bypassTurnCache: true });
    const ver = loaded?.session?.version || loaded?.version || "";
    if (!ver) return null;
    const after = stepDetailStore.getStepDetail(cleanId, cleanStepId, ver);
    return after ? { sessionId: cleanId, step: after } : null;
  }

  function collectAll({
    engineFilter = "",
    engineFilters = null,
    runningOnly = false,
    projectFilter = "",
    projectFilters = null,
    q = "",
    view = "legacy",
    offset = 0,
    limit = 0,
    perProject = 5,
    recentDays = 7,
    ungroupedLimit = 20,
    detailId = "",
    force = false,
  } = {}) {
    const snap = getSnapshot({ force });
    const projectsRaw = getCachedProjects(snap.sortedList, { force });

    let paged;
    if (uiDb && uiDb.countSessions() > 0) {
      paged = uiDb.querySessions(projectsRaw, {
        engineFilter,
        engineFilters,
        runningOnly,
        projectFilter,
        projectFilters,
        q,
        view,
        offset,
        limit,
        perProject,
        recentDays,
        ungroupedLimit,
      });
    } else {
      paged = paginateSessionsIndex(snap.sortedList, projectsRaw, {
        engineFilter,
        engineFilters,
        runningOnly,
        projectFilter,
        projectFilters,
        q,
        view,
        offset,
        limit,
        perProject,
        recentDays,
        ungroupedLimit,
      });
    }

    const sessions = paged.sessions.map((s) => {
      const live = snap.byKey.get(s.id);
      const item = live
        ? {
            ...s,
            status: live.status || s.status,
            queuedCount: (followUpQueues.get(s.id) || []).length,
            canReply: live.canReply,
            canStop: live.canStop,
            activeTaskId: live.activeTaskId || s.activeTaskId,
            pendingPermission: live.pendingPermission ?? s.pendingPermission ?? null,
          }
        : {
            ...s,
            queuedCount: (followUpQueues.get(s.id) || []).length,
          };
      if (item.engine === "dsh" && item._dshMeta && !item._dshMeta.hydrated) {
        hydrateDshEntryIfNeeded(item);
      }
      if (detailId && item.id === detailId) {
        const loaded = loadSingleSessionDetail(detailId, snap);
        if (loaded.session) return loaded.session;
      }
      return stripInternalSession(item);
    });

    const groupCountByKey = new Map();
    for (const g of paged.stats?.projectGroups || []) {
      if (g.key && !g.isUngrouped) groupCountByKey.set(g.key, g.totalCount);
    }
    const projects = projectsRaw.map((p) => {
      const k = normalizeProjectPathKey(p.path);
      const exact = groupCountByKey.get(k);
      return exact !== undefined ? { ...p, sessionCount: exact } : p;
    });

    return {
      projects,
      sessions,
      engines: formatEngineViews(snap.probes),
      stats: paged.stats,
      totalMatching: paged.totalMatching,
      offset: paged.offset,
      hasMore: paged.hasMore,
      nextOffset: paged.nextOffset,
    };
  }

  function resolveSessionTarget(id) {
    const cleanId = String(id || "").trim();
    if (!cleanId) return { session: null, engines: [] };
    const snap = getSnapshot();
    let session = snap.byKey.get(cleanId) || uiDb?.getSession(cleanId) || null;
    if (session) {
      session = { ...session };
      attachReplyCapabilities([session], snap.probeMap, snap.registered);
      session = stripInternalSession(session);
    }
    return { session, engines: formatEngineViews(snap.probes) };
  }

  async function dispatchFollowUpNow(session, prompt, { model = "", effort = "", mode = "" } = {}) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入内容");
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }

    const cwd = session.cwd
      ? await config.resolveAllowedPath(session.cwd, { mustExist: true }).catch(() => config.state.allowedRoots[0] || config.state.cwd)
      : config.state.allowedRoots[0] || config.state.cwd;

    const cleanModel = String(model || "").trim();
    const cleanEffort = normalizeEffortToken(effort);
    const cleanMode = String(mode || "").trim();

    if (session.registeredAgentId) {
      const res = await agentHub.dispatchTask({
        target: session.registeredAgentId,
        prompt: cleanPrompt,
        cwd,
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(cleanEffort ? { effort: cleanEffort } : {}),
        ...(cleanMode ? { mode: cleanMode } : {}),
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
        ...(cleanModel ? { model: cleanModel } : {}),
        ...(cleanEffort ? { effort: cleanEffort } : {}),
        ...(cleanMode ? { mode: cleanMode } : {}),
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
      model: cleanModel,
      effort: cleanEffort,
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
      const snap = getSnapshot({ force: true });
      for (const [id, queue] of followUpQueues.entries()) {
        if (!queue.length) {
          followUpQueues.delete(id);
          continue;
        }
        const cur = snap.byKey.get(id) || uiDb?.getSession(id);
        if (!cur) {
          followUpQueues.delete(id);
          continue;
        }
        if (cur.status !== "running") {
          const nextItem = queue.shift();
          if (!queue.length) followUpQueues.delete(id);
          try {
            await dispatchFollowUpNow(cur, nextItem.prompt, {
              model: nextItem.model || "",
              effort: nextItem.effort || "",
              mode: nextItem.mode || "",
            });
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
    model = "",
    effort = "",
    mode = "",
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
    const cleanModel = String(model || "").trim();
    const cleanEffort = normalizeEffortToken(effort);
    const cleanMode = String(mode || "").trim();
    const res = await agentHub.dispatchTask({
      engine: String(engine || "auto").trim(),
      prompt: cleanPrompt,
      ...(cleanProj ? { project: cleanProj } : {}),
      ...(resolvedCwd ? { cwd: resolvedCwd } : cwd ? { cwd } : {}),
      ...(shouldCreateProject ? { create_project: true, git_init: gitInit !== false } : {}),
      ...(cleanModel ? { model: cleanModel } : {}),
      ...(cleanEffort ? { effort: cleanEffort } : {}),
      ...(cleanMode ? { mode: cleanMode } : {}),
      new_session: newSession !== false,
      title: summarizeTitle(cleanPrompt, "新建会话"),
      from_agent: "web-ui",
    });
    const task = res.task || {};
    const newId = task.sessionId ? `${task.engine}:${task.sessionId}` : `task:${task.taskId}`;
    emitChange({ type: "session_created", sessionId: newId });
    return { ok: true, sessionKey: newId, task };
  }

  async function sendToSession({ id, prompt, model = "", effort = "", mode = "", forceQueue = false }) {
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入内容");
    const { session, engines } = resolveSessionTarget(id);
    if (!session) throw new Error("未找到对应会话");
    const engineMeta = engines.find((e) => e.engine === session.engine);
    const supportsLiveConcurrentPush = Boolean(
      session.engine === "antigravity" || engineMeta?.foregroundPush || engineMeta?.queueSupported
    );

    if (forceQueue || (session.status === "running" && !supportsLiveConcurrentPush)) {
      const list = followUpQueues.get(id) || [];
      const entry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        prompt: cleanPrompt,
        model: String(model || "").trim(),
        effort: normalizeEffortToken(effort),
        mode: String(mode || "").trim(),
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
      followUpQueues.set(id, list);
      emitChange({ type: "session_queued", sessionId: id });
      return { ok: true, queued: true, queuedCount: list.length };
    }

    return dispatchFollowUpNow(session, cleanPrompt, { model, effort, mode });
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
    const { session } = resolveSessionTarget(id);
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
      const { session: found } = resolveSessionTarget(id);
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

  async function getQuotaOverview({ refresh = false } = {}) {
    const now = Date.now();
    if (!refresh && quotaCache && now - quotaCache.at < 60_000) {
      return quotaCache.data;
    }
    if (!refresh && quotaInflight) {
      return quotaInflight;
    }

    const work = (async () => {
      const snap = getSnapshot();
      const usageSummaryMap = uiDb ? uiDb.getEngineUsageSummary() : new Map();
      if (!uiDb) {
        for (const s of snap.sortedList) {
          let acc = usageSummaryMap.get(s.engine);
          if (!acc) {
            acc = {
              engine: s.engine,
              sessionCount: 0,
              sessionsWithUsage: 0,
              latestModel: "",
              latestContextTokens: 0,
              contextWindow: 0,
              totalTokensObserved: 0,
              latestUpdatedAt: s.updatedAt || "",
            };
            usageSummaryMap.set(s.engine, acc);
          }
          acc.sessionCount += 1;
          if (s.usage) {
            acc.sessionsWithUsage += 1;
            if (!acc.latestModel && s.usage.model) acc.latestModel = s.usage.model;
            if (!acc.latestContextTokens && s.usage.contextTokens) acc.latestContextTokens = s.usage.contextTokens;
            if (!acc.contextWindow && s.usage.contextWindow) acc.contextWindow = s.usage.contextWindow;
            acc.totalTokensObserved += Number(s.usage.totalTokens || s.usage.contextTokens || 0);
          }
        }
      }

      const probeMap = snap.probeMap;
      const agProbe = probeMap.get("antigravity");
      const zcodeProbe = probeMap.get("zcode");
      const opencodeProbe = probeMap.get("opencode");
      let agQuotaGroups = [];
      let agQuotaStatus = "unavailable";
      let agQuotaError = "";

      const agyBin =
        agProbe?.hasAgyCli && /agy/i.test(agProbe?.executable || "")
          ? agProbe.executable
          : (() => {
              const p =
                process.platform === "win32"
                  ? path.join(process.env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "agy", "bin", "agy.exe")
                  : path.join(homeDir, ".local", "bin", "agy");
              return existsSync(p) ? p : "";
            })();

      const [agyRes, zcodeQuota, opencodeQuota] = await Promise.all([
        (async () => {
          if (!agyBin) return null;
          try {
            const { stdout } = await execFileAsync(agyBin, ["usage", "--json"], {
              encoding: "utf8",
              timeout: 8000,
              windowsHide: true,
            });
            const parsed = JSON.parse(String(stdout || "{}").trim());
            const groups = Array.isArray(parsed?.command?.data?.groups) ? parsed.command.data.groups : [];
            return { groups };
          } catch (err) {
            return { error: String(err?.message || "agy usage failed").slice(0, 160) };
          }
        })(),
        collectZCodeQuota({ homeDir, env, fetchFn }).catch(() => null),
        collectOpenCodeQuota({ homeDir, env, fetchFn }).catch(() => null),
      ]);

      if (agyRes?.groups && agyRes.groups.length > 0) {
        agQuotaStatus = "ok";
        agQuotaGroups = agyRes.groups.map((g) => ({
          name: String(g.name || ""),
          description: String(g.description || ""),
          buckets: (Array.isArray(g.buckets) ? g.buckets : []).map((b) => {
            const rem = Number.isFinite(Number(b.remaining_fraction))
              ? Math.max(0, Math.min(100, Math.round(Number(b.remaining_fraction) * 1000) / 10))
              : null;
            return {
              id: String(b.id || ""),
              name: String(b.name || ""),
              window: String(b.window || ""),
              remainingPercent: rem,
              usedPercent: rem !== null ? Math.round((100 - rem) * 10) / 10 : null,
              resetAt: String(b.reset_time || ""),
              description: String(b.description || ""),
            };
          }),
        }));
      } else if (agyRes?.error) {
        agQuotaStatus = "unavailable";
        agQuotaError = agyRes.error;
      }

      const codexRateData = readLatestCodexRateLimits(homeDir, 8);
      const codexUsage = snap.sortedList.find((s) => s.engine === "codex" && s.usage?.rateLimits)?.usage || null;
      const effectiveCodexRl = codexRateData?.rateLimits || codexUsage?.rateLimits || null;
      const codexBuckets = [];
      if (effectiveCodexRl?.primary) {
        codexBuckets.push({
          id: "codex-primary",
          window: effectiveCodexRl.primary.window,
          windowMinutes: effectiveCodexRl.primary.windowMinutes,
          usedPercent: effectiveCodexRl.primary.usedPercent,
          remainingPercent: effectiveCodexRl.primary.remainingPercent,
          resetAt: effectiveCodexRl.primary.resetAt,
        });
      }
      if (effectiveCodexRl?.secondary) {
        codexBuckets.push({
          id: "codex-secondary",
          window: effectiveCodexRl.secondary.window,
          windowMinutes: effectiveCodexRl.secondary.windowMinutes,
          usedPercent: effectiveCodexRl.secondary.usedPercent,
          remainingPercent: effectiveCodexRl.secondary.remainingPercent,
          resetAt: effectiveCodexRl.secondary.resetAt,
        });
      }

      const enginesOrder = ["antigravity", "codex", "claude", "dsh", "zcode", "opencode", "workbuddy", "gemini"];
      const seenEngines = new Set(enginesOrder);
      for (const eng of usageSummaryMap.keys()) {
        if (!seenEngines.has(eng)) {
          seenEngines.add(eng);
          enginesOrder.push(eng);
        }
      }

      const mergeUsageSummary = (base, localUsage) => {
        if (!localUsage) return base;
        return {
          ...base,
          sessionCount: Math.max(Number(base.sessionCount || 0), Number(localUsage.sessionCount || 0)),
          latestModel: base.latestModel || localUsage.latestModel || "",
          latestContextTokens:
            Number(base.latestContextTokens || 0) || Number(localUsage.latestContextTokens || 0),
          totalTokensObserved:
            Number(base.totalTokensObserved || 0) > 0
              ? Number(base.totalTokensObserved)
              : Number(localUsage.totalTokensObserved || 0),
          latestUpdatedAt: base.latestUpdatedAt || localUsage.latestUpdatedAt || "",
        };
      };

      const items = enginesOrder
        .filter((eng) => {
          const p = probeMap.get(eng);
          const u = usageSummaryMap.get(eng);
          if (p?.installed || p?.available || (u && u.sessionCount > 0)) return true;
          if (eng === "zcode" && zcodeQuota?.hasAnyConfig && zcodeProbe !== undefined) return true;
          if (eng === "opencode" && opencodeQuota?.hasAnyConfig && opencodeProbe !== undefined) return true;
          return false;
        })
        .map((eng) => {
          const p = probeMap.get(eng);
          const u = usageSummaryMap.get(eng) || {
            engine: eng,
            sessionCount: 0,
            sessionsWithUsage: 0,
            latestModel: "",
            latestContextTokens: 0,
            contextWindow: 0,
            totalTokensObserved: 0,
            latestUpdatedAt: "",
          };

          if (eng === "antigravity") {
            return {
              engine: "antigravity",
              installed: Boolean(p?.installed),
              available: Boolean(p?.available),
              quotaSupported: true,
              quotaStatus: agQuotaStatus,
              ...(agQuotaError ? { error: agQuotaError } : {}),
              groups: agQuotaGroups,
              usageSummary: u,
            };
          }

          if (eng === "codex") {
            return {
              engine: "codex",
              installed: Boolean(p?.installed),
              available: Boolean(p?.available),
              quotaSupported: true,
              quotaStatus: codexBuckets.length > 0 ? "ok" : "unavailable",
              planType: effectiveCodexRl?.planType || "",
              credits: effectiveCodexRl?.credits || null,
              buckets: codexBuckets,
              usageSummary: u,
            };
          }

          if (eng === "zcode" && zcodeQuota) {
            return {
              engine: "zcode",
              installed: Boolean(p?.installed),
              available: Boolean(p?.available),
              quotaSupported: zcodeQuota.quotaSupported,
              quotaStatus: zcodeQuota.quotaStatus,
              ...(zcodeQuota.error ? { error: zcodeQuota.error } : {}),
              ...(zcodeQuota.planType ? { planType: zcodeQuota.planType } : {}),
              officialAuth: zcodeQuota.officialAuth,
              buckets: zcodeQuota.buckets || [],
              providers: zcodeQuota.providers || [],
              usageSummary: mergeUsageSummary(u, zcodeQuota.localUsage),
            };
          }

          if (eng === "opencode" && opencodeQuota) {
            return {
              engine: "opencode",
              installed: Boolean(p?.installed),
              available: Boolean(p?.available),
              quotaSupported: opencodeQuota.quotaSupported,
              quotaStatus: opencodeQuota.quotaStatus,
              ...(opencodeQuota.defaultModel ? { defaultModel: opencodeQuota.defaultModel } : {}),
              officialAuth: opencodeQuota.officialAuth,
              buckets: opencodeQuota.buckets || [],
              providers: opencodeQuota.providers || [],
              usageSummary: mergeUsageSummary(u, opencodeQuota.localUsage),
            };
          }

          return {
            engine: eng,
            installed: Boolean(p?.installed),
            available: Boolean(p?.available),
            quotaSupported: false,
            quotaStatus: "not_exposed",
            usageSummary: u,
          };
        });

      const payload = {
        generatedAt: new Date().toISOString(),
        engines: items,
      };
      quotaCache = { at: Date.now(), data: payload };
      return payload;
    })();

    quotaInflight = work;
    try {
      return await work;
    } finally {
      if (quotaInflight === work) quotaInflight = null;
    }
  }

  function getModelsCatalogSync() {
    const snap = getSnapshot();
    return getEngineModelCatalogSync({
      homeDir,
      probes: snap.probes,
      acpManager: agentHub.acpManager,
    });
  }

  async function getModelsCatalog({ refresh = false } = {}) {
    const snap = getSnapshot();
    return await getEngineModelCatalog({
      homeDir,
      probes: snap.probes,
      acpManager: agentHub.acpManager,
      force: refresh,
    });
  }

  const statsTimer = setInterval(() => {
    try {
      if (snapshotCache) {
        scheduleBackgroundSync();
      }
    } catch {}
  }, 15_000);
  statsTimer.unref?.();

  function close() {
    closed = true;
    clearInterval(queueTimer);
    clearInterval(statsTimer);
    if (bgSyncTimer) {
      clearTimeout(bgSyncTimer);
      bgSyncTimer = null;
    }
    stepDetailStore.close();
    agentHub?.events?.off?.("change", onHubChange);
    uiDb?.close?.();
  }

  function hasActiveSessions() {
    if (!snapshotCache) {
      for (const t of agentHub.store.listTasks({ limit: 40 })) {
        if (t.status === "working" || t.status === "input_required") return true;
      }
      return false;
    }
    return Boolean(snapshotCache.sortedList?.some((s) => s.status === "running" || s.status === "waiting"));
  }

  return {
    events,
    uiDb,
    hasActiveSessions,
    listSessions: (opts) => collectAll(opts),
    getSessionDetail: (id, opts = {}) => {
      const snap = getSnapshot();
      const res = loadSingleSessionDetail(id, snap, opts);
      if (res.unchanged) {
        return { unchanged: true, version: res.version, id: res.id, engines: formatEngineViews(snap.probes) };
      }
      return { unchanged: false, session: res.session, engines: formatEngineViews(snap.probes) };
    },
    getSessionStepDetail,
    getQuotaOverview,
    getModelsCatalog,
    getModelsCatalogSync,
    createProject,
    createNewSession,
    sendToSession,
    clearQueue,
    stopSession,
    respondToPermission,
    close,
  };
}
