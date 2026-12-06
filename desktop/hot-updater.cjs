"use strict";

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function compareSemver(a, b) {
  const pa = String(a || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) {
      return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
    }
  }
  return 0;
}

function computeRuntimeAbi(pkg, electronVersion) {
  const electronMajor = String(electronVersion || "")
    .replace(/^[^\d]*/, "")
    .split(".")[0] || "0";
  const deps = Object.entries((pkg && pkg.dependencies) || {})
    .filter(([k]) => k !== "cloudflared")
    .sort(([a], [b]) => a.localeCompare(b));
  const digest = crypto.createHash("sha256").update(JSON.stringify(deps)).digest("hex").slice(0, 16);
  return `abi-e${electronMajor}-b2-${digest}`;
}

function getHotUpdatePaths(dataDir) {
  const baseDir = path.join(dataDir, ".mcp-artifacts", "hot-update");
  return {
    baseDir,
    versionsDir: path.join(baseDir, "versions"),
    stagedFile: path.join(baseDir, "staged.json"),
    activeFile: path.join(baseDir, "active.json"),
  };
}

function ensureNodeModulesLink(targetAppDir, bundledAppDir) {
  const srcModules = path.join(bundledAppDir, "node_modules");
  const dstModules = path.join(targetAppDir, "node_modules");
  if (!fs.existsSync(srcModules)) return;
  try {
    const st = fs.lstatSync(dstModules);
    if (st.isSymbolicLink() || st.isDirectory()) {
      if (fs.existsSync(path.join(dstModules, "@modelcontextprotocol"))) return;
      fs.rmSync(dstModules, { recursive: true, force: true });
    }
  } catch {}
  fs.symlinkSync(srcModules, dstModules, process.platform === "win32" ? "junction" : "dir");
}

function extractZipArchive(zipPath, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:__MCP_ZIP_SRC, $env:__MCP_ZIP_DST)",
      ],
      {
        timeout: 30000,
        windowsHide: true,
        env: {
          ...process.env,
          __MCP_ZIP_SRC: zipPath,
          __MCP_ZIP_DST: destDir,
        },
      }
    );
    return;
  }

  if (process.platform === "darwin" && fs.existsSync("/usr/bin/ditto")) {
    execFileSync("/usr/bin/ditto", ["-x", "-k", zipPath, destDir], { timeout: 30000 });
    return;
  }

  execFileSync("unzip", ["-oq", zipPath, "-d", destDir], { timeout: 30000 });
}

function validateExtractedAppDir(appDir) {
  const required = [
    "package.json",
    path.join("desktop", "main.cjs"),
    path.join("desktop", "runtime-manager.cjs"),
    path.join("desktop", "preload.cjs"),
    path.join("desktop", "renderer-dist", "index.html"),
    path.join("src", "server.js"),
  ];
  for (const rel of required) {
    if (!fs.existsSync(path.join(appDir, rel))) {
      throw new Error(`Hot update bundle missing required file: ${rel}`);
    }
  }
}

function stageHotPatch({
  zipBuffer,
  expectedSha256,
  targetVersion,
  expectedRuntimeAbi,
  currentVersion,
  currentRuntimeAbi,
  dataDir,
  bundledAppDir,
}) {
  const cleanTargetVer = String(targetVersion || "").replace(/^v/i, "").trim();
  if (!cleanTargetVer || compareSemver(cleanTargetVer, currentVersion) <= 0) {
    throw new Error(`Target version (${cleanTargetVer}) is not newer than current (${currentVersion}).`);
  }
  if (!expectedRuntimeAbi || expectedRuntimeAbi !== currentRuntimeAbi) {
    throw new Error(`Runtime ABI mismatch (expected ${currentRuntimeAbi}, got ${expectedRuntimeAbi || "none"}).`);
  }
  const actualSha = crypto.createHash("sha256").update(zipBuffer).digest("hex").toLowerCase();
  if (!expectedSha256 || actualSha !== String(expectedSha256).trim().toLowerCase()) {
    throw new Error(`Hot update SHA-256 mismatch (expected ${expectedSha256}, got ${actualSha}).`);
  }

  const paths = getHotUpdatePaths(dataDir);
  fs.mkdirSync(paths.versionsDir, { recursive: true });

  const tmpZip = path.join(paths.baseDir, `download-${cleanTargetVer}-${Date.now()}.zip`);
  const versionDir = path.join(paths.versionsDir, `v${cleanTargetVer}`);
  fs.writeFileSync(tmpZip, zipBuffer);
  try {
    extractZipArchive(tmpZip, versionDir);
    validateExtractedAppDir(versionDir);
    ensureNodeModulesLink(versionDir, bundledAppDir);
  } finally {
    try { fs.rmSync(tmpZip, { force: true }); } catch {}
  }

  const record = {
    version: cleanTargetVer,
    runtimeAbi: expectedRuntimeAbi,
    appDir: versionDir,
    sha256: actualSha,
    stagedAt: new Date().toISOString(),
  };
  const tmpStaged = `${paths.stagedFile}.tmp`;
  fs.writeFileSync(tmpStaged, JSON.stringify(record, null, 2), "utf8");
  fs.renameSync(tmpStaged, paths.stagedFile);
  return record;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function activateStagedHotPatch({ dataDir, currentVersion }) {
  const paths = getHotUpdatePaths(dataDir);
  const staged = readJsonSafe(paths.stagedFile);
  if (!staged || !staged.version || !staged.appDir) {
    return null;
  }
  validateExtractedAppDir(staged.appDir);

  const activeRecord = {
    ...staged,
    activatedAt: new Date().toISOString(),
  };
  const tmpActive = `${paths.activeFile}.tmp`;
  fs.writeFileSync(tmpActive, JSON.stringify(activeRecord, null, 2), "utf8");
  fs.renameSync(tmpActive, paths.activeFile);
  try { fs.rmSync(paths.stagedFile, { force: true }); } catch {}

  // Prune older hot-update folders while keeping staged, current, and boot-active (preload.cjs!) versions safe.
  try {
    const bootOverride = String(process.env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE || "").replace(/^v/i, "").trim();
    const keep = new Set([
      `v${staged.version}`,
      `v${String(currentVersion || "").replace(/^v/i, "")}`,
      ...(bootOverride ? [`v${bootOverride}`] : []),
    ]);
    for (const entry of fs.readdirSync(paths.versionsDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !keep.has(entry.name)) {
        try { fs.rmSync(path.join(paths.versionsDir, entry.name), { recursive: true, force: true }); } catch {}
      }
    }
  } catch {}

  return activeRecord;
}

function isSafeIdleWindow({ dataDir, startedAtMs, isWindowActive, now = new Date() }) {
  if (isWindowActive) {
    return { safe: false, reason: "window_active" };
  }
  const nowMs = now.getTime();
  if (nowMs - startedAtMs < 3 * 60 * 1000) {
    return { safe: false, reason: "recently_started" };
  }

  // Never interrupt running or waiting cross-agent tasks.
  const taskDirs = [
    path.join(dataDir, ".mcp-artifacts", "tasks"),
    path.join(dataDir, ".mcp-artifacts", "agent-hub", "agent-hub", "tasks"),
  ];
  for (const dir of taskDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const task = readJsonSafe(path.join(dir, name));
        if (task && (task.status === "working" || task.status === "input_required")) {
          return { safe: false, reason: "active_agent_task" };
        }
      }
    } catch {}
  }

  // Require longer quiet window during daytime (20m) and shorter during off-peak night 01:00-06:59 (5m).
  const hour = now.getHours();
  const isOffPeak = hour >= 1 && hour < 7;
  const requiredQuietMs = isOffPeak ? 5 * 60 * 1000 : 20 * 60 * 1000;

  const auditFile = path.join(dataDir, ".mcp-audit", "actions.jsonl");
  try {
    if (fs.existsSync(auditFile)) {
      const mtimeMs = fs.statSync(auditFile).mtimeMs || 0;
      if (nowMs - mtimeMs < requiredQuietMs) {
        return { safe: false, reason: "recent_mcp_activity" };
      }
    }
  } catch {}

  return { safe: true, isOffPeak };
}

function tryBootHotOverride(bundledDesktopDir) {
  if (process.env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE) {
    return false;
  }
  try {
    const electron = require("electron");
    const app = electron?.app;
    if (!app) return false;

    const bundledAppDir = path.resolve(bundledDesktopDir, "..");
    const exeDir = path.dirname(process.execPath);
    const isPortable = fs.existsSync(path.join(exeDir, "portable.flag"));
    const isDevRepo = fs.existsSync(path.join(bundledAppDir, ".git")) && !isPortable;
    if (isDevRepo || process.argv.includes("--smoke-test")) {
      return false;
    }

    const dataDir = isPortable ? path.join(exeDir, "data") : path.join(app.getPath("appData"), "local-mcp");
    const paths = getHotUpdatePaths(dataDir);
    const active = readJsonSafe(paths.activeFile);
    if (!active || !active.version || !active.appDir) {
      return false;
    }

    const bundledPkg = readJsonSafe(path.join(bundledAppDir, "package.json")) || { version: "0.0.0" };
    const bundledAbi = computeRuntimeAbi(bundledPkg, process.versions.electron);

    if (compareSemver(active.version, bundledPkg.version) <= 0 || active.runtimeAbi !== bundledAbi) {
      try { fs.rmSync(paths.activeFile, { force: true }); } catch {}
      return false;
    }

    validateExtractedAppDir(active.appDir);
    ensureNodeModulesLink(active.appDir, bundledAppDir);

    process.env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE = String(active.version);
    process.env.LOCAL_MCP_BUNDLED_APP_DIR = bundledAppDir;
    require(path.join(active.appDir, "desktop", "main.cjs"));
    return true;
  } catch (err) {
    delete process.env.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
    try {
      const electron = require("electron");
      const exeDir = path.dirname(process.execPath);
      const isPortable = fs.existsSync(path.join(exeDir, "portable.flag"));
      const dataDir = isPortable
        ? path.join(exeDir, "data")
        : path.join(electron.app.getPath("appData"), "local-mcp");
      const paths = getHotUpdatePaths(dataDir);
      fs.rmSync(paths.activeFile, { force: true });
      const logDir = path.join(dataDir, ".mcp-logs");
      fs.mkdirSync(logDir, { recursive: true });
      fs.appendFileSync(
        path.join(logDir, "desktop-main.log"),
        `${new Date().toISOString()} [WARN] Hot override boot failed, rolled back to bundled app: ${err?.message || err}\n`,
        "utf8"
      );
    } catch {}
    return false;
  }
}

module.exports = {
  compareSemver,
  computeRuntimeAbi,
  getHotUpdatePaths,
  ensureNodeModulesLink,
  extractZipArchive,
  validateExtractedAppDir,
  stageHotPatch,
  activateStagedHotPatch,
  isSafeIdleWindow,
  tryBootHotOverride,
};
