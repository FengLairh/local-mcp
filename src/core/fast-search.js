import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isPathInside } from "./config.js";
import { probeSystemEverythingIpc, querySystemEverythingIpc } from "./everything-ipc.js";

const execFileAsync = promisify(execFile);

export const EVERYTHING_VERSION = "1.4.1.1032";
export const EVERYTHING_EMBEDDED_INSTANCE = "LocalMCPIndex";
export const EVERYTHING_DEFAULT_PORT = 22083;

export const EVERYTHING_ASSETS = {
  x64: {
    url: "https://www.voidtools.com/Everything-1.4.1.1032.x64.zip",
    zipSha256: "698df475ec44e638f66f1b6a32d28fea613cec78d3b6310e6abe53431eeb940c",
    exeSha256: "f191f756996a14a11e5445fa7103d302efd510cf2fbf920e6c0c8ed51d512e36",
    archiveEntry: "Everything.exe",
  },
  arm64: {
    url: "https://www.voidtools.com/Everything-1.4.1.1032.ARM64.zip",
    zipSha256: "23dca1a64574bf30c9988bbaf5f1d201a0ec7ee9a15e12270ae92a52183cccc8",
    exeSha256: "",
    archiveEntry: "EverythingARM64.exe",
  },
};

export const EVERYTHING_LICENSE_TEXT = `Everything ${EVERYTHING_VERSION}

Copyright (c) 2026 voidtools

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

Perl-Compatible Regular Expressions
Copyright (c) 1997-2012 University of Cambridge (BSD 3-Clause License)
`;

let provisionPromise = null;
let serviceCheckCache = { checkedAt: 0, running: false };
let posixToolCache = null;

function sha256FileSync(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex").toLowerCase();
}

function isSubPath(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  if (process.platform === "win32") {
    const r = path.resolve(rootDir).toLowerCase();
    const t = path.resolve(targetPath).toLowerCase();
    return t === r || t.startsWith(r.endsWith("\\") ? r : `${r}\\`);
  }
  return isPathInside(rootDir, targetPath);
}

function relativeSubPath(rootDir, targetPath) {
  if (process.platform === "win32") {
    const r = path.resolve(rootDir);
    const t = path.resolve(targetPath);
    if (t.toLowerCase() === r.toLowerCase()) return "";
    const prefixLen = r.endsWith("\\") ? r.length : r.length + 1;
    if (t.toLowerCase().startsWith((r.endsWith("\\") ? r : `${r}\\`).toLowerCase())) {
      return t.slice(prefixLen).replaceAll("\\", "/");
    }
  }
  return path.relative(rootDir, targetPath).replaceAll("\\", "/");
}

function isTempPath(targetPath) {
  try {
    const tmp = os.tmpdir();
    if (tmp && isSubPath(tmp, targetPath)) return true;
  } catch {}
  if (process.platform === "darwin") {
    const norm = String(targetPath || "");
    if (norm.startsWith("/tmp/") || norm.startsWith("/private/tmp/") || norm.startsWith("/private/var/folders/") || norm.startsWith("/var/folders/")) {
      return true;
    }
  }
  return false;
}

function hasHiddenOrSkippedSegment(relPath, skipDirs) {
  const parts = relPath.split("/");
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg) continue;
    if (seg.startsWith(".")) return true;
    if (i < parts.length - 1 && skipDirs.has(seg)) return true;
  }
  return false;
}

function readIniMap(iniPath) {
  const map = new Map();
  if (!iniPath || !existsSync(iniPath)) return map;
  try {
    const text = readFileSync(iniPath, "utf8").replace(/^\uFEFF/, "");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith(";") || line.startsWith("[")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      map.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
    }
  } catch {}
  return map;
}

function discoverLocalEverythingHttpUrl() {
  const explicit = String(process.env.EVERYTHING_HTTP_URL || "").trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "http:" && ["127.0.0.1", "localhost", "::1"].includes(parsed.hostname)) {
        return `${parsed.origin}/`;
      }
    } catch {}
  }

  const candidates = [];
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything.ini"));
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything-1.5a.ini"));
  }
  if (process.env.ProgramFiles) {
    candidates.push(path.join(process.env.ProgramFiles, "Everything", "Everything.ini"));
    candidates.push(path.join(process.env.ProgramFiles, "Everything 1.5a", "Everything-1.5a.ini"));
  }
  if (process.env["ProgramFiles(x86)"]) {
    candidates.push(path.join(process.env["ProgramFiles(x86)"], "Everything", "Everything.ini"));
  }

  for (const iniPath of candidates) {
    const values = readIniMap(iniPath);
    if (values.get("http_server_enabled") !== "1") continue;
    const port = Number(values.get("http_server_port") || "80");
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return `http://127.0.0.1:${port}/`;
    }
  }
  return "";
}

async function fetchJsonWithTimeout(url, timeoutMs = 1500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeEverythingHttp(baseUrl, timeoutMs = 900) {
  const data = await fetchJsonWithTimeout(`${baseUrl}?search=&offset=0&count=1&json=1`, timeoutMs);
  if (!data || typeof data !== "object") return { alive: false, total: 0 };
  return { alive: true, total: Number(data.totalResults) || 0 };
}

function isEverythingServiceRunning() {
  if (process.platform !== "win32") return false;
  const now = Date.now();
  if (now - serviceCheckCache.checkedAt < 60000) {
    return serviceCheckCache.running;
  }
  let running = false;
  try {
    const out = execFileSync("sc.exe", ["query", "Everything"], {
      encoding: "utf8",
      timeout: 2500,
      windowsHide: true,
    });
    running = /RUNNING/i.test(out);
  } catch {
    running = false;
  }
  serviceCheckCache = { checkedAt: now, running };
  return running;
}

export function resolveBundledEverythingExe(artifactDir = "") {
  if (process.platform !== "win32") return "";
  const explicit = String(process.env.LOCAL_MCP_EVERYTHING_BIN || "").trim();
  if (explicit && existsSync(explicit)) return explicit;

  const binDir = String(process.env.LOCAL_MCP_BIN_DIR || "").trim();
  const execResourcesBin = path.join(path.dirname(process.execPath), "resources", "bin", "Everything.exe");
  const managedBin = artifactDir ? path.join(artifactDir, "bin", "Everything.exe") : "";

  for (const candidate of [
    binDir ? path.join(binDir, "Everything.exe") : "",
    execResourcesBin,
    managedBin,
  ]) {
    if (!candidate || !existsSync(candidate)) continue;
    try {
      if (statSync(candidate).size > 200 * 1024) return candidate;
    } catch {}
  }
  return "";
}

export async function ensureManagedEverythingBinary(artifactDir) {
  if (process.platform !== "win32" || !artifactDir) return "";
  const existing = resolveBundledEverythingExe(artifactDir);
  if (existing) return existing;
  if (process.env.LOCAL_MCP_NO_AUTO_DOWNLOAD === "1") return "";

  if (provisionPromise) return provisionPromise;
  provisionPromise = (async () => {
    const archKey = process.arch === "arm64" ? "arm64" : "x64";
    const asset = EVERYTHING_ASSETS[archKey];
    const destDir = path.join(artifactDir, "bin");
    const destExe = path.join(destDir, "Everything.exe");
    const tmpDir = path.join(destDir, `_everything_dl_${process.pid}_${Date.now()}`);
    const zipPath = path.join(tmpDir, "everything.zip");

    mkdirSync(tmpDir, { recursive: true });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(asset.url, { redirect: "follow", signal: controller.signal });
      if (!response.ok) return "";
      const buf = Buffer.from(await response.arrayBuffer());
      const zipHash = createHash("sha256").update(buf).digest("hex").toLowerCase();
      if (asset.zipSha256 && zipHash !== asset.zipSha256) {
        return "";
      }
      writeFileSync(zipPath, buf);
      execFileSync("tar.exe", ["-xf", zipPath, "-C", tmpDir], {
        timeout: 15000,
        windowsHide: true,
      });
      const extracted = path.join(tmpDir, asset.archiveEntry);
      if (!existsSync(extracted)) return "";
      if (asset.exeSha256 && sha256FileSync(extracted) !== asset.exeSha256) {
        return "";
      }
      mkdirSync(destDir, { recursive: true });
      copyFileSync(extracted, destExe);
      writeFileSync(path.join(destDir, "everything-LICENSE.txt"), EVERYTHING_LICENSE_TEXT, "utf8");
      return destExe;
    } catch {
      return "";
    } finally {
      clearTimeout(timer);
      try {
        rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
      provisionPromise = null;
    }
  })();

  return provisionPromise;
}

function computeEmbeddedFolderScopes(allowedRoots = []) {
  const systemDrive = String(process.env.SystemDrive || "C:").toUpperCase();
  const systemRootNorm = `${systemDrive}\\`;
  const scopes = new Set();
  const home = os.homedir();
  if (home && existsSync(home)) scopes.add(path.resolve(home));

  for (const raw of allowedRoots) {
    if (!raw || !existsSync(raw)) continue;
    const resolved = path.resolve(raw);
    if (resolved.toUpperCase() === systemRootNorm) continue;
    scopes.add(resolved);
  }

  const sorted = Array.from(scopes).sort((a, b) => a.length - b.length);
  const deduped = [];
  for (const candidate of sorted) {
    if (deduped.some((parent) => isPathInside(parent, candidate))) continue;
    deduped.push(candidate);
  }
  return deduped;
}

function findSeedEverythingDb() {
  const candidates = [];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, "Everything", "Everything.db"));
  }
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, "Everything", "Everything.db"));
  }
  for (const p of candidates) {
    try {
      if (existsSync(p) && statSync(p).size > 0) return p;
    } catch {}
  }
  return "";
}

function isRootCoveredByEmbedded(rootDir, meta) {
  if (!meta) return false;
  if (meta.serviceRunning) return /^[a-zA-Z]:\\/.test(rootDir);
  if (!Array.isArray(meta.folders) || meta.folders.length === 0) return false;
  return meta.folders.some((folder) => isSubPath(folder, rootDir));
}

function resolvePersistentEverythingDir(artifactDir = "") {
  if (process.env.LOCAL_MCP_EVERYTHING_RUNTIME_DIR) {
    return path.resolve(process.env.LOCAL_MCP_EVERYTHING_RUNTIME_DIR);
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (localAppData) {
    return path.join(localAppData, "local-mcp", "everything");
  }
  return path.join(artifactDir || os.tmpdir(), "everything");
}

async function ensureEmbeddedEverythingServer({ artifactDir, allowedRoots }) {
  if (process.env.LOCAL_MCP_FORCE_FAST_SEARCH !== "1") {
    if (process.env.CI || (artifactDir && isTempPath(artifactDir))) {
      return null;
    }
  }
  const port = Number(process.env.LOCAL_MCP_EVERYTHING_PORT) || EVERYTHING_DEFAULT_PORT;
  const baseUrl = `http://127.0.0.1:${port}/`;
  const serverDir = resolvePersistentEverythingDir(artifactDir);
  const metaPath = path.join(serverDir, "scope-meta.json");

  const readMeta = () => {
    try {
      return existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
    } catch {
      return null;
    }
  };

  const initialProbe = await probeEverythingHttp(baseUrl, 600);
  if (initialProbe.alive && initialProbe.total > 0) {
    return { baseUrl, meta: readMeta() || { serviceRunning: isEverythingServiceRunning(), folders: computeEmbeddedFolderScopes(allowedRoots) } };
  }

  let exePath = resolveBundledEverythingExe(artifactDir);
  if (!exePath) {
    exePath = await ensureManagedEverythingBinary(artifactDir);
  }
  if (!exePath) return null;

  mkdirSync(serverDir, { recursive: true });
  const localExePath = path.join(serverDir, "Everything.exe");
  try {
    if (!existsSync(localExePath) || statSync(localExePath).size !== statSync(exePath).size) {
      copyFileSync(exePath, localExePath);
    }
  } catch {}
  const runExe = existsSync(localExePath) ? localExePath : exePath;

  const serviceRunning = isEverythingServiceRunning();
  const folders = computeEmbeddedFolderScopes(allowedRoots);
  const meta = { serviceRunning, folders, port, updatedAt: new Date().toISOString() };

  if (!initialProbe.alive) {
    writeFileSync(
      path.join(serverDir, "Everything.ini"),
      "[Everything]\napp_data=0\nrun_as_admin=0\nallow_http_server=1\n",
      "utf8"
    );

    const instanceIni = path.join(serverDir, `Everything-${EVERYTHING_EMBEDDED_INSTANCE}.ini`);
    const dbPath = path.join(serverDir, `Everything-${EVERYTHING_EMBEDDED_INSTANCE}.db`);

    const iniLines = [
      "[Everything]",
      "app_data=0",
      "run_as_admin=0",
      "show_tray_icon=0",
      "allow_http_server=1",
      "http_server_enabled=1",
      "http_server_bindings=127.0.0.1",
      `http_server_port=${port}`,
      "http_server_allow_file_download=0",
      "auto_include_fixed_volumes=1",
    ];
    if (!serviceRunning && folders.length > 0) {
      const escaped = folders.map((f) => `"${f.replaceAll("\\", "\\\\")}"`).join(",");
      iniLines.push(`folders=${escaped}`);
    }
    writeFileSync(instanceIni, `${iniLines.join("\n")}\n`, "utf8");
    writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");

    if (!existsSync(dbPath)) {
      const seedDb = findSeedEverythingDb();
      if (seedDb) {
        try {
          copyFileSync(seedDb, dbPath);
        } catch {}
      }
    }

    try {
      // Launch via Start-Process (bInheritHandles=FALSE) so Everything never holds parent Node stdio pipes open
      const launchArgs = [
        "-instance",
        EVERYTHING_EMBEDDED_INSTANCE,
        "-startup",
        "-config",
        instanceIni,
        "-db",
        dbPath,
      ];
      execFileSync(
        "powershell.exe",
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "$argList = $env:__MCP_EV_ARGS | ConvertFrom-Json; Start-Process -FilePath $env:__MCP_EV_EXE -ArgumentList $argList -WorkingDirectory $env:__MCP_EV_DIR -WindowStyle Hidden",
        ],
        {
          timeout: 6000,
          windowsHide: true,
          stdio: "ignore",
          env: {
            ...process.env,
            __MCP_EV_EXE: runExe,
            __MCP_EV_DIR: serverDir,
            __MCP_EV_ARGS: JSON.stringify(launchArgs),
          },
        }
      );
    } catch {
      return null;
    }
  }

  const deadline = Date.now() + 2200;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 220));
    const probe = await probeEverythingHttp(baseUrl, 700);
    if (probe.alive && probe.total > 0) {
      return { baseUrl, meta };
    }
  }
  return null;
}

export function buildEverythingSearchQuery(rootDir, rawPattern) {
  const rootPrefix = rootDir.endsWith("\\") ? rootDir : `${rootDir}\\`;
  const parts = [
    `"${rootPrefix}"`,
    "file:",
    "!\\node_modules\\",
    "!\\.git\\",
    "!\\dist\\",
    "!\\build\\",
    "!\\.next\\",
    "!\\__pycache__\\",
  ];

  const pattern = String(rawPattern || "").replaceAll("\\", "/").trim();
  if (!pattern || pattern === "*" || pattern === "**" || pattern === "**/*") {
    return parts.join(" ");
  }

  if (!/[*?]/.test(pattern)) {
    const clean = pattern.replaceAll('"', "");
    if (clean) parts.push(`path:"${clean}"`);
    return parts.join(" ");
  }

  const baseSeg = pattern.split("/").pop() || "";
  if (baseSeg && baseSeg !== "*" && baseSeg !== "**" && !baseSeg.includes('"')) {
    parts.push(`"${baseSeg}"`);
  }
  return parts.join(" ");
}

async function searchViaEverything({
  rootDir,
  pattern,
  fetchLimit,
  artifactDir,
  allowedRoots,
}) {
  let baseUrl = discoverLocalEverythingHttpUrl();
  let useLocalHttp = false;
  if (baseUrl) {
    const probe = await probeEverythingHttp(baseUrl, 700);
    if (probe.alive && probe.total > 0) {
      useLocalHttp = true;
    } else {
      baseUrl = "";
    }
  }

  if (!useLocalHttp) {
    const ipcQuery = buildEverythingSearchQuery(rootDir, pattern);
    const ipcResult = await querySystemEverythingIpc({
      query: ipcQuery,
      maxResults: fetchLimit,
      baseDir: resolvePersistentEverythingDir(artifactDir),
    });
    if (ipcResult) return ipcResult;

    const embedded = await ensureEmbeddedEverythingServer({ artifactDir, allowedRoots });
    if (!embedded) return null;
    if (!isRootCoveredByEmbedded(rootDir, embedded.meta)) {
      return null;
    }
    baseUrl = embedded.baseUrl;
  }

  const query = buildEverythingSearchQuery(rootDir, pattern);
  const params = new URLSearchParams({
    search: query,
    offset: "0",
    count: String(fetchLimit),
    json: "1",
    path_column: "1",
  });
  const payload = await fetchJsonWithTimeout(`${baseUrl}?${params.toString()}`, 3500);
  if (!payload || !Array.isArray(payload.results)) return null;

  const paths = [];
  for (const item of payload.results) {
    if (!item || item.type === "folder") continue;
    const name = String(item.name || "");
    const parent = String(item.path || "");
    if (!name) continue;
    paths.push(parent ? path.join(parent, name) : name);
  }

  return {
    engine: "everything",
    paths,
    rawTotal: Number(payload.totalResults) || paths.length,
    authoritativeZero: true,
  };
}

export function extractMdfindSpec(rawPattern) {
  const pattern = String(rawPattern || "").replaceAll("\\", "/").trim();
  if (!pattern || pattern === "*" || pattern === "**" || pattern === "**/*") {
    return null;
  }
  const sanitize = (s) => s.replace(/["\\]/g, "");

  if (!/[*?]/.test(pattern)) {
    const base = sanitize(pattern.split("/").pop() || pattern);
    if (!base) return null;
    const hasExt = base.includes(".") && !base.startsWith(".");
    return {
      predicate: `kMDItemFSName == "*${base}*"c`,
      authoritativeZero: !pattern.includes("/") && hasExt,
    };
  }

  const base = sanitize(pattern.split("/").pop() || "");
  if (!base || base === "*" || base === "**" || base.includes("?")) {
    return null;
  }
  return {
    predicate: `kMDItemFSName == "${base}"c`,
    authoritativeZero: !pattern.includes("/") || pattern.startsWith("**/"),
  };
}

async function searchViaMdfind({ rootDir, pattern, fetchLimit }) {
  const mdfindBin = "/usr/bin/mdfind";
  if (!existsSync(mdfindBin)) return null;
  const spec = extractMdfindSpec(pattern);
  if (!spec) return null;

  try {
    const { stdout } = await execFileAsync(mdfindBin, ["-onlyin", rootDir, spec.predicate], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 4000,
    });
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    const paths = [];
    for (const line of lines) {
      if (paths.length >= fetchLimit) break;
      try {
        if (statSync(line).isFile()) paths.push(line);
      } catch {}
    }
    return {
      engine: "mdfind",
      paths,
      rawTotal: lines.length,
      authoritativeZero: spec.authoritativeZero,
    };
  } catch {
    return null;
  }
}

function detectLinuxLocateBin() {
  if (posixToolCache !== null) return posixToolCache;
  for (const bin of ["/usr/bin/plocate", "/bin/plocate", "/usr/local/bin/plocate", "/usr/bin/locate"]) {
    if (existsSync(bin)) {
      posixToolCache = bin;
      return bin;
    }
  }
  posixToolCache = "";
  return "";
}

async function searchViaLocate({ rootDir, fetchLimit }) {
  const bin = detectLinuxLocateBin();
  if (!bin) return null;
  const prefix = rootDir.endsWith("/") ? rootDir : `${rootDir}/`;
  try {
    const { stdout } = await execFileAsync(bin, ["-i", "-l", String(fetchLimit), "--", prefix], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 4000,
    });
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    const paths = [];
    for (const line of lines) {
      if (!isPathInside(rootDir, line)) continue;
      try {
        if (statSync(line).isFile()) paths.push(line);
      } catch {}
    }
    return {
      engine: path.basename(bin),
      paths,
      rawTotal: lines.length,
      authoritativeZero: false,
    };
  } catch {
    return null;
  }
}

export async function fastSearchCandidateFiles({
  rootDir,
  pattern,
  includeHidden = false,
  maxResults = 50,
  forContentScan = false,
  assertPublicPath,
  matchesFilePattern,
  skipDirs,
  artifactDir = "",
  allowedRoots = [],
}) {
  if (process.env.LOCAL_MCP_DISABLE_FAST_SEARCH === "1") return null;
  if (includeHidden) return null;
  if (process.env.LOCAL_MCP_FORCE_FAST_SEARCH !== "1" && isTempPath(rootDir)) return null;

  const fetchLimit = forContentScan
    ? 4000
    : Math.min(Math.max(maxResults * 6, 300), 3000);

  let raw = null;
  if (process.platform === "win32") {
    raw = await searchViaEverything({ rootDir, pattern, fetchLimit, artifactDir, allowedRoots });
  } else if (process.platform === "darwin") {
    raw = await searchViaMdfind({ rootDir, pattern, fetchLimit });
  } else if (process.platform === "linux") {
    raw = await searchViaLocate({ rootDir, fetchLimit });
  }
  if (!raw) return null;

  if (forContentScan && raw.rawTotal > fetchLimit) {
    return null;
  }

  const matches = [];
  let truncated = false;

  for (const candidatePath of raw.paths) {
    if (!isSubPath(rootDir, candidatePath)) continue;
    const relPath = relativeSubPath(rootDir, candidatePath);
    if (!relPath || relPath.startsWith("..")) continue;
    if (hasHiddenOrSkippedSegment(relPath, skipDirs)) continue;
    try {
      assertPublicPath(candidatePath);
    } catch {
      continue;
    }
    const fileName = path.basename(candidatePath);
    if (!matchesFilePattern(relPath, fileName, pattern)) continue;

    if (!forContentScan && matches.length >= maxResults) {
      truncated = true;
      break;
    }
    matches.push({ path: relPath, fullPath: candidatePath });
  }

  if (!forContentScan && !truncated && raw.rawTotal > raw.paths.length && matches.length >= maxResults) {
    truncated = true;
  }

  matches.sort((a, b) => a.path.localeCompare(b.path));

  return {
    engine: raw.engine,
    matches,
    truncated,
    authoritativeZero: Boolean(raw.authoritativeZero),
  };
}

export function warmFastSearchIndex({ artifactDir = "", allowedRoots = [] } = {}) {
  if (process.platform !== "win32" || !artifactDir) return;
  if (process.env.LOCAL_MCP_DISABLE_FAST_SEARCH === "1") return;
  if (process.env.NODE_TEST_CONTEXT || process.env.CI || isTempPath(artifactDir)) return;
  setTimeout(async () => {
    const localHttp = discoverLocalEverythingHttpUrl();
    if (localHttp) return;
    if (await probeSystemEverythingIpc(resolvePersistentEverythingDir(artifactDir))) return;
    void ensureEmbeddedEverythingServer({ artifactDir, allowedRoots }).catch(() => {});
  }, 800).unref?.();
}
