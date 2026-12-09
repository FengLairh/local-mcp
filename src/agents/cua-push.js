import os from "node:os";
import { getCuaClient, isCuaDriverAvailable } from "../tools/desktop-cua.js";

const PLATFORM = os.platform();
const WINDOW_CACHE_TTL_MS = 4000;
const INPUT_ELEMENT_QUERY = "chat|prompt|message|ask|input|reply|composer|edit|textarea|document|发送|提问|输入|对话|追问";

export const DESKTOP_WINDOW_SPECS = Object.freeze({
  antigravity: {
    appPatterns: [/^antigravity$/i, /antigravity/i],
    titlePatterns: [/antigravity/i],
    chatHotkeys: [PLATFORM === "darwin" ? ["cmd", "l"] : ["ctrl", "l"]],
  },
  codex: {
    appPatterns: [/^codex$/i, /^chatgpt$/i, /openai\.codex/i],
    titlePatterns: [/\bcodex\b/i],
    chatHotkeys: [],
  },
  claude: {
    appPatterns: [/^claude$/i],
    titlePatterns: [/\bclaude\b/i],
    chatHotkeys: [],
  },
  cursor: {
    appPatterns: [/^cursor$/i],
    titlePatterns: [/\bcursor\b/i],
    chatHotkeys: [PLATFORM === "darwin" ? ["cmd", "l"] : ["ctrl", "l"]],
  },
  windsurf: {
    appPatterns: [/^windsurf$/i],
    titlePatterns: [/\bwindsurf\b/i],
    chatHotkeys: [PLATFORM === "darwin" ? ["cmd", "l"] : ["ctrl", "l"]],
  },
  zcode: {
    appPatterns: [/^zcode$/i],
    titlePatterns: [/\bzcode\b/i],
    chatHotkeys: [],
  },
  workbuddy: {
    appPatterns: [/^workbuddy$/i, /^codebuddy$/i],
    titlePatterns: [/workbuddy|codebuddy/i],
    chatHotkeys: [],
  },
  dsh: {
    appPatterns: [/deepseek\s*harness/i, /^dsh$/i],
    titlePatterns: [/deepseek\s*harness/i],
    chatHotkeys: [],
  },
  opencode: {
    appPatterns: [/^opencode$/i],
    titlePatterns: [/\bopencode\b/i],
    chatHotkeys: [],
  },
  gemini: {
    appPatterns: [/^gemini$/i],
    titlePatterns: [/^google gemini(?:\s*[-—|]|$)/i, /^gemini\s*[-—|]/i, /gemini\.google\.com/i],
    allowBrowserTitleMatch: true,
    chatHotkeys: [],
  },
});

const BROWSER_APP_RE = /^(?:google\s*chrome|chrome|msedge|microsoft\s*edge|edge|firefox|safari|arc|brave|opera|vivaldi)$/i;
const IDE_OR_TERMINAL_APP_RE = /^(?:code|visual studio code|cursor|windsurf|antigravity|zcode|windowsterminal|windows terminal|powershell|pwsh|cmd|terminal|iterm2?|warp|wezterm|alacritty)$/i;

export function isBrowserAppWindow(win) {
  const appName = String(win?.app_name || win?.app || "").trim();
  return Boolean(appName && BROWSER_APP_RE.test(appName));
}

let cachedWindowsSnapshot = { at: 0, client: null, windows: [] };

function extractPayloadFromCuaResult(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.structuredContent && typeof raw.structuredContent === "object") {
    return raw.structuredContent;
  }
  const text = Array.isArray(raw.content)
    ? raw.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n").trim()
    : "";
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

function isBackgroundUnavailableError(rawOrErr) {
  const msg =
    rawOrErr instanceof Error
      ? rawOrErr.message
      : Array.isArray(rawOrErr?.content)
      ? rawOrErr.content.map((c) => c?.text || "").join(" ")
      : JSON.stringify(rawOrErr || "");
  return /background_unavailable|cannot deliver in background|postmessage.*drop|requires foreground/i.test(msg);
}

function parseWindowRecords(raw) {
  const sc = extractPayloadFromCuaResult(raw);
  if (Array.isArray(sc?.windows)) return sc.windows;
  if (Array.isArray(sc)) return sc;
  const text = Array.isArray(raw?.content)
    ? raw.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n")
    : "";
  const parsed = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/window_id[=:]\s*(\d+).*?pid[=:]\s*(\d+)/i);
    if (m) {
      parsed.push({
        window_id: Number(m[1]),
        pid: Number(m[2]),
        app_name: line,
        title: line,
        is_on_screen: true,
        minimized: false,
      });
    }
  }
  return parsed;
}

export async function listAllDesktopWindows({ cuaClient, force = false } = {}) {
  const now = Date.now();
  const client = cuaClient || (isCuaDriverAvailable() ? getCuaClient() : null);
  if (!client) {
    cachedWindowsSnapshot = { at: now, client: null, windows: [] };
    return [];
  }
  if (
    !force &&
    cachedWindowsSnapshot.client === client &&
    cachedWindowsSnapshot.at > 0 &&
    now - cachedWindowsSnapshot.at < WINDOW_CACHE_TTL_MS
  ) {
    return cachedWindowsSnapshot.windows;
  }
  try {
    const raw = await client.callTool("list_windows", { on_screen_only: false }, 5000);
    if (raw?.isError) return [];
    const windows = parseWindowRecords(raw);
    cachedWindowsSnapshot = { at: Date.now(), client, windows };
    return windows;
  } catch {
    return [];
  }
}

export function matchDesktopWindow(engine, windows = []) {
  const spec = DESKTOP_WINDOW_SPECS[String(engine || "").toLowerCase()];
  if (!spec || !Array.isArray(windows) || windows.length === 0) return null;
  const matches = windows.filter((w) => {
    const appName = String(w?.app_name || w?.app || "").trim();
    const title = String(w?.title || "").trim();
    const bounds = w?.bounds || {};
    const area = (Number(bounds.width) || 0) * (Number(bounds.height) || 0);
    if (bounds.width !== undefined && area > 0 && area < 40_000) return false;
    const appMatch = spec.appPatterns.some((re) => re.test(appName));
    if (appMatch) return true;
    if (IDE_OR_TERMINAL_APP_RE.test(appName)) return false;
    if (BROWSER_APP_RE.test(appName) && !spec.allowBrowserTitleMatch) return false;
    return spec.titlePatterns.some((re) => re.test(title));
  });
  if (matches.length === 0) return null;
  matches.sort((a, b) => {
    const aScore = (a.is_on_screen ? 1000 : 0) + (a.minimized ? -500 : 0) + (Number(a.z_index) || 0);
    const bScore = (b.is_on_screen ? 1000 : 0) + (b.minimized ? -500 : 0) + (Number(b.z_index) || 0);
    return bScore - aScore;
  });
  return matches[0];
}

function scoreInputElement(el, windowHeight = 800) {
  const role = String(el?.role || el?.control_type || "").toLowerCase();
  const label = String(el?.name || el?.title || el?.label || el?.placeholder || el?.automation_id || "").trim();
  const actions = Array.isArray(el?.actions) ? el.actions.map((a) => String(a).toLowerCase()) : [];
  const frame = el?.frame || {};
  const width = Number(frame.width) || 0;
  const height = Number(frame.height) || 0;

  const isEditableRole =
    /edit|document|textarea|textbox|combobox|axtextarea|axtextfield/.test(role) ||
    actions.includes("setvalue");
  if (!isEditableRole) return -1;
  if ((width > 0 && width < 48) || (height > 0 && height < 14)) return -1;
  if (/search|filter|find|address|url|branch|commit|搜索|查找|筛选|过滤/i.test(label) && !/chat|ask|prompt|对话|提问/i.test(label)) {
    return 1;
  }

  let score = 20;
  if (/ask|chat|prompt|message|reply|follow.?up|composer|type|send|instruction|anything|对话|提问|追问|发送|输入|消息|指令/i.test(label)) {
    score += 60;
  }
  if (/textarea|document|edit/.test(role)) score += 10;
  if (windowHeight > 0 && Number(frame.y) > windowHeight * 0.45) {
    score += 20;
  }
  if (width >= 200) score += 10;
  return score;
}

function pickBestInputElement(elements = [], windowBounds = {}) {
  const h = Number(windowBounds?.height) || 800;
  let best = null;
  let bestScore = -1;
  for (const el of elements) {
    const score = scoreInputElement(el, h);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return bestScore > 0 ? best : null;
}

function pickSendButtonElement(elements = []) {
  return (
    elements.find((el) => {
      const role = String(el?.role || el?.control_type || "").toLowerCase();
      const label = String(el?.name || el?.title || el?.label || "").trim();
      return /button|axbutton/.test(role) && /^(send|submit|发送|提交)$/i.test(label);
    }) || null
  );
}

async function callWithBackgroundFallback(client, toolName, baseArgs, timeoutMs = 10_000) {
  const first = await client.callTool(toolName, { ...baseArgs, delivery_mode: "background" }, timeoutMs);
  if (!first?.isError) return first;
  if (!isBackgroundUnavailableError(first)) {
    const errText = Array.isArray(first?.content) ? first.content.map((c) => c?.text || "").join(" ") : "CUA action failed";
    throw new Error(errText || `CUA ${toolName} failed`);
  }
  const second = await client.callTool(toolName, { ...baseArgs, delivery_mode: "foreground" }, timeoutMs);
  if (second?.isError) {
    const errText = Array.isArray(second?.content) ? second.content.map((c) => c?.text || "").join(" ") : "CUA foreground fallback failed";
    throw new Error(errText || `CUA ${toolName} foreground failed`);
  }
  return second;
}

async function readWindowElements(client, win, query) {
  const raw = await client.callTool(
    "get_window_state",
    {
      pid: win.pid,
      window_id: win.window_id,
      tree_format: "elements",
      include_screenshot: false,
      max_elements: 400,
      timeout_ms: 3500,
      ...(query ? { query } : {}),
    },
    10_000
  );
  if (raw?.isError) return { elements: [], revision: undefined };
  const sc = extractPayloadFromCuaResult(raw) || {};
  return {
    elements: Array.isArray(sc.elements) ? sc.elements : [],
    revision: typeof sc.ui_tree_revision === "number" ? sc.ui_tree_revision : undefined,
  };
}

export async function pushViaCua({ engine, message, title = "", cuaClient } = {}) {
  const cleanEngine = String(engine || "").toLowerCase();
  const payloadText = String(message || "").trim();
  if (!payloadText) throw new Error("Message is required for desktop foreground injection.");
  if (!cuaClient && !isCuaDriverAvailable()) {
    throw new Error("Cua Driver binary not found for desktop foreground injection.");
  }

  const client = cuaClient || getCuaClient();
  const windows = await listAllDesktopWindows({ cuaClient: client, force: true });
  const win = matchDesktopWindow(cleanEngine, windows);
  if (!win) {
    throw new Error(`No running desktop window found for '${cleanEngine}'.`);
  }

  let state = await readWindowElements(client, win, INPUT_ELEMENT_QUERY);
  let inputEl = pickBestInputElement(state.elements, win.bounds);

  if (!inputEl) {
    state = await readWindowElements(client, win, "");
    inputEl = pickBestInputElement(state.elements, win.bounds);
  }

  const spec = DESKTOP_WINDOW_SPECS[cleanEngine];
  if (!inputEl && spec?.chatHotkeys?.length) {
    await callWithBackgroundFallback(client, "hotkey", {
      pid: win.pid,
      window_id: win.window_id,
      keys: spec.chatHotkeys[0],
    });
    await new Promise((r) => setTimeout(r, 250));
    state = await readWindowElements(client, win, INPUT_ELEMENT_QUERY);
    inputEl = pickBestInputElement(state.elements, win.bounds);
  }

  const useAsciiTyping = /^[\x20-\x7e]+$/.test(payloadText) && !payloadText.includes("\n");
  const targetRef = inputEl?.element_token
    ? {
        element_token: inputEl.element_token,
        ...(state.revision !== undefined ? { ui_tree_revision: state.revision } : {}),
      }
    : {
        pid: win.pid,
        window_id: win.window_id,
        x: Math.max(40, Math.round((Number(win.bounds?.width) || 960) * 0.65)),
        y: Math.max(40, Math.round((Number(win.bounds?.height) || 720) - 68)),
      };

  await callWithBackgroundFallback(client, "click", targetRef);

  if (useAsciiTyping) {
    await callWithBackgroundFallback(client, "type_text", {
      pid: win.pid,
      window_id: win.window_id,
      text: payloadText,
      literal: true,
    });
  } else {
    let previousClipboard = "";
    try {
      const prevRaw = await client.callTool("clipboard_read", { include_text: true }, 3000);
      const prevSc = extractPayloadFromCuaResult(prevRaw);
      if (typeof prevSc?.text === "string") previousClipboard = prevSc.text;
    } catch {}

    await client.callTool("clipboard_write", { text: payloadText }, 4000);
    await callWithBackgroundFallback(client, "hotkey", {
      pid: win.pid,
      window_id: win.window_id,
      keys: [PLATFORM === "darwin" ? "cmd" : "ctrl", "v"],
    });

    if (previousClipboard) {
      setTimeout(() => {
        client.callTool("clipboard_write", { text: previousClipboard }, 3000).catch(() => {});
      }, 200).unref?.();
    }
  }

  const sendBtn = pickSendButtonElement(state.elements);
  if (sendBtn?.element_token) {
    await callWithBackgroundFallback(client, "click", {
      element_token: sendBtn.element_token,
    }).catch(async () => {
      await callWithBackgroundFallback(client, "press_key", {
        pid: win.pid,
        window_id: win.window_id,
        key: "return",
      });
    });
  } else {
    await callWithBackgroundFallback(client, "press_key", {
      pid: win.pid,
      window_id: win.window_id,
      key: "return",
    });
  }

  const label = win.app_name || cleanEngine;
  const winTitle = win.title ? ` (${win.title})` : "";
  return {
    delivered: true,
    transport: "cua_ui",
    foregroundVisible: true,
    pid: win.pid,
    windowId: win.window_id,
    output: `Injected${title ? ` [${title}]` : ""} into ${label} foreground window${winTitle}`,
  };
}
