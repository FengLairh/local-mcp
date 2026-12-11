import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { sanitizeSensitiveText } from "../../agents/store.js";
import { parseCodexRateLimits } from "../engine-quota.js";
import {
  listAllCodexRolloutFiles,
  loadCodexThreadHistoryItems,
  readCodexSqliteThreads,
} from "../session-index.js";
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
  readByteSlice,
  streamJsonLines,
  stripInjectedXml,
  summarizeTitle,
  withSummaryCache,
} from "./io-cache.js";

export function listRecentCodexFiles(codexRoot, limit = MAX_SESSIONS_PER_ENGINE) {
  return listAllCodexRolloutFiles(codexRoot).slice(0, limit);
}

export function extractCodexHeadMeta(filePath, fileName) {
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

export function parseCodexRolloutFile(fileInfo, { sessionId, cwd, needFull = false, collabCtx = null } = {}) {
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

    return buildSessionSummary({
      engine: "codex",
      sessionId,
      title,
      cwd,
      status,
      mtimeMs: resolvedMtime,
      sourcePath: fileInfo.full,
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
        rolloutPath: fileInfo.full,
        ...(codexTerminalDone ? { _logTerminalDone: true } : {}),
        ...(inboundCollabHint?.fromRef ? { inboundCollabHint } : {}),
        ...(outboundCollabHints.length > 0 ? { outboundCollabHints } : {}),
      },
    });
  });
}

export function loadCodexSessionDetail(homeDir, sessionId, existingMeta = null, { collabCtx = null } = {}) {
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

export function scanCodexSessionIds(homeDir, maxItems) {
  const codexRoot = path.join(homeDir, ".codex", "sessions");
  return listRecentCodexFiles(codexRoot, maxItems)
    .map((f) => {
      const { sessionId } = extractCodexHeadMeta(f.full, f.name);
      return sessionId ? { engine: "codex", sessionId, updatedAt: new Date(f.mtimeMs).toISOString() } : null;
    })
    .filter(Boolean);
}
