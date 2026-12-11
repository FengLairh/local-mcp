import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { sanitizeSensitiveText } from "../../agents/store.js";
import { listArmedEngineSessions, readArmedEngineSession } from "../../agents/zcode-inbox.js";
import {
  enrichToolStepWithOutput,
  extractCollabHintFromCall,
  parseInboundCollabHeader,
} from "../tool-normalizer.js";
import {
  ACTIVE_MTIME_WINDOW_MS,
  MAX_SESSIONS_PER_ENGINE,
  buildSessionSummary,
  extractContentText,
  foldTimelineItems,
  normalizeToolStep,
  readJsonLinesWindow,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

export function parseSingleClaudeJsonl(f, { sessionId, needFull = false, collabCtx = null } = {}) {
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

    return buildSessionSummary({
      engine: "claude",
      sessionId,
      title,
      cwd,
      status,
      mtimeMs: resolvedMtime,
      sourcePath: f.full,
      sourceMtimeMs: resolvedMtime,
      sourceSize: resolvedSize,
      preview,
      usage,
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
      extra: {
        ...(claudeTerminalDone ? { _logTerminalDone: true } : {}),
        ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
        ...(outboundCollabHints.length > 0 ? { outboundCollabHints } : {}),
      },
    });
  });
}

export function loadClaudeSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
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

export function scanClaudeSessionIds(homeDir, maxItems) {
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
