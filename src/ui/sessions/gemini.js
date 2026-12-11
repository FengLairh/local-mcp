import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  MAX_SESSIONS_PER_ENGINE,
  buildSessionSummary,
  extractContentText,
  foldTimelineItems,
  stripInjectedXml,
  summarizeTitle,
} from "./io-cache.js";

export function parseGeminiChatFile(fp, rootCwd = "", needFull = false) {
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

  return buildSessionSummary({
    engine: "gemini",
    sessionId: sid,
    title: summarizeTitle(firstTxt, cwd ? `${path.basename(cwd)} · ${sid.slice(0, 8)}` : `Gemini ${sid.slice(0, 8)}`),
    cwd,
    status: "ready",
    mtimeMs: st.mtimeMs,
    sourcePath: fp,
    sourceMtimeMs: st.mtimeMs,
    sourceSize: st.size,
    preview: summarizeTitle(firstTxt, ""),
    usage,
    canReply: true,
    canStop: false,
    timeline: needFull ? foldTimelineItems(rawItems, { maxItems: 0, sessionStatus: "ready", cwd }) : undefined,
  });
}

export function loadGeminiSessionDetail(homeDir, sessionId, existingMeta = null) {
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

export function scanGeminiSessionIds(homeDir, maxItems) {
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
