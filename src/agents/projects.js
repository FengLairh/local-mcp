import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLATFORM = os.platform();

let cachedSqliteModule;
function getSqliteSync() {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule;
  try {
    cachedSqliteModule = process.getBuiltinModule("node:sqlite");
  } catch {
    cachedSqliteModule = null;
  }
  return cachedSqliteModule;
}

/**
 * Normalize a filesystem path for cross-engine equality comparisons.
 */
export function normalizeProjectPathKey(targetPath) {
  const raw = String(targetPath || "").trim();
  if (!raw) return "";
  let resolved = raw;
  try {
    resolved = existsSync(raw) ? realpathSync.native?.(raw) || realpathSync(raw) : path.resolve(raw);
  } catch {
    resolved = path.resolve(raw);
  }
  const clean = resolved.replaceAll("\\", "/").replace(/\/+$/, "");
  return PLATFORM === "win32" ? clean.toLowerCase() : clean;
}

/**
 * Convert a file:// URI (including percent-encoded Windows drive colons like file:///c%3A/...)
 * into a local filesystem path.
 */
export function decodeFileUriToPath(uriOrPath) {
  const raw = String(uriOrPath || "").trim();
  if (!raw) return "";
  if (!/^file:\/\//i.test(raw)) return raw;
  try {
    const normalized = raw.replace(/^(file:\/\/\/[a-z])%3A/i, "$1:");
    return fileURLToPath(normalized);
  } catch {
    try {
      const stripped = decodeURIComponent(raw.replace(/^file:\/\/\//i, ""));
      if (/^[a-z]:/i.test(stripped)) return stripped.replaceAll("/", path.sep);
      return `/${stripped}`;
    } catch {
      return "";
    }
  }
}

/**
 * Convert an absolute directory path into the percent-encoded file URI format
 * stored by Antigravity workspaceUris (e.g. file:///c%3A/Users/...).
 */
export function toAntigravityWorkspaceUri(dirPath) {
  const abs = path.resolve(String(dirPath || "").trim());
  const fwd = abs.replaceAll("\\", "/");
  if (/^[a-zA-Z]:/.test(fwd)) {
    const drive = fwd[0].toLowerCase();
    const rest = fwd
      .slice(2)
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `file:///${drive}%3A${rest.startsWith("/") ? "" : "/"}${rest}`;
  }
  return pathToFileURL(abs).toString();
}

/**
 * Convert an absolute directory path into a standard file:// URI (lowercase drive on Windows).
 */
export function toStandardFileUri(dirPath) {
  const abs = path.resolve(String(dirPath || "").trim());
  const urlStr = pathToFileURL(abs).toString();
  return urlStr.replace(/^(file:\/\/\/)([A-Z]):/, (_, p, d) => `${p}${d.toLowerCase()}:`);
}

/**
 * Resolve lightweight Git repository metadata (gitRoot, branch, originUrl, computedName)
 * by inspecting .git metadata directly without spawning child processes.
 */
export function resolveGitWorkspaceInfo(dirPath) {
  if (!dirPath) return null;
  let cur;
  try {
    cur = path.resolve(dirPath);
    if (!existsSync(cur)) return null;
  } catch {
    return null;
  }

  let gitRoot = "";
  let gitDir = "";
  let probe = cur;
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(probe, ".git");
    if (existsSync(candidate)) {
      gitRoot = probe;
      try {
        const st = statSync(candidate);
        if (st.isDirectory()) {
          gitDir = candidate;
        } else if (st.isFile()) {
          const ptr = readFileSync(candidate, "utf8").match(/gitdir:\s*(.+)/i);
          if (ptr) {
            gitDir = path.resolve(probe, ptr[1].trim());
          }
        }
      } catch {}
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  if (!gitRoot) return null;

  let branchName = "";
  let gitOriginUrl = "";
  let computedName = path.basename(gitRoot);
  try {
    if (gitDir) {
      const headFile = path.join(gitDir, "HEAD");
      if (existsSync(headFile)) {
        const head = readFileSync(headFile, "utf8").trim();
        const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
        branchName = refMatch ? refMatch[1].trim() : head.slice(0, 12);
      }
      const cfgFile = path.join(gitDir, "config");
      if (existsSync(cfgFile)) {
        const cfg = readFileSync(cfgFile, "utf8");
        const originMatch = cfg.match(/\[remote\s+"origin"\][^\[]*?url\s*=\s*(.+)/i);
        if (originMatch) {
          gitOriginUrl = originMatch[1].trim();
          const slugMatch = gitOriginUrl.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
          if (slugMatch) computedName = slugMatch[1];
        }
      }
    }
  } catch {}

  return {
    gitRoot,
    gitRootUri: toStandardFileUri(gitRoot),
    branchName,
    gitOriginUrl,
    computedName,
  };
}

function safeStatDir(dirPath) {
  try {
    const st = statSync(dirPath);
    return st.isDirectory() ? st : null;
  } catch {
    return null;
  }
}

function resolveExistingDirectory(rawPath) {
  const raw = String(rawPath || "").trim();
  if (!raw) return "";
  try {
    const abs = path.resolve(raw);
    const st = safeStatDir(abs);
    if (!st) return "";
    return realpathSync.native?.(abs) || realpathSync(abs);
  } catch {
    return "";
  }
}

function resolveAppConfigBase(appName, { homeDir = os.homedir(), env = process.env } = {}) {
  if (PLATFORM === "win32") {
    return path.join(env.APPDATA || path.join(homeDir, "AppData", "Roaming"), appName);
  }
  if (PLATFORM === "darwin") {
    return path.join(homeDir, "Library", "Application Support", appName);
  }
  return path.join(env.XDG_CONFIG_HOME || path.join(homeDir, ".config"), appName.toLowerCase());
}

function readAntigravityProjectEntries(homeDir) {
  const dbPath = path.join(homeDir, ".gemini", "antigravity", "conversation_summaries.db");
  const rowsOut = [];
  const sqlite = getSqliteSync();
  if (!sqlite?.DatabaseSync || !existsSync(dbPath)) return rowsOut;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries WHERE workspace_uris IS NOT NULL AND workspace_uris != '' AND workspace_uris != '[]' ORDER BY last_modified_time DESC LIMIT 200"
      )
      .all();
    for (const row of rows) {
      let uris = [];
      try {
        uris = JSON.parse(String(row.workspace_uris || "[]"));
      } catch {}
      if (!Array.isArray(uris)) continue;
      const ts = Date.parse(String(row.last_modified_time || "")) || 0;
      for (const uri of uris) {
        const fsPath = decodeFileUriToPath(uri);
        if (fsPath) {
          rowsOut.push({
            conversationId: String(row.conversation_id || "").trim(),
            uri: String(uri),
            path: fsPath,
            updatedAtMs: ts,
          });
        }
      }
    }
  } catch {
    // Ignore transient lock or missing schema.
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
  return rowsOut;
}

/**
 * Read a map of Antigravity conversationId -> { cwd, projectName, workspaceUris } from conversation_summaries.db.
 */
export function readAntigravityWorkspaceMap(homeDir = os.homedir()) {
  const map = new Map();
  for (const item of readAntigravityProjectEntries(homeDir)) {
    if (!item.conversationId || map.has(item.conversationId)) continue;
    const cwd = resolveExistingDirectory(item.path) || item.path;
    map.set(item.conversationId, {
      cwd,
      projectName: cwd ? path.basename(cwd) : "",
      workspaceUris: [item.uri],
    });
  }
  return map;
}

/**
 * Read ZCode session workspace/project mappings from tasks-index.sqlite (read-only).
 */
export function readZCodeProjectIndexMap(homeDir = os.homedir()) {
  const map = new Map();
  const dbPath = path.join(homeDir, ".zcode", "v2", "tasks-index.sqlite");
  const sqlite = getSqliteSync();
  if (!sqlite?.DatabaseSync || !existsSync(dbPath)) return map;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT task_id, workspace_path, root_path, title, updated_at FROM tasks WHERE deleted = 0 ORDER BY updated_at DESC LIMIT 300"
      )
      .all();
    for (const row of rows) {
      const sid = String(row.task_id || "").trim();
      if (!sid) continue;
      const ws = String(row.workspace_path || row.root_path || "").trim();
      if (!ws || /[\\/]draft-[a-f0-9-]+$/i.test(ws)) continue;
      map.set(sid, {
        cwd: ws,
        title: String(row.title || "").trim(),
        updatedAtMs: Number(row.updated_at) || 0,
      });
    }
  } catch {
    // Optional ZCode index.
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
  return map;
}

function readCodexProjectEntries(homeDir) {
  const entries = [];
  const statePath = path.join(homeDir, ".codex", ".codex-global-state.json");
  if (existsSync(statePath)) {
    try {
      const raw = JSON.parse(readFileSync(statePath, "utf8"));
      const localProjects = raw["local-projects"];
      if (localProjects && typeof localProjects === "object") {
        for (const item of Object.values(localProjects)) {
          const roots = Array.isArray(item?.rootPaths) ? item.rootPaths : [];
          const ts = Number(item?.updatedAt || item?.createdAt || 0);
          for (const rootPath of roots) {
            if (typeof rootPath === "string" && rootPath.trim()) {
              entries.push({ path: rootPath.trim(), updatedAtMs: ts, isSession: false });
            }
          }
        }
      }
      for (const listKey of ["electron-saved-workspace-roots", "active-workspace-roots"]) {
        if (Array.isArray(raw[listKey])) {
          for (const p of raw[listKey]) {
            if (typeof p === "string" && p.trim()) {
              entries.push({ path: p.trim(), updatedAtMs: 0, isSession: false });
            }
          }
        }
      }
    } catch {}
  }

  const configPath = path.join(homeDir, ".codex", "config.toml");
  if (existsSync(configPath)) {
    try {
      const text = readFileSync(configPath, "utf8");
      for (const match of text.matchAll(/^\[projects\.(?:"([^"]+)"|'([^']+)')\]/gm)) {
        const p = (match[1] || match[2] || "").replace(/\\\\/g, "\\").trim();
        if (p) entries.push({ path: p, updatedAtMs: 0, isSession: false });
      }
    } catch {}
  }
  return entries;
}

function readClaudeProjectEntries(homeDir) {
  const entries = [];
  const claudeJson = path.join(homeDir, ".claude.json");
  if (existsSync(claudeJson)) {
    try {
      const raw = JSON.parse(readFileSync(claudeJson, "utf8"));
      if (raw?.projects && typeof raw.projects === "object") {
        for (const p of Object.keys(raw.projects)) {
          if (p.trim()) entries.push({ path: p.trim(), updatedAtMs: 0, isSession: false });
        }
      }
    } catch {}
  }

  const projectsDir = path.join(homeDir, ".claude", "projects");
  if (existsSync(projectsDir)) {
    try {
      for (const projDirName of readdirSync(projectsDir)) {
        const fullProj = path.join(projectsDir, projDirName);
        if (!safeStatDir(fullProj)) continue;
        const jsonlFiles = readdirSync(fullProj).filter((f) => f.endsWith(".jsonl")).slice(0, 3);
        for (const jf of jsonlFiles) {
          const fullFile = path.join(fullProj, jf);
          try {
            const st = statSync(fullFile);
            const firstLine = readFileSync(fullFile, "utf8").split(/\r?\n/, 1)[0];
            if (!firstLine) continue;
            const parsed = JSON.parse(firstLine);
            if (parsed?.cwd) {
              entries.push({ path: String(parsed.cwd), updatedAtMs: st.mtimeMs, isSession: true });
            }
          } catch {}
        }
      }
    } catch {}
  }
  return entries;
}

function readDshProjectEntries(homeDir) {
  const entries = [];
  const wsPath = path.join(homeDir, ".dsh", "storages", "workspace.json");
  if (existsSync(wsPath)) {
    try {
      const data = JSON.parse(readFileSync(wsPath, "utf8"));
      const workspaces = data?.tables?.workspaces;
      if (workspaces && typeof workspaces === "object") {
        for (const ws of Object.values(workspaces)) {
          if (!ws?.path) continue;
          const sids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
          entries.push({
            path: String(ws.path),
            updatedAtMs: 0,
            isSession: false,
            sessionCountHint: sids.length,
          });
        }
      }
    } catch {}
  }
  return entries;
}

function readWorkBuddyProjectEntries(homeDir) {
  const entries = [];
  const dbPath = path.join(homeDir, ".workbuddy", "workbuddy.db");
  const sqlite = getSqliteSync();
  if (!sqlite?.DatabaseSync || !existsSync(dbPath)) return entries;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    for (const row of db.prepare("SELECT path, last_opened_at FROM workspaces LIMIT 100").all()) {
      if (row.path) {
        entries.push({ path: String(row.path), updatedAtMs: Number(row.last_opened_at) || 0, isSession: false });
      }
    }
    for (const row of db
      .prepare("SELECT cwd, updated_at FROM sessions WHERE deleted_at IS NULL AND cwd != '' ORDER BY updated_at DESC LIMIT 100")
      .all()) {
      if (row.cwd) {
        entries.push({ path: String(row.cwd), updatedAtMs: Number(row.updated_at) || 0, isSession: true });
      }
    }
  } catch {
    // Ignore optional schema mismatch.
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
  return entries;
}

function readOpenCodeProjectEntries(homeDir) {
  const entries = [];
  const sessRoot = path.join(homeDir, ".local", "share", "opencode", "storage", "session");
  if (existsSync(sessRoot)) {
    try {
      for (const projSlug of readdirSync(sessRoot)) {
        const projDir = path.join(sessRoot, projSlug);
        if (!safeStatDir(projDir)) continue;
        for (const f of readdirSync(projDir)) {
          if (!f.endsWith(".json")) continue;
          try {
            const data = JSON.parse(readFileSync(path.join(projDir, f), "utf8"));
            if (data?.directory) {
              entries.push({
                path: String(data.directory),
                updatedAtMs: Number(data.time?.updated || data.time?.created || 0),
                isSession: true,
              });
            }
          } catch {}
        }
      }
    } catch {}
  }
  return entries;
}

function readGeminiProjectEntries(homeDir) {
  const entries = [];
  const tmpRoot = path.join(homeDir, ".gemini", "tmp");
  if (!existsSync(tmpRoot)) return entries;
  try {
    for (const sub of readdirSync(tmpRoot)) {
      const subDir = path.join(tmpRoot, sub);
      if (!safeStatDir(subDir)) continue;
      const rootFile = path.join(subDir, ".project_root");
      if (existsSync(rootFile)) {
        try {
          const p = readFileSync(rootFile, "utf8").trim();
          const st = statSync(rootFile);
          if (p) entries.push({ path: p, updatedAtMs: st.mtimeMs, isSession: false });
        } catch {}
      }
    }
  } catch {}
  return entries;
}

function readIdeWorkspaceStorageEntries(appName, { homeDir = os.homedir(), env = process.env } = {}) {
  const entries = [];
  const baseDir = resolveAppConfigBase(appName, { homeDir, env });
  const wsStorage = path.join(baseDir, "User", "workspaceStorage");
  if (!existsSync(wsStorage)) return entries;
  try {
    for (const id of readdirSync(wsStorage)) {
      const wf = path.join(wsStorage, id, "workspace.json");
      if (!existsSync(wf)) continue;
      try {
        const st = statSync(wf);
        const obj = JSON.parse(readFileSync(wf, "utf8"));
        const rawUri = obj?.folder || obj?.workspace || "";
        const decoded = decodeFileUriToPath(rawUri);
        if (decoded) {
          entries.push({ path: decoded, updatedAtMs: st.mtimeMs, isSession: false });
        }
      } catch {}
    }
  } catch {}
  return entries;
}

/**
 * Discover and deduplicate workspace/project directories across all 10 engines and allowedRoots.
 */
export function discoverAgentProjects({
  homeDir = os.homedir(),
  env = process.env,
  allowedRoots = [],
  sessions = [],
  includeNonGitRootChildren = false,
} = {}) {
  const byKey = new Map();
  const normalizedAllowedRoots = (Array.isArray(allowedRoots) ? allowedRoots : [])
    .map((r) => resolveExistingDirectory(r) || (r ? path.resolve(r) : ""))
    .filter(Boolean);

  const isInsideAllowed = (dirPath) => {
    if (normalizedAllowedRoots.length === 0) return true;
    const key = normalizeProjectPathKey(dirPath);
    return normalizedAllowedRoots.some((root) => {
      const rk = normalizeProjectPathKey(root);
      return key === rk || key.startsWith(`${rk}/`);
    });
  };

  const addRecord = (rawPath, { engine = "", source = "", updatedAtMs = 0, sessionCountDelta = 0 } = {}) => {
    const resolved = resolveExistingDirectory(rawPath);
    if (!resolved) return;
    if (/[\\/](?:draft-[a-f0-9-]+|AppData[\\/]Local[\\/]Temp|default-workspace)$/i.test(resolved)) {
      return;
    }
    const key = normalizeProjectPathKey(resolved);
    if (!key) return;

    let rec = byKey.get(key);
    if (!rec) {
      rec = {
        id: key,
        name: path.basename(resolved) || resolved,
        path: resolved,
        engines: new Set(),
        sources: new Set(),
        sessionCount: 0,
        lastActiveMs: 0,
        inAllowedRoots: isInsideAllowed(resolved),
      };
      byKey.set(key, rec);
    }
    if (engine) rec.engines.add(engine);
    if (source) rec.sources.add(source);
    if (sessionCountDelta > 0) rec.sessionCount += sessionCountDelta;
    if (updatedAtMs > rec.lastActiveMs) rec.lastActiveMs = updatedAtMs;
  };

  for (const item of readAntigravityProjectEntries(homeDir)) {
    addRecord(item.path, { engine: "antigravity", source: "antigravity_db", updatedAtMs: item.updatedAtMs, sessionCountDelta: 1 });
  }
  for (const item of readCodexProjectEntries(homeDir)) {
    addRecord(item.path, { engine: "codex", source: "codex_state", updatedAtMs: item.updatedAtMs });
  }
  for (const item of readClaudeProjectEntries(homeDir)) {
    addRecord(item.path, {
      engine: "claude",
      source: item.isSession ? "claude_session" : "claude_json",
      updatedAtMs: item.updatedAtMs,
      sessionCountDelta: item.isSession ? 1 : 0,
    });
  }
  for (const item of readDshProjectEntries(homeDir)) {
    addRecord(item.path, {
      engine: "dsh",
      source: "dsh_workspace",
      updatedAtMs: item.updatedAtMs,
      sessionCountDelta: item.sessionCountHint || 0,
    });
  }
  for (const [sid, info] of readZCodeProjectIndexMap(homeDir).entries()) {
    if (sid) {
      addRecord(info.cwd, { engine: "zcode", source: "zcode_sqlite", updatedAtMs: info.updatedAtMs, sessionCountDelta: 1 });
    }
  }
  for (const item of readWorkBuddyProjectEntries(homeDir)) {
    addRecord(item.path, {
      engine: "workbuddy",
      source: "workbuddy_db",
      updatedAtMs: item.updatedAtMs,
      sessionCountDelta: item.isSession ? 1 : 0,
    });
  }
  for (const item of readOpenCodeProjectEntries(homeDir)) {
    addRecord(item.path, { engine: "opencode", source: "opencode_session", updatedAtMs: item.updatedAtMs, sessionCountDelta: 1 });
  }
  for (const item of readGeminiProjectEntries(homeDir)) {
    addRecord(item.path, { engine: "gemini", source: "gemini_tmp", updatedAtMs: item.updatedAtMs });
  }
  for (const item of readIdeWorkspaceStorageEntries("Cursor", { homeDir, env })) {
    addRecord(item.path, { engine: "cursor", source: "cursor_workspace", updatedAtMs: item.updatedAtMs });
  }
  for (const item of readIdeWorkspaceStorageEntries("Windsurf", { homeDir, env })) {
    addRecord(item.path, { engine: "windsurf", source: "windsurf_workspace", updatedAtMs: item.updatedAtMs });
  }

  for (const s of Array.isArray(sessions) ? sessions : []) {
    if (s?.cwd) {
      addRecord(s.cwd, {
        engine: s.engine || "",
        source: "discovered_session",
        updatedAtMs: Date.parse(s.updatedAt || 0) || 0,
        sessionCountDelta: 1,
      });
    }
  }

  for (const root of normalizedAllowedRoots) {
    addRecord(root, { source: "allowed_root" });
    try {
      for (const child of readdirSync(root, { withFileTypes: true })) {
        if (!child.isDirectory() || child.name.startsWith(".") || child.name === "node_modules") continue;
        const childPath = path.join(root, child.name);
        if (includeNonGitRootChildren || existsSync(path.join(childPath, ".git"))) {
          addRecord(childPath, { source: "allowed_root_repo" });
        }
      }
    } catch {}
  }

  return Array.from(byKey.values())
    .map((rec) => {
      const git = resolveGitWorkspaceInfo(rec.path);
      return {
        name: rec.name,
        path: rec.path,
        engines: Array.from(rec.engines).sort(),
        sources: Array.from(rec.sources).sort(),
        sessionCount: rec.sessionCount,
        inAllowedRoots: rec.inAllowedRoots,
        ...(git ? { branch: git.branchName, gitRoot: git.gitRoot, originUrl: git.gitOriginUrl || undefined } : {}),
        ...(rec.lastActiveMs ? { lastActiveAt: new Date(rec.lastActiveMs).toISOString() } : {}),
      };
    })
    .sort((a, b) => {
      if (a.inAllowedRoots !== b.inAllowedRoots) return a.inAllowedRoots ? -1 : 1;
      if (b.sessionCount !== a.sessionCount) return b.sessionCount - a.sessionCount;
      const ta = Date.parse(a.lastActiveAt || 0) || 0;
      const tb = Date.parse(b.lastActiveAt || 0) || 0;
      if (tb !== ta) return tb - ta;
      return a.name.localeCompare(b.name);
    });
}

/**
 * Resolve a user-provided project name or path into an allowed directory via resolveAllowedCwd.
 */
export async function resolveProjectTarget({
  project = "",
  cwd = "",
  homeDir = os.homedir(),
  env = process.env,
  allowedRoots = [],
  resolveAllowedCwd,
  sessions = [],
} = {}) {
  const validateDir = async (candidate) => {
    if (typeof resolveAllowedCwd === "function") {
      return await resolveAllowedCwd(candidate);
    }
    return path.resolve(candidate);
  };

  const cleanProject = String(project || "").trim();
  const cleanCwd = String(cwd || "").trim();

  if (!cleanProject) {
    const resolvedCwd = await validateDir(cleanCwd || undefined);
    const git = resolveGitWorkspaceInfo(resolvedCwd);
    return {
      cwd: resolvedCwd,
      projectName: resolvedCwd ? path.basename(resolvedCwd) : "",
      git,
      matchedBy: cleanCwd ? "cwd" : "default",
    };
  }

  // 1. Explicit path input (contains separator, drive letter, or '.' relative prefix)
  const looksLikePath = /[\\/]/.test(cleanProject) || /^[a-zA-Z]:/.test(cleanProject) || cleanProject.startsWith(".");
  if (looksLikePath) {
    const resolved = await validateDir(cleanProject);
    const git = resolveGitWorkspaceInfo(resolved);
    return {
      cwd: resolved,
      projectName: path.basename(resolved) || resolved,
      git,
      matchedBy: "path",
    };
  }

  // 2. Short name matching: discovered projects + direct children under allowedRoots
  const queryLower = cleanProject.toLowerCase();
  const discovered = discoverAgentProjects({
    homeDir,
    env,
    allowedRoots,
    sessions,
    includeNonGitRootChildren: true,
  });

  const exactInAllowed = discovered.filter((p) => p.inAllowedRoots && p.name.toLowerCase() === queryLower);
  const exactAny = discovered.filter((p) => p.name.toLowerCase() === queryLower);
  const partialInAllowed = discovered.filter(
    (p) => p.inAllowedRoots && (p.name.toLowerCase().includes(queryLower) || p.path.toLowerCase().endsWith(`/${queryLower}`))
  );

  const candidates = exactInAllowed.length > 0 ? exactInAllowed : exactAny.length > 0 ? exactAny : partialInAllowed;

  if (candidates.length === 0) {
    const allowedSample = discovered
      .filter((p) => p.inAllowedRoots)
      .slice(0, 8)
      .map((p) => p.name)
      .join(", ");
    throw new Error(
      `Project '${cleanProject}' was not found under allowed roots.${allowedSample ? ` Known projects: ${allowedSample}` : ""}`
    );
  }

  const chosen = candidates[0];
  const validatedPath = await validateDir(chosen.path);
  const git = resolveGitWorkspaceInfo(validatedPath);
  return {
    cwd: validatedPath,
    projectName: chosen.name || path.basename(validatedPath),
    git,
    matchedBy: exactInAllowed.length > 0 ? "exact_name" : exactAny.length > 0 ? "discovered_name" : "partial_name",
  };
}

function atomicWriteJsonFile(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, filePath);
}

/**
 * Safely register a project directory in ~/.codex/.codex-global-state.json if not already listed.
 */
export function ensureCodexProjectRegistered(projectDir, homeDir = os.homedir()) {
  const resolved = resolveExistingDirectory(projectDir) || (projectDir ? path.resolve(projectDir) : "");
  if (!resolved) return { updated: false, reason: "empty_path" };
  const statePath = path.join(homeDir, ".codex", ".codex-global-state.json");
  if (!existsSync(statePath)) return { updated: false, reason: "state_missing" };
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf8"));
    if (!raw || typeof raw !== "object") return { updated: false, reason: "invalid_state" };
    const targetKey = normalizeProjectPathKey(resolved);
    let dirty = false;

    const localProjects = raw["local-projects"] && typeof raw["local-projects"] === "object" ? raw["local-projects"] : {};
    let existingId = "";
    for (const [id, entry] of Object.entries(localProjects)) {
      const roots = Array.isArray(entry?.rootPaths) ? entry.rootPaths : [];
      if (roots.some((r) => normalizeProjectPathKey(r) === targetKey)) {
        existingId = id;
        break;
      }
    }
    if (!existingId && raw["local-projects"] && typeof raw["local-projects"] === "object") {
      existingId = randomUUID();
      const now = Date.now();
      raw["local-projects"][existingId] = {
        id: existingId,
        name: path.basename(resolved),
        rootPaths: [resolved],
        createdAt: now,
        updatedAt: now,
      };
      if (Array.isArray(raw["project-order"]) && !raw["project-order"].includes(existingId)) {
        raw["project-order"].push(existingId);
      }
      dirty = true;
    }

    if (Array.isArray(raw["electron-saved-workspace-roots"])) {
      const hasRoot = raw["electron-saved-workspace-roots"].some((r) => normalizeProjectPathKey(r) === targetKey);
      if (!hasRoot) {
        raw["electron-saved-workspace-roots"].push(resolved);
        dirty = true;
      }
    }

    if (dirty) {
      atomicWriteJsonFile(statePath, raw);
      return { updated: true, projectId: existingId, path: resolved };
    }
    return { updated: false, alreadyPresent: true, projectId: existingId, path: resolved };
  } catch {
    return { updated: false, reason: "read_or_write_error" };
  }
}

/**
 * Safely register a minimal project entry in ~/.claude.json if ~/.claude.json exists and lacks the path.
 */
export function ensureClaudeProjectRegistered(projectDir, homeDir = os.homedir()) {
  const resolved = resolveExistingDirectory(projectDir) || (projectDir ? path.resolve(projectDir) : "");
  if (!resolved) return { updated: false, reason: "empty_path" };
  const cfgPath = path.join(homeDir, ".claude.json");
  if (!existsSync(cfgPath)) return { updated: false, reason: "config_missing" };
  try {
    const raw = JSON.parse(readFileSync(cfgPath, "utf8"));
    if (!raw || typeof raw !== "object") return { updated: false, reason: "invalid_config" };
    const projects = raw.projects && typeof raw.projects === "object" ? raw.projects : {};
    const targetKey = normalizeProjectPathKey(resolved);
    for (const existingPath of Object.keys(projects)) {
      if (normalizeProjectPathKey(existingPath) === targetKey) {
        return { updated: false, alreadyPresent: true, key: existingPath };
      }
    }
    const claudeKey = resolved.replaceAll("\\", "/");
    raw.projects = {
      ...projects,
      [claudeKey]: {
        allowedTools: [],
        mcpContextUris: [],
        mcpServers: {},
        hasTrustDialogAccepted: true,
      },
    };
    atomicWriteJsonFile(cfgPath, raw);
    return { updated: true, key: claudeKey };
  } catch {
    return { updated: false, reason: "read_or_write_error" };
  }
}

/**
 * Find an existing DSH workspaceId matching projectDir using normalized path comparisons.
 */
export function findMatchingDshWorkspaceId(projectDir, { dshHome = path.join(os.homedir(), ".dsh"), remoteWorkspaces = [] } = {}) {
  const targetKey = normalizeProjectPathKey(projectDir);
  if (!targetKey) return "";

  for (const ws of Array.isArray(remoteWorkspaces) ? remoteWorkspaces : []) {
    const wsPath = ws?.path || ws?.cwd || ws?.directory || "";
    const wsId = String(ws?.workspaceId || ws?.id || "").trim();
    if (wsId && wsPath && normalizeProjectPathKey(wsPath) === targetKey) {
      return wsId;
    }
  }

  const wsFile = path.join(dshHome, "storages", "workspace.json");
  if (existsSync(wsFile)) {
    try {
      const data = JSON.parse(readFileSync(wsFile, "utf8"));
      const workspaces = data?.tables?.workspaces;
      if (workspaces && typeof workspaces === "object") {
        for (const [id, ws] of Object.entries(workspaces)) {
          if (ws?.path && normalizeProjectPathKey(ws.path) === targetKey) {
            return id;
          }
        }
      }
    } catch {}
  }
  return "";
}
