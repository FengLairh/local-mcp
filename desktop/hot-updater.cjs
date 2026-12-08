"use strict";

const { execFileSync, spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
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
  return `abi-e${electronMajor}-b4-${digest}`;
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

function hasRequiredRuntimePackages(modulesDir) {
  return (
    fs.existsSync(path.join(modulesDir, "@modelcontextprotocol")) &&
    fs.existsSync(path.join(modulesDir, "dotenv", "package.json"))
  );
}

function removeLinkOrDir(targetPath) {
  try {
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      try {
        fs.unlinkSync(targetPath);
        return;
      } catch {}
    }
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch {}
}

function ensureNodeModulesLink(targetAppDir, bundledAppDir) {
  if (!targetAppDir || !bundledAppDir) return;
  const rawSrcModules = path.join(bundledAppDir, "node_modules");
  const dstModules = path.join(targetAppDir, "node_modules");
  if (!fs.existsSync(rawSrcModules)) return;

  let srcModules = rawSrcModules;
  try {
    srcModules = fs.realpathSync(rawSrcModules);
  } catch {}
  if (path.resolve(srcModules) === path.resolve(dstModules)) return;

  try {
    const st = fs.lstatSync(dstModules);
    if (st.isSymbolicLink() || st.isDirectory()) {
      let realDst = "";
      try {
        realDst = fs.realpathSync(dstModules);
      } catch {}
      if (
        realDst &&
        path.resolve(realDst) === path.resolve(srcModules) &&
        hasRequiredRuntimePackages(dstModules)
      ) {
        return;
      }
      removeLinkOrDir(dstModules);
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

function activateStagedHotPatch({ dataDir, currentVersion, bundledAppDir }) {
  const paths = getHotUpdatePaths(dataDir);
  const staged = readJsonSafe(paths.stagedFile);
  if (!staged || !staged.version || !staged.appDir) {
    return null;
  }
  validateExtractedAppDir(staged.appDir);
  if (bundledAppDir) {
    ensureNodeModulesLink(staged.appDir, bundledAppDir);
  }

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

function isLegacyProgramFilesInstall(execPath = process.execPath, platform = process.platform, env = process.env) {
  if (platform !== "win32" || !execPath) return false;
  const norm = path.win32.normalize(String(execPath)).toLowerCase();
  const pfCandidates = [env.ProgramFiles, env["ProgramFiles(x86)"], "C:\\Program Files", "C:\\Program Files (x86)"]
    .filter(Boolean)
    .map((p) => {
      const clean = path.win32.normalize(String(p)).toLowerCase();
      return clean.endsWith("\\") ? clean : `${clean}\\`;
    });
  return pfCandidates.some((prefix) => norm.startsWith(prefix));
}

function resolveMacAppBundlePath(execPath = process.execPath) {
  if (!execPath) return "";
  const normalized = String(execPath).replace(/\\/g, "/");
  const idx = normalized.lastIndexOf(".app/Contents/MacOS/");
  if (idx <= 0) return "";
  return normalized.slice(0, idx + 4);
}

function getReconnectMarkerPath(dataDir) {
  return path.join(dataDir, ".mcp-artifacts", "reconnect-after-update.json");
}

function writeReconnectMarker(dataDir) {
  if (!dataDir) return;
  try {
    const markerPath = getReconnectMarkerPath(dataDir);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(markerPath, JSON.stringify({ createdAt: Date.now() }), "utf8");
  } catch {}
}

function consumeReconnectMarker(dataDir, maxAgeMs = 180_000) {
  if (!dataDir) return false;
  const markerPath = getReconnectMarkerPath(dataDir);
  try {
    if (!fs.existsSync(markerPath)) return false;
    const raw = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    fs.rmSync(markerPath, { force: true });
    const ts = Number(raw?.createdAt) || 0;
    return ts > 0 && Date.now() - ts <= maxAgeMs;
  } catch {
    try { fs.rmSync(markerPath, { force: true }); } catch {}
    return false;
  }
}

function buildWindowsSilentUpdateScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$targetPid = [int]$env:__MCP_UPD_PID",
    "$installer = $env:__MCP_UPD_INSTALLER",
    "$targetExe = $env:__MCP_UPD_TARGET_EXE",
    "$argsJson = $env:__MCP_UPD_ARGS_JSON",
    "for ($i = 0; $i -lt 120; $i++) {",
    "  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "if ($installer -and (Test-Path -LiteralPath $installer)) {",
    "  if ($installer -match '\\.msi$') {",
    "    Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $installer, '/qn', '/norestart') -Wait -WindowStyle Hidden",
    "    $msiDir = Join-Path $env:LOCALAPPDATA 'Programs\\local-mcp'",
    "    $legacyNsisDir = Join-Path $env:LOCALAPPDATA 'Programs\\LocalMCP'",
    "    if (Test-Path -LiteralPath (Join-Path $msiDir 'LocalMCP.exe')) {",
    "      $targetExe = Join-Path $msiDir 'LocalMCP.exe'",
    "    }",
    "    $installDir = if ($targetExe) { Split-Path -Parent $targetExe } else { $msiDir }",
    "    foreach ($candDir in @($installDir, $legacyNsisDir)) {",
    "      if ($candDir -and (Test-Path -LiteralPath $candDir)) {",
    "        Get-ChildItem -LiteralPath $candDir -Filter 'Uninstall *.exe' -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue",
    "        $normDir = $candDir.TrimEnd('\\').ToLowerInvariant()",
    "        Get-ChildItem -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {",
    "          $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue",
    "          if ($props -and $props.WindowsInstaller -ne 1) {",
    "            $loc = ([string]$props.InstallLocation).Trim().Trim('\"').TrimEnd('\\').ToLowerInvariant()",
    "            $uninst = ([string]$props.UninstallString).Trim()",
    "            $isMsi = $uninst -match '(?i)msiexec'",
    "            if (-not $isMsi -and ($loc -eq $normDir -or ($uninst -and $uninst.ToLowerInvariant().Contains($normDir)))) {",
    "              Remove-Item -LiteralPath $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue",
    "            }",
    "          }",
    "        }",
    "      }",
    "    }",
    "    if ($installDir -eq $msiDir -and (Test-Path -LiteralPath $legacyNsisDir)) {",
    "      try {",
    "        $wsh = New-Object -ComObject WScript.Shell",
    "        foreach ($lnk in @((Join-Path ([Environment]::GetFolderPath('Desktop')) '本地智控.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) '本地智控.lnk'))) {",
    "          if (Test-Path -LiteralPath $lnk) {",
    "            $sc = $wsh.CreateShortcut($lnk)",
    "            if ($sc.TargetPath -match 'Programs\\\\LocalMCP\\\\LocalMCP\\.exe$') {",
    "              $sc.TargetPath = $targetExe",
    "              $sc.WorkingDirectory = $msiDir",
    "              $sc.Save()",
    "            }",
    "          }",
    "        }",
    "      } catch {}",
    "      try {",
    "        Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop",
    "        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($legacyNsisDir, 'OnlyErrorDialogs', 'SendToRecycleBin')",
    "      } catch {",
    "        Remove-Item -LiteralPath $legacyNsisDir -Recurse -Force -ErrorAction SilentlyContinue",
    "      }",
    "    }",
    "  } else {",
    "    Start-Process -FilePath $installer -ArgumentList @('/S') -Wait -WindowStyle Hidden",
    "  }",
    "  Start-Sleep -Milliseconds 400",
    "  if ($targetExe -and (Test-Path -LiteralPath $targetExe)) {",
    "    $running = Get-Process -Name 'LocalMCP' -ErrorAction SilentlyContinue",
    "    if (-not $running) {",
    "      $relaunchArgs = @()",
    "      if ($argsJson) { $relaunchArgs = @($argsJson | ConvertFrom-Json) }",
    "      if ($relaunchArgs.Count -gt 0) {",
    "        Start-Process -FilePath $targetExe -ArgumentList $relaunchArgs",
    "      } else {",
    "        Start-Process -FilePath $targetExe",
    "      }",
    "    }",
    "  }",
    "  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue",
    "}",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");
}

function launchWindowsSilentInstaller({
  installerPath,
  currentPid = process.pid,
  relaunchArgs = [],
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const isMsi = String(installerPath || "").toLowerCase().endsWith(".msi");
  const targetExe = path.join(localAppData, "Programs", isMsi ? "local-mcp" : "LocalMCP", "LocalMCP.exe");
  const scriptPath = path.join(tmpDir, `localmcp-win-update-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + buildWindowsSilentUpdateScript() + "\r\n", "utf8");
  const child = spawnFn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...env,
        __MCP_UPD_PID: String(currentPid),
        __MCP_UPD_INSTALLER: installerPath,
        __MCP_UPD_TARGET_EXE: targetExe,
        __MCP_UPD_ARGS_JSON: JSON.stringify(Array.isArray(relaunchArgs) ? relaunchArgs : []),
      },
    }
  );
  child?.unref?.();
  return { scriptPath, targetExe };
}

function cleanupLegacyProgramFilesInstall({
  execPath = process.execPath,
  dataDir,
  platform = process.platform,
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  if (platform !== "win32" || !dataDir) return { triggered: false, reason: "non_win32" };
  if (isLegacyProgramFilesInstall(execPath, platform, env)) {
    return { triggered: false, reason: "still_running_in_program_files" };
  }
  const flagPath = path.join(dataDir, ".mcp-artifacts", "legacy-pf-cleanup-attempted.flag");
  if (fs.existsSync(flagPath)) {
    return { triggered: false, reason: "already_attempted" };
  }
  const pfDir = path.join(env.ProgramFiles || "C:\\Program Files", "LocalMCP");
  const legacyUninstaller = path.join(pfDir, "Uninstall LocalMCP.exe");
  const legacyExe = path.join(pfDir, "LocalMCP.exe");
  if (!fs.existsSync(legacyUninstaller) && !fs.existsSync(legacyExe)) {
    return { triggered: false, reason: "no_legacy_uninstaller" };
  }

  fs.mkdirSync(path.dirname(flagPath), { recursive: true });
  fs.writeFileSync(flagPath, `${new Date().toISOString()}\n`, "utf8");

  const psLines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$uninst = $env:__MCP_LEGACY_UNINST",
    "$currentExe = $env:__MCP_CURRENT_EXE",
    "$flagFile = $env:__MCP_CLEANUP_FLAG",
    "if ($uninst -and (Test-Path -LiteralPath $uninst)) {",
    "  try { Start-Process -FilePath $uninst -ArgumentList @('/S') -Wait -WindowStyle Hidden -ErrorAction Stop } catch {}",
    "}",
    "if ($currentExe -and (Test-Path -LiteralPath $currentExe)) {",
    "  $wsh = New-Object -ComObject WScript.Shell",
    "  $userLnks = @(",
    "    (Join-Path ([Environment]::GetFolderPath('Desktop')) '本地智控.lnk'),",
    "    (Join-Path ([Environment]::GetFolderPath('Programs')) '本地智控.lnk'),",
    "    'C:\\Users\\Public\\Desktop\\本地智控.lnk',",
    "    'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\本地智控.lnk'",
    "  )",
    "  foreach ($lnk in $userLnks) {",
    "    if (Test-Path -LiteralPath $lnk) {",
    "      $sc = $wsh.CreateShortcut($lnk)",
    "      if ($sc.TargetPath -match 'Program Files\\\\LocalMCP') {",
    "        try {",
    "          $sc.TargetPath = $currentExe",
    "          $sc.WorkingDirectory = Split-Path -Parent $currentExe",
    "          $sc.Save()",
    "        } catch {}",
    "      }",
    "    }",
    "  }",
    "  $userDeskLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) '本地智控.lnk'",
    "  if (-not (Test-Path -LiteralPath $userDeskLnk) -and -not (Test-Path -LiteralPath 'C:\\Users\\Public\\Desktop\\本地智控.lnk')) {",
    "    try {",
    "      $sc = $wsh.CreateShortcut($userDeskLnk)",
    "      $sc.TargetPath = $currentExe",
    "      $sc.WorkingDirectory = Split-Path -Parent $currentExe",
    "      $sc.Save()",
    "    } catch {}",
    "  }",
    "}",
    "if ($flagFile -and (-not $uninst -or -not (Test-Path -LiteralPath $uninst))) {",
    "  Set-Content -LiteralPath $flagFile -Value ([DateTime]::UtcNow.ToString('o')) -Encoding UTF8 -ErrorAction SilentlyContinue",
    "}",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  const scriptPath = path.join(tmpDir, `localmcp-legacy-cleanup-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + psLines + "\r\n", "utf8");
  const child = spawnFn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...env,
        __MCP_LEGACY_UNINST: legacyUninstaller,
        __MCP_CURRENT_EXE: execPath,
        __MCP_CLEANUP_FLAG: flagPath,
      },
    }
  );
  child?.unref?.();
  return { triggered: true, scriptPath, legacyUninstaller };
}

function cleanupLegacyNsisUserInstall({
  execPath = process.execPath,
  dataDir,
  platform = process.platform,
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  if (platform !== "win32" || !dataDir || !execPath) return { triggered: false, reason: "non_win32" };
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const msiDirWin = path.win32.normalize(path.join(localAppData, "Programs", "local-mcp"));
  const legacyDirHost = path.join(localAppData, "Programs", "LocalMCP");
  const legacyDir = path.win32.normalize(legacyDirHost);
  const normExec = path.win32.normalize(String(execPath)).toLowerCase();
  if (!normExec.startsWith(`${msiDirWin.toLowerCase()}\\`)) {
    return { triggered: false, reason: "not_running_in_msi_dir" };
  }
  if (!fs.existsSync(legacyDirHost) && !fs.existsSync(legacyDir)) {
    return { triggered: false, reason: "no_legacy_nsis_user_dir" };
  }

  const psLines = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$legacyDir = $env:__MCP_LEGACY_NSIS_DIR",
    "$currentExe = $env:__MCP_CURRENT_EXE",
    "if ($legacyDir -and (Test-Path -LiteralPath $legacyDir)) {",
    "  $normDir = $legacyDir.TrimEnd('\\').ToLowerInvariant()",
    "  Get-ChildItem -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object {",
    "    $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue",
    "    if ($props -and $props.WindowsInstaller -ne 1) {",
    "      $loc = ([string]$props.InstallLocation).Trim().Trim('\"').TrimEnd('\\').ToLowerInvariant()",
    "      $uninst = ([string]$props.UninstallString).Trim()",
    "      $isMsi = $uninst -match '(?i)msiexec'",
    "      if (-not $isMsi -and ($loc -eq $normDir -or ($uninst -and $uninst.ToLowerInvariant().Contains($normDir)))) {",
    "        Remove-Item -LiteralPath $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue",
    "      }",
    "    }",
    "  }",
    "  if ($currentExe -and (Test-Path -LiteralPath $currentExe)) {",
    "    try {",
    "      $wsh = New-Object -ComObject WScript.Shell",
    "      foreach ($lnk in @((Join-Path ([Environment]::GetFolderPath('Desktop')) '本地智控.lnk'), (Join-Path ([Environment]::GetFolderPath('Programs')) '本地智控.lnk'))) {",
    "        if (Test-Path -LiteralPath $lnk) {",
    "          $sc = $wsh.CreateShortcut($lnk)",
    "          if ($sc.TargetPath -match 'Programs\\\\LocalMCP\\\\LocalMCP\\.exe$') {",
    "            $sc.TargetPath = $currentExe",
    "            $sc.WorkingDirectory = Split-Path -Parent $currentExe",
    "            $sc.Save()",
    "          }",
    "        }",
    "      }",
    "    } catch {}",
    "  }",
    "  try {",
    "    Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop",
    "    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($legacyDir, 'OnlyErrorDialogs', 'SendToRecycleBin')",
    "  } catch {",
    "    Remove-Item -LiteralPath $legacyDir -Recurse -Force -ErrorAction SilentlyContinue",
    "  }",
    "}",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  const scriptPath = path.join(tmpDir, `localmcp-legacy-nsis-cleanup-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + psLines + "\r\n", "utf8");
  const child = spawnFn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...env,
        __MCP_LEGACY_NSIS_DIR: legacyDir,
        __MCP_CURRENT_EXE: execPath,
      },
    }
  );
  child?.unref?.();
  return { triggered: true, scriptPath, legacyDir };
}

function buildMacSilentUpdateScript() {
  return [
    "#!/bin/sh",
    "i=0",
    "while [ \"$i\" -lt 120 ]; do",
    "  if ! kill -0 \"$__MCP_UPD_PID\" 2>/dev/null; then",
    "    break",
    "  fi",
    "  sleep 0.25",
    "  i=$((i + 1))",
    "done",
    "rm -rf \"$__MCP_UPD_STAGE\"",
    "mkdir -p \"$__MCP_UPD_STAGE\"",
    "if /usr/bin/ditto -x -k \"$__MCP_UPD_ZIP\" \"$__MCP_UPD_STAGE\"; then",
    "  NEW_APP=$(find \"$__MCP_UPD_STAGE\" -maxdepth 2 -name '*.app' -type d | head -n 1)",
    "  if [ -n \"$NEW_APP\" ] && [ -d \"$NEW_APP/Contents/MacOS\" ]; then",
    "    /usr/bin/xattr -cr \"$NEW_APP\" 2>/dev/null || true",
    "    BACKUP_APP=\"${__MCP_UPD_APP}.bak.$$\"",
    "    rm -rf \"$BACKUP_APP\"",
    "    if [ ! -e \"$__MCP_UPD_APP\" ] || mv \"$__MCP_UPD_APP\" \"$BACKUP_APP\"; then",
    "      if mv \"$NEW_APP\" \"$__MCP_UPD_APP\" 2>/dev/null || /usr/bin/ditto \"$NEW_APP\" \"$__MCP_UPD_APP\"; then",
    "        rm -rf \"$BACKUP_APP\"",
    "      elif [ -d \"$BACKUP_APP\" ]; then",
    "        rm -rf \"$__MCP_UPD_APP\"",
    "        mv \"$BACKUP_APP\" \"$__MCP_UPD_APP\"",
    "      fi",
    "    fi",
    "  fi",
    "fi",
    "rm -rf \"$__MCP_UPD_STAGE\" \"$__MCP_UPD_ZIP\"",
    "if [ -d \"$__MCP_UPD_APP\" ]; then",
    "  if [ \"$__MCP_UPD_SILENT\" = \"1\" ] && [ \"$__MCP_UPD_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -g -j -a \"$__MCP_UPD_APP\" --args --silent --reconnect-once",
    "  elif [ \"$__MCP_UPD_SILENT\" = \"1\" ]; then",
    "    /usr/bin/open -g -j -a \"$__MCP_UPD_APP\" --args --silent",
    "  elif [ \"$__MCP_UPD_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -a \"$__MCP_UPD_APP\" --args --reconnect-once",
    "  else",
    "    /usr/bin/open -a \"$__MCP_UPD_APP\"",
    "  fi",
    "fi",
    "rm -f \"$0\"",
  ].join("\n");
}

function launchMacSilentInstaller({
  zipPath,
  currentPid = process.pid,
  appBundlePath,
  relaunchArgs = [],
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  if (!appBundlePath) {
    throw new Error("Unable to resolve current macOS .app bundle path.");
  }
  const scriptPath = path.join(tmpDir, `localmcp-mac-update-${Date.now()}.sh`);
  const stageDir = path.join(tmpDir, `localmcp-mac-stage-${Date.now()}`);
  fs.writeFileSync(scriptPath, buildMacSilentUpdateScript() + "\n", { encoding: "utf8", mode: 0o700 });
  fs.chmodSync(scriptPath, 0o700);
  const args = Array.isArray(relaunchArgs) ? relaunchArgs : [];
  const child = spawnFn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env: {
      ...env,
      __MCP_UPD_PID: String(currentPid),
      __MCP_UPD_ZIP: zipPath,
      __MCP_UPD_APP: appBundlePath,
      __MCP_UPD_STAGE: stageDir,
      __MCP_UPD_SILENT: args.includes("--silent") ? "1" : "0",
      __MCP_UPD_RECONNECT: args.includes("--reconnect-once") ? "1" : "0",
    },
  });
  child?.unref?.();
  return { scriptPath, stageDir, appBundlePath };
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
  isLegacyProgramFilesInstall,
  resolveMacAppBundlePath,
  writeReconnectMarker,
  consumeReconnectMarker,
  buildWindowsSilentUpdateScript,
  launchWindowsSilentInstaller,
  cleanupLegacyProgramFilesInstall,
  cleanupLegacyNsisUserInstall,
  buildMacSilentUpdateScript,
  launchMacSilentInstaller,
};
