import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_ZCODE_INBOX_STALE_MS = 15_000;
export const DEFAULT_ZCODE_INBOX_WAIT_MS = 4_000;

function isPidAliveDefault(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export function resolveZCodeInboxRoot(inboxRootOverride, homeDir = os.homedir()) {
  if (inboxRootOverride !== undefined) {
    const clean = String(inboxRootOverride || "").trim();
    return clean ? path.resolve(clean) : "";
  }
  const envRoot = String(process.env.ZCODE_INBOX_ROOT || "").trim();
  if (envRoot) return path.resolve(envRoot);
  return path.join(homeDir || os.homedir(), ".zcode", "mesh-inbox");
}

export function normalizeZCodeSessionId(raw) {
  return String(raw || "").trim().replace(/^zcode:/i, "").trim();
}

export function readArmedZCodeSession(
  sessionId,
  { inboxRoot, homeDir = os.homedir(), staleMs = DEFAULT_ZCODE_INBOX_STALE_MS, nowMs = Date.now(), isAliveFn = isPidAliveDefault } = {}
) {
  const cleanId = normalizeZCodeSessionId(sessionId);
  const root = resolveZCodeInboxRoot(inboxRoot, homeDir);
  if (!cleanId || !root) return null;
  const armedPath = path.join(root, cleanId, "armed.json");
  if (!existsSync(armedPath)) return null;
  const armed = readJsonSafe(armedPath);
  if (!armed || armed.session !== cleanId || !isAliveFn(Number(armed.pid))) return null;
  const heartbeatAt = Number(armed.heartbeatAt || 0);
  if (!heartbeatAt || nowMs - heartbeatAt > staleMs) return null;
  return {
    session: cleanId,
    pid: Number(armed.pid),
    heartbeatAt,
    startedAt: String(armed.startedAt || ""),
    workspace: String(armed.workspace || ""),
    armedPath,
  };
}

export function listArmedZCodeSessions({
  inboxRoot,
  homeDir = os.homedir(),
  staleMs = DEFAULT_ZCODE_INBOX_STALE_MS,
  nowMs = Date.now(),
  isAliveFn = isPidAliveDefault,
} = {}) {
  const root = resolveZCodeInboxRoot(inboxRoot, homeDir);
  if (!root || !existsSync(root)) return [];
  const results = [];
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const armed = readArmedZCodeSession(entry.name, { inboxRoot: root, staleMs, nowMs, isAliveFn });
      if (armed) results.push(armed);
    }
  } catch {
    return [];
  }
  results.sort((a, b) => b.heartbeatAt - a.heartbeatAt);
  return results;
}

export async function deliverZCodeInboxMessage({
  sessionId,
  from = "localmcp",
  title = "Agent Notification",
  body = "",
  inboxRoot,
  homeDir = os.homedir(),
  staleMs = DEFAULT_ZCODE_INBOX_STALE_MS,
  waitMs = DEFAULT_ZCODE_INBOX_WAIT_MS,
  isAliveFn = isPidAliveDefault,
} = {}) {
  const cleanId = normalizeZCodeSessionId(sessionId);
  const root = resolveZCodeInboxRoot(inboxRoot, homeDir);
  const cleanBody = String(body || "");
  if (!cleanId || !root || !cleanBody.trim()) {
    return { ok: false, reason: "invalid_arguments" };
  }
  const armed = readArmedZCodeSession(cleanId, { inboxRoot: root, staleMs, isAliveFn });
  if (!armed) {
    return { ok: false, reason: "not_armed" };
  }

  const sessionDir = path.join(root, cleanId);
  const inboxDir = path.join(sessionDir, "inbox");
  const receivedDir = path.join(sessionDir, "received");
  mkdirSync(inboxDir, { recursive: true });

  const id = `msg_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const envelope = {
    v: 1,
    id,
    from: String(from || "localmcp").trim(),
    to: cleanId,
    title: String(title || "Agent Notification").trim(),
    body: cleanBody,
    sentAt: new Date().toISOString(),
  };

  const finalPath = path.join(inboxDir, `${id}.json`);
  const tempPath = path.join(inboxDir, `${id}.json.tmp`);
  writeFileSync(tempPath, JSON.stringify(envelope), "utf8");
  renameSync(tempPath, finalPath);

  const receivedPath = path.join(receivedDir, `${id}.json`);
  const maxWait = Math.max(0, Number(waitMs) || 0);
  const deadline = Date.now() + maxWait;
  while (Date.now() <= deadline) {
    if (existsSync(receivedPath)) {
      const receipt = readJsonSafe(receivedPath);
      return {
        ok: true,
        status: "delivered",
        id,
        sessionId: cleanId,
        watcherPid: armed.pid,
        receivedAt: receipt?.receivedAt || null,
      };
    }
    if (!isAliveFn(armed.pid)) {
      return {
        ok: true,
        status: "queued",
        id,
        sessionId: cleanId,
        watcherPid: armed.pid,
        note: "watcher_exited_before_receipt",
      };
    }
    if (maxWait === 0 || Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  return {
    ok: true,
    status: "queued",
    id,
    sessionId: cleanId,
    watcherPid: armed.pid,
  };
}
