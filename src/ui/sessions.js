import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { EventEmitter } from "node:events";

import { isPidAlive, isUuid, killProcessTree } from "../agents/providers.js";
import { sanitizeSensitiveText } from "../agents/store.js";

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
  text = text.replace(/<(?:SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions)>[\s\S]*?<\/(?:SYSTEM_MESSAGE|ADDITIONAL_METADATA|environment_context|permissions_instructions|collaboration_mode|skills_instructions|user_instructions)>/gi, "");
  text = text.replace(/^#\s*AGENTS\.md instructions for[^\n]*\n[\s\S]*?<\/INSTRUCTIONS>\s*/i, "");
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
      if ((item.type === "text" || item.type === "input_text" || item.type === "output_text") && typeof item.text === "string") {
        parts.push(item.text);
      }
    }
  }
  return parts.join("\n");
}

function foldTimelineItems(rawItems, maxItems = 40) {
  const folded = [];
  let pendingTools = [];

  const flushTools = () => {
    if (!pendingTools.length) return;
    folded.push({
      kind: "tool_group",
      count: pendingTools.length,
      tools: pendingTools.slice(0, 24),
      time: pendingTools[pendingTools.length - 1].time || "",
    });
    pendingTools = [];
  };

  for (const item of rawItems) {
    if (!item) continue;
    if (item.kind === "tool") {
      pendingTools.push({
        name: String(item.name || "tool"),
        detail: String(item.detail || "").slice(0, 140),
        time: item.time || "",
      });
      continue;
    }
    const cleanText = stripInjectedXml(item.text || "");
    if (!cleanText) continue;
    flushTools();
    const prev = folded[folded.length - 1];
    if (prev && prev.kind === item.kind && prev.text === cleanText) continue;
    folded.push({
      kind: item.kind,
      text: cleanText.slice(0, 4000),
      time: item.time || "",
    });
  }
  flushTools();
  return folded.slice(-maxItems);
}

// Per-file summary memoization keyed by filePath -> { mtimeMs, summary }
const SUMMARY_CACHE = new Map();
function withSummaryCache(cacheKey, mtimeMs, needFull, compute) {
  if (!needFull) {
    const hit = SUMMARY_CACHE.get(cacheKey);
    if (hit && hit.mtimeMs === mtimeMs) {
      // Refresh status if mtime aged past active window since cached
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
function scanAntigravitySessions(homeDir, detailTargetId = "") {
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

  return dirs.map((d) => {
    const needFull = detailTargetId === `antigravity:${d.id}`;
    return withSummaryCache(`ag:${d.logFile}`, d.mtimeMs, needFull, () => {
    const win = readJsonLinesWindow(d.logFile, {
      headBytes: 32768,
      tailBytes: needFull ? 131072 : 32768,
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
      for (const e of entries) {
        const time = e.created_at || "";
        if (e.source === "USER" || e.type === "USER_INPUT") {
          rawItems.push({ kind: "user", text: e.content || "", time });
        } else if (e.type === "PLANNER_RESPONSE") {
          if (e.content) rawItems.push({ kind: "assistant", text: e.content, time });
          if (Array.isArray(e.tool_calls)) {
            for (const tc of e.tool_calls) {
              rawItems.push({ kind: "tool", name: tc?.name || "tool", detail: "", time });
            }
          }
        }
      }
      timeline = foldTimelineItems(rawItems);
    }

    if (!title) title = summarizeTitle(preview, `会话 ${d.id.slice(0, 8)}`);

    return {
      id: `antigravity:${d.id}`,
      sessionId: d.id,
      engine: "antigravity",
      title,
      cwd: "",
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
  // First line can exceed 16 KB due to base_instructions; read first 3 KB and regex-extract fields before base_instructions.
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

function scanCodexSessions(homeDir, detailTargetId = "") {
  const codexRoot = path.join(homeDir, ".codex", "sessions");
  const files = listRecentCodexFiles(codexRoot, MAX_SESSIONS_PER_ENGINE);
  return files.map((f) => {
    const { sessionId, cwd } = extractCodexHeadMeta(f.full, f.name);
    const fullId = `codex:${sessionId}`;
    const needFull = detailTargetId === fullId;
    return withSummaryCache(`codex:${f.full}`, f.mtimeMs, needFull, () => {

    // Read up to 224 KB from head to skip developer/AGENTS.md blocks and grab real initial user prompt
    const headChunk = readByteSlice(f.full, 0, 229376).text;
    const headLines = headChunk.split(/\r?\n/);
    headLines.pop();
    const tailSlice = readByteSlice(f.full, needFull ? -196608 : -65536, needFull ? 196608 : 65536);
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
    const rawItems = [];

    for (const line of tailLines) {
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        const time = obj.timestamp || "";
        if (obj.type === "event_msg" && obj.payload?.type === "task_complete") {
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
              if (needFull) rawItems.push({ kind: p.role, text: clean, time });
            }
          } else if (
            p.type === "custom_tool_call" ||
            p.type === "function_call" ||
            p.type === "local_shell_call"
          ) {
            lastMeaningfulType = "tool_call";
            if (needFull) {
              rawItems.push({
                kind: "tool",
                name: p.name || (p.type === "local_shell_call" ? "shell" : "tool"),
                detail: typeof p.input === "string" ? p.input : "",
                time,
              });
            }
          } else if (p.type === "reasoning") {
            lastMeaningfulType = "reasoning";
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

    return {
      id: fullId,
      sessionId,
      engine: "codex",
      title,
      cwd,
      status,
      updatedAt: new Date(f.mtimeMs).toISOString(),
      mtimeMs: f.mtimeMs,
      preview,
      canReply: true,
      canStop: false,
      timeline: needFull ? foldTimelineItems(rawItems) : undefined,
    };
    });
  });
}

// 3. Claude Code scanner
function scanClaudeSessions(homeDir, detailTargetId = "") {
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
  return candidates.slice(0, MAX_SESSIONS_PER_ENGINE).map((f) => {
    const sessionId = f.name.replace(/\.jsonl$/i, "");
    const fullId = `claude:${sessionId}`;
    const needFull = detailTargetId === fullId;
    return withSummaryCache(`claude:${f.full}`, f.mtimeMs, needFull, () => {
    const win = readJsonLinesWindow(f.full, {
      headBytes: 32768,
      tailBytes: needFull ? 163840 : 49152,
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
    const rawItems = [];

    for (const line of win.tailLines) {
      try {
        const obj = JSON.parse(line);
        if (!cwd && obj.cwd) cwd = String(obj.cwd);
        if (obj.type === "custom-title" && obj.customTitle) customTitle = String(obj.customTitle);
        const time = obj.timestamp || "";
        if (obj.type === "user" && obj.message) {
          const content = obj.message.content;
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
          const content = obj.message.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block?.type === "tool_use") {
                lastTurnRole = "tool_use";
                if (needFull) rawItems.push({ kind: "tool", name: block.name || "tool", detail: "", time });
              } else if (block?.type === "text" && block.text) {
                const clean = stripInjectedXml(block.text);
                if (clean) {
                  lastTurnRole = "assistant";
                  preview = clean.replace(/\s+/g, " ").slice(0, 140);
                  if (needFull) rawItems.push({ kind: "assistant", text: clean, time });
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

    return {
      id: fullId,
      sessionId,
      engine: "claude",
      title,
      cwd,
      status,
      updatedAt: new Date(f.mtimeMs).toISOString(),
      mtimeMs: f.mtimeMs,
      preview,
      canReply: true,
      canStop: false,
      timeline: needFull ? foldTimelineItems(rawItems) : undefined,
    };
    });
  });
}

// 4. DSH (DeepSeek Harness) scanner
function scanDshSessions(homeDir, detailTargetId = "") {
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
        if (!sDirName.startsWith("session-")) continue;
        const sessionId = sDirName.slice("session-".length);
        const zstdFile = path.join(wsDir, sDirName, "session.v4.jsonl.zstd");
        try {
          const zst = statSync(zstdFile);
          candidates.push({ sessionId, zstdFile, mtimeMs: zst.mtimeMs, size: zst.size });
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
    const cacheFile = path.join(cacheRoot, `${c.sessionId}.json`);
    if (existsSync(cacheFile)) {
      try {
        const meta = JSON.parse(readFileSync(cacheFile, "utf8"));
        cwd = String(meta?.record?.identity?.cwd || "");
        openTurn = meta?.record?.rows?.turnBoundary?.val?.openTurnStartSeq != null;
      } catch {}
    }

    let title = "";
    let preview = "";
    const rawItems = [];

    if (canDecompress && c.size > 0 && c.size <= 2 * 1024 * 1024) {
      try {
        const rawText = zlib.zstdDecompressSync(readFileSync(c.zstdFile), {
          maxOutputLength: 6 * 1024 * 1024,
        }).toString("utf8");
        const lines = rawText.split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            const t = obj.time ? new Date(obj.time).toISOString() : "";
            if (obj.type === "session" && !cwd && obj.cwd) cwd = String(obj.cwd);
            if (obj.type === "session/title" && obj.data?.title) {
              title = summarizeTitle(obj.data.title);
            } else if (obj.type === "user/message" && obj.data) {
              const txt = extractContentText(obj.data.content) || String(obj.data.content || "");
              const clean = stripInjectedXml(txt);
              if (clean) {
                if (!title) title = summarizeTitle(clean);
                preview = clean.replace(/\s+/g, " ").slice(0, 140);
                if (needFull) rawItems.push({ kind: "user", text: clean, time: t });
              }
            } else if (obj.type === "assistant/message" && obj.data?.message) {
              const txt = extractContentText(obj.data.message.content ?? obj.data.message);
              const clean = stripInjectedXml(txt);
              if (clean) {
                preview = clean.replace(/\s+/g, " ").slice(0, 140);
                if (needFull) rawItems.push({ kind: "assistant", text: clean, time: t });
              }
            } else if (obj.type === "tool/call" && needFull) {
              rawItems.push({ kind: "tool", name: obj.data?.name || "tool", detail: "", time: t });
            } else if (obj.type === "turn/start") {
              openTurn = true;
            } else if (obj.type === "turn/end") {
              openTurn = false;
            }
          } catch {}
        }
      } catch {}
    }

    const ageMs = Date.now() - c.mtimeMs;
    const status = openTurn && ageMs < ACTIVE_MTIME_WINDOW_MS ? "running" : "ready";
    if (!title) {
      title = cwd ? `${path.basename(cwd)} · ${c.sessionId.slice(0, 8)}` : `DSH ${c.sessionId.slice(0, 8)}`;
    }

    return {
      id: fullId,
      sessionId: c.sessionId,
      engine: "dsh",
      title,
      cwd,
      status,
      updatedAt: new Date(c.mtimeMs).toISOString(),
      mtimeMs: c.mtimeMs,
      preview,
      canReply: false,
      canStop: false,
      timeline: needFull ? foldTimelineItems(rawItems) : undefined,
    };
    });
  });
}

// 5. OpenCode scanner
function scanOpenCodeSessions(homeDir) {
  const storageRoot = path.join(homeDir, ".local", "share", "opencode", "storage", "session");
  if (!existsSync(storageRoot)) return [];
  const items = [];
  try {
    for (const proj of readdirSync(storageRoot)) {
      const pDir = path.join(storageRoot, proj);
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
            id: `opencode:${sid}`,
            sessionId: sid,
            engine: "opencode",
            title: summarizeTitle(data.title || "", `OpenCode ${sid.slice(0, 8)}`),
            cwd: String(data.directory || ""),
            status: "ready",
            updatedAt: new Date(data.time?.updated || fst.mtimeMs).toISOString(),
            mtimeMs: Number(data.time?.updated) || fst.mtimeMs,
            preview: "",
            canReply: false,
            canStop: false,
          });
        } catch {}
      }
    }
  } catch {}
  return items.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_SESSIONS_PER_ENGINE);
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

  function collectAll({ engineFilter = "", runningOnly = false, detailId = "" } = {}) {
    const probes = agentHub.probeEngines();
    const probeMap = new Map(probes.map((p) => [p.engine, p]));
    const registered = agentHub.store.listRegistered({});

    const rawList = [
      ...scanAntigravitySessions(homeDir, detailId),
      ...scanCodexSessions(homeDir, detailId),
      ...scanClaudeSessions(homeDir, detailId),
      ...scanDshSessions(homeDir, detailId),
      ...scanOpenCodeSessions(homeDir),
    ];

    // Check if any DSH registered agent matches cwd/engine for inbox reply
    for (const item of rawList) {
      const p = probeMap.get(item.engine);
      if (item.engine === "antigravity" || item.engine === "codex" || item.engine === "claude") {
        item.canReply = Boolean(p?.available);
      } else if (item.engine === "dsh") {
        const reg = registered.find(
          (r) => r.engine === "dsh" && (!item.cwd || !r.workspace || path.resolve(r.workspace) === path.resolve(item.cwd))
        );
        if (reg) {
          item.canReply = true;
          item.registeredAgentId = reg.agentId;
        }
      }
    }

    const byKey = new Map(rawList.map((s) => [s.id, s]));

    // Overlay live tasks from AgentHub store (newest last so latest task wins)
    const tasks = agentHub.store.listTasks({ limit: 60 }).reverse();
    for (const task of tasks) {
      const sid = task.sessionId || "";
      const key = sid ? `${task.engine}:${sid}` : `task:${task.taskId}`;
      const taskUiStatus = mapTaskStatusToUi(task);
      const alivePid = Boolean(task.pid && isPidAlive(task.pid));
      const existing = byKey.get(key);

      if (existing) {
        existing.activeTaskId = task.taskId;
        if (taskUiStatus === "running" || taskUiStatus === "waiting") {
          existing.status = taskUiStatus;
        } else if (taskUiStatus === "error" && Date.now() - Date.parse(task.lastUpdatedAt || 0) < 300_000) {
          existing.status = "error";
        }
        existing.canStop = Boolean(
          existing.status === "running" && (alivePid || task.remoteStopSupported)
        );
        const taskTs = Date.parse(task.lastUpdatedAt || task.createdAt || "") || 0;
        if (taskTs > existing.mtimeMs) {
          existing.mtimeMs = taskTs;
          existing.updatedAt = new Date(taskTs).toISOString();
        }
        if (!existing.cwd && task.cwd) existing.cwd = task.cwd;
      } else {
        const ts = Date.parse(task.lastUpdatedAt || task.createdAt || "") || Date.now();
        const needFull = detailId === key;
        const outPreview = sanitizeSensitiveText(task.result?.summary || task.statusMessage || "").slice(0, 140);
        const timeline = needFull
          ? foldTimelineItems([
              { kind: "user", text: task.prompt || "", time: task.createdAt },
              ...(task.result?.summary
                ? [{ kind: "assistant", text: task.result.summary, time: task.lastUpdatedAt }]
                : []),
            ])
          : undefined;
        byKey.set(key, {
          id: key,
          sessionId: sid || task.taskId,
          activeTaskId: task.taskId,
          engine: task.engine || "custom",
          title: summarizeTitle(task.title && !task.title.startsWith("Task ") ? task.title : task.prompt, `任务 ${task.taskId.slice(0, 8)}`),
          cwd: task.cwd || "",
          status: taskUiStatus,
          updatedAt: new Date(ts).toISOString(),
          mtimeMs: ts,
          preview: outPreview,
          canReply: Boolean(sid && probeMap.get(task.engine)?.available),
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
          const out = agentHub.store.readTaskOutput(session.activeTaskId, { offset: 0, limit: 8000 });
          const task = agentHub.store.getTask(session.activeTaskId);
          const items = [];
          if (task?.prompt) items.push({ kind: "user", text: task.prompt, time: task.createdAt });
          if (out?.chunk) items.push({ kind: "assistant", text: out.chunk, time: task?.lastUpdatedAt || "" });
          session.timeline = foldTimelineItems(items);
        }
      }
    }

    let list = Array.from(byKey.values()).sort((a, b) => {
      if (a.status === "running" && b.status !== "running") return -1;
      if (b.status === "running" && a.status !== "running") return 1;
      return b.mtimeMs - a.mtimeMs;
    });

    if (engineFilter && engineFilter !== "all") {
      list = list.filter((s) => s.engine === engineFilter);
    }
    if (runningOnly) {
      list = list.filter((s) => s.status === "running" || s.status === "waiting");
    }

    return {
      sessions: list.map(({ mtimeMs, ...rest }) => rest),
      engines: probes.map((p) => ({
        engine: p.engine,
        installed: Boolean(p.installed),
        available: Boolean(p.available),
        supportsPush: Boolean(p.supportsPush),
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
    if (!provider || !provider.probe().available || typeof provider.pushMessage !== "function") {
      throw new Error("当前工具不支持直接继续对话");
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
      taskId: task.taskId,
      store: agentHub.store,
    });
    if (pushRes?.pid) {
      agentHub.store.updateTask(task.taskId, { pid: pushRes.pid, remoteStopSupported: true });
    }
    emitChange({ type: "session_dispatched", sessionId: session.id, taskId: task.taskId });
    return { ok: true, queued: false, taskId: task.taskId };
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

  async function createNewSession({ engine, cwd, prompt }) {
    if (!config.state.allowAgents) {
      throw new Error("电脑端已关闭「智能体调度」权限");
    }
    const cleanPrompt = String(prompt || "").trim();
    if (!cleanPrompt) throw new Error("请输入任务内容");
    const resolvedCwd = await config.resolveAllowedPath(
      cwd || config.state.allowedRoots[0] || ".",
      { mustExist: true }
    );
    const res = await agentHub.dispatchTask({
      engine: String(engine || "auto").trim(),
      prompt: cleanPrompt,
      cwd: resolvedCwd,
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
    const { sessions } = collectAll({ detailId: id });
    const session = sessions.find((s) => s.id === id);
    if (!session) throw new Error("未找到对应会话");

    // Separate queue vs live push when a non-concurrent CLI session is currently running
    if (forceQueue || (session.status === "running" && session.engine !== "antigravity")) {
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
      const res = await agentHub.getOrManageTask({
        task_id: session.activeTaskId,
        action: "cancel",
        reason: "Stopped from Web UI",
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

  function close() {
    clearInterval(queueTimer);
  }

  return {
    events,
    listSessions: (opts) => collectAll(opts),
    getSessionDetail: (id) => {
      const { sessions, engines } = collectAll({ detailId: id });
      const found = sessions.find((s) => s.id === id) || null;
      return { session: found, engines };
    },
    createNewSession,
    sendToSession,
    clearQueue,
    stopSession,
    close,
  };
}
