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

function computeMainProcessHash(appDir) {
  if (!appDir) return "";
  const h = crypto.createHash("sha256");
  for (const rel of ["desktop/main.cjs", "desktop/preload.cjs", "desktop/hot-updater.cjs"]) {
    const fp = path.join(appDir, rel);
    if (!fs.existsSync(fp)) return "";
    const norm = fs.readFileSync(fp, "utf8").replace(/\r\n/g, "\n");
    h.update(`${rel}:${norm.length}\n`);
    h.update(norm);
    h.update("\n");
  }
  const perfFile = path.join(appDir, "desktop/perf-profile.cjs");
  if (fs.existsSync(perfFile)) {
    const norm = fs.readFileSync(perfFile, "utf8").replace(/\r\n/g, "\n");
    h.update(`desktop/perf-profile.cjs:${norm.length}\n`);
    h.update(norm);
    h.update("\n");
  }
  return h.digest("hex").slice(0, 16);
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

function unlinkJunctionOrSymlink(linkPath) {
  try {
    fs.unlinkSync(linkPath);
  } catch (unlinkErr) {
    try {
      fs.rmdirSync(linkPath);
    } catch {
      throw unlinkErr;
    }
  }
}

function detachNestedSymlinks(dirPath) {
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return;
  }
  for (const name of entries) {
    const childPath = path.join(dirPath, name);
    let st;
    try {
      st = fs.lstatSync(childPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      unlinkJunctionOrSymlink(childPath);
    } else if (st.isDirectory()) {
      detachNestedSymlinks(childPath);
    }
  }
}

function removeTreeSafe(targetPath) {
  let st;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return;
    throw err;
  }
  if (st.isSymbolicLink()) {
    unlinkJunctionOrSymlink(targetPath);
    return;
  }
  if (st.isDirectory()) {
    detachNestedSymlinks(targetPath);
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function removeLinkOrDir(targetPath) {
  try {
    removeTreeSafe(targetPath);
  } catch {}
}

function safeRemoveDirSync(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return true;
  try {
    removeTreeSafe(dirPath);
    return !fs.existsSync(dirPath);
  } catch {
    return false;
  }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function cleanupLegacyHotUpdateArtifacts(dataDir) {
  if (!dataDir) return { cleaned: false, removedPath: "" };
  const { baseDir } = getHotUpdatePaths(dataDir);
  if (!baseDir || !fs.existsSync(baseDir)) {
    return { cleaned: false, removedPath: "" };
  }
  const ok = safeRemoveDirSync(baseDir);
  return { cleaned: Boolean(ok), removedPath: baseDir };
}

function isSafeIdleWindow({
  dataDir,
  startedAtMs,
  isWindowActive,
  now = new Date(),
  staleTaskMaxAgeMs = 6 * 60 * 60 * 1000,
}) {
  if (isWindowActive) {
    return { safe: false, reason: "window_active" };
  }
  const nowMs = now.getTime();
  if (nowMs - startedAtMs < 3 * 60 * 1000) {
    return { safe: false, reason: "recently_started" };
  }

  // Never interrupt fresh running or waiting cross-agent tasks; ignore zombie tasks older than staleTaskMaxAgeMs.
  const taskDirs = [
    path.join(dataDir, ".mcp-artifacts", "tasks"),
    path.join(dataDir, ".mcp-artifacts", "agent-hub", "agent-hub", "tasks"),
  ];
  for (const dir of taskDirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const taskPath = path.join(dir, name);
        const task = readJsonSafe(taskPath);
        if (task && (task.status === "working" || task.status === "input_required")) {
          const parsedTs = Date.parse(task.updatedAt || task.createdAt || "");
          let taskTs = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : 0;
          if (!taskTs) {
            try {
              taskTs = fs.statSync(taskPath).mtimeMs || 0;
            } catch {}
          }
          if (taskTs > 0 && nowMs - taskTs > staleTaskMaxAgeMs) {
            continue;
          }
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

function isRunningFromMacDmgVolume(execPath = process.execPath, platform = process.platform) {
  if (platform !== "darwin" || !execPath) return false;
  const normalized = String(execPath).replace(/\\/g, "/");
  return normalized.startsWith("/Volumes/") && normalized.includes(".app/Contents/MacOS/");
}

function resolveMacDmgVolumePath(execPath = process.execPath, volumesDir = "/Volumes") {
  if (!execPath) return "";
  const normalized = String(execPath).replace(/\\/g, "/");
  const normRoot = String(volumesDir || "/Volumes").replace(/\\/g, "/").replace(/\/+$/, "");
  for (const prefix of [normRoot, "/Volumes"]) {
    if (prefix && normalized.startsWith(`${prefix}/`)) {
      const rest = normalized.slice(prefix.length + 1);
      const volName = rest.split("/")[0];
      if (volName) {
        return prefix === "/Volumes" ? `/Volumes/${volName}` : path.join(volumesDir, volName);
      }
    }
  }
  return "";
}

function ejectMountedLocalMcpDmgs({
  execPath = process.execPath,
  platform = process.platform,
  volumesDir = "/Volumes",
  spawnFn = spawn,
} = {}) {
  if (platform !== "darwin") {
    return { skipped: true, reason: "not_darwin", ejected: [] };
  }
  if (!volumesDir || !fs.existsSync(volumesDir)) {
    return { skipped: true, reason: "volumes_dir_missing", ejected: [] };
  }

  const runningVolPath = resolveMacDmgVolumePath(execPath, volumesDir);
  const runningVolName = runningVolPath ? path.basename(runningVolPath.replace(/\\/g, "/")) : "";
  const volumeNameRe = /^(本地智控|LocalMCP)(\s|$)/i;
  const ejected = [];
  const skippedVolumes = [];

  let entries = [];
  try {
    entries = fs.readdirSync(volumesDir, { withFileTypes: true });
  } catch {
    return { skipped: true, reason: "read_failed", ejected: [] };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!volumeNameRe.test(entry.name)) continue;
    if (runningVolName && entry.name === runningVolName) {
      skippedVolumes.push(entry.name);
      continue;
    }
    const volPath = volumesDir === "/Volumes" ? `/Volumes/${entry.name}` : path.join(volumesDir, entry.name);
    try {
      const child = spawnFn("/usr/bin/hdiutil", ["detach", volPath, "-quiet"], {
        stdio: "ignore",
        detached: true,
      });
      child?.unref?.();
      ejected.push(volPath);
    } catch {}
  }

  return { skipped: false, ejected, skippedVolumes };
}

function buildMacMoveFromDmgScript() {
  return [
    "#!/bin/sh",
    "i=0",
    "while [ \"$i\" -lt 120 ]; do",
    "  if ! kill -0 \"$__MCP_DMG_PID\" 2>/dev/null; then",
    "    break",
    "  fi",
    "  sleep 0.25",
    "  i=$((i + 1))",
    "done",
    "if [ -n \"$__MCP_DMG_SRC_APP\" ] && [ -d \"$__MCP_DMG_SRC_APP\" ]; then",
    "  rm -rf \"$__MCP_DMG_TARGET_APP\"",
    "  if /usr/bin/ditto \"$__MCP_DMG_SRC_APP\" \"$__MCP_DMG_TARGET_APP\"; then",
    "    /usr/bin/xattr -cr \"$__MCP_DMG_TARGET_APP\" 2>/dev/null || true",
    "    if [ \"$__MCP_DMG_TARGET_APP\" = \"/Applications/LocalMCP.app\" ] && [ -d \"/Applications/本地智控.app\" ]; then",
    "      rm -rf \"/Applications/本地智控.app\"",
    "    fi",
    "  fi",
    "fi",
    "if [ -n \"$__MCP_DMG_VOL\" ] && [ -d \"$__MCP_DMG_VOL\" ]; then",
    "  /usr/bin/hdiutil detach \"$__MCP_DMG_VOL\" -quiet 2>/dev/null || true",
    "fi",
    "if [ -d \"$__MCP_DMG_TARGET_APP\" ]; then",
    "  /usr/bin/open \"$__MCP_DMG_TARGET_APP\"",
    "fi",
    "rm -f \"$0\"",
  ].join("\n");
}

function launchMacDmgMoveToApplications({
  currentAppPath,
  volumePath,
  targetAppPath = "/Applications/LocalMCP.app",
  currentPid = process.pid,
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
} = {}) {
  if (!currentAppPath) {
    throw new Error("Unable to resolve current macOS .app path inside DMG.");
  }
  const scriptPath = path.join(tmpDir, `localmcp-dmg-move-${Date.now()}.sh`);
  fs.writeFileSync(scriptPath, buildMacMoveFromDmgScript() + "\n", { encoding: "utf8", mode: 0o700 });
  fs.chmodSync(scriptPath, 0o700);
  const child = spawnFn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env: {
      ...env,
      __MCP_DMG_PID: String(currentPid),
      __MCP_DMG_SRC_APP: currentAppPath,
      __MCP_DMG_TARGET_APP: targetAppPath,
      __MCP_DMG_VOL: volumePath || "",
    },
  });
  child?.unref?.();
  return { scriptPath, currentAppPath, targetAppPath, volumePath: volumePath || "" };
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

function getPostUpdateMarkerPath(dataDir) {
  return path.join(dataDir, ".mcp-artifacts", "post-update-state.json");
}

function writePostUpdateMarker(dataDir, { targetVersion = "", showWindow = false } = {}) {
  if (!dataDir) return;
  try {
    const markerPath = getPostUpdateMarkerPath(dataDir);
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        targetVersion: String(targetVersion || "").trim(),
        showWindow: Boolean(showWindow),
        createdAt: Date.now(),
      }),
      "utf8"
    );
  } catch {}
}

function consumePostUpdateMarker(dataDir, maxAgeMs = 600_000) {
  if (!dataDir) return null;
  const markerPath = getPostUpdateMarkerPath(dataDir);
  try {
    if (!fs.existsSync(markerPath)) return null;
    const raw = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    fs.rmSync(markerPath, { force: true });
    const ts = Number(raw?.createdAt) || 0;
    if (ts <= 0 || Date.now() - ts > maxAgeMs) return null;
    return {
      targetVersion: String(raw?.targetVersion || "").trim(),
      showWindow: Boolean(raw?.showWindow),
      createdAt: ts,
    };
  } catch {
    try { fs.rmSync(markerPath, { force: true }); } catch {}
    return null;
  }
}

function buildWindowsSilentUpdateScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$targetPid = [int]$env:__MCP_UPD_PID",
    "$installer = $env:__MCP_UPD_INSTALLER",
    "$targetExe = $env:__MCP_UPD_TARGET_EXE",
    "$argsJson = $env:__MCP_UPD_ARGS_JSON",
    "$logDir = Join-Path $env:APPDATA 'local-mcp\\.mcp-logs'",
    "New-Item -ItemType Directory -Force -Path $logDir | Out-Null",
    "$logFile = Join-Path $logDir 'win-updater.log'",
    "function Write-UpdLog([string]$msg) {",
    "  Add-Content -LiteralPath $logFile -Value (\"$([DateTime]::UtcNow.ToString('o')) $msg\") -Encoding UTF8 -ErrorAction SilentlyContinue",
    "}",
    "function Get-AppPkgVer([string]$dir) {",
    "  $pkgPath = Join-Path $dir 'resources\\app\\package.json'",
    "  if (-not (Test-Path -LiteralPath $pkgPath)) { return [version]'0.0.0' }",
    "  try {",
    "    $raw = (Get-Content -LiteralPath $pkgPath -Raw -Encoding UTF8 | ConvertFrom-Json).version",
    "    return [version](([string]$raw) -replace '^[^0-9]*', '')",
    "  } catch { return [version]'0.0.0' }",
    "}",
    "Write-UpdLog \"[start] waiting for pid=$targetPid installer=$installer\"",
    "for ($i = 0; $i -lt 120; $i++) {",
    "  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "if ($installer -and (Test-Path -LiteralPath $installer)) {",
    "  if ($installer -match '\\.msi$') {",
    "    $msiProc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $installer, 'REINSTALLMODE=amus', '/qn', '/norestart') -Wait -PassThru -WindowStyle Hidden",
    "    Write-UpdLog \"[msiexec] finished exitCode=$($msiProc.ExitCode)\"",
    "    $canonicalDir = Join-Path $env:LOCALAPPDATA 'Programs\\LocalMCP'",
    "    $legacyLowerDir = Join-Path $env:LOCALAPPDATA 'Programs\\local-mcp'",
    "    $canonExe = Join-Path $canonicalDir 'LocalMCP.exe'",
    "    $lowerExe = Join-Path $legacyLowerDir 'LocalMCP.exe'",
    "    $canonVer = Get-AppPkgVer $canonicalDir",
    "    $lowerVer = Get-AppPkgVer $legacyLowerDir",
    "    if ((Test-Path -LiteralPath $canonExe) -and ($canonVer -ge $lowerVer)) {",
    "      $installDir = $canonicalDir",
    "      $targetExe = $canonExe",
    "    } elseif (Test-Path -LiteralPath $lowerExe) {",
    "      $installDir = $legacyLowerDir",
    "      $targetExe = $lowerExe",
    "    } else {",
    "      $installDir = $canonicalDir",
    "      $targetExe = $canonExe",
    "    }",
    "    foreach ($candDir in @($canonicalDir, $legacyLowerDir)) {",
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
    "    if ($targetExe -and (Test-Path -LiteralPath $targetExe)) {",
    "      try {",
    "        $wsh = New-Object -ComObject WScript.Shell",
    "        $hadDeadPubDesk = $false",
    "        foreach ($pubLnk in @('C:\\Users\\Public\\Desktop\\本地智控.lnk', 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\本地智控.lnk')) {",
    "          if (Test-Path -LiteralPath $pubLnk) {",
    "            $psc = $wsh.CreateShortcut($pubLnk)",
    "            $ptp = [string]$psc.TargetPath",
    "            if (-not $ptp -or -not (Test-Path -LiteralPath $ptp) -or ($ptp -ne $targetExe)) {",
    "              if ($pubLnk -like '*Desktop*') { $hadDeadPubDesk = $true }",
    "              Remove-Item -LiteralPath $pubLnk -Force -ErrorAction SilentlyContinue",
    "            }",
    "          }",
    "        }",
    "        $smLnk = Join-Path ([Environment]::GetFolderPath('Programs')) '本地智控.lnk'",
    "        $smSc = if (Test-Path -LiteralPath $smLnk) { $wsh.CreateShortcut($smLnk) } else { $null }",
    "        if (-not $smSc -or -not $smSc.TargetPath -or -not (Test-Path -LiteralPath $smSc.TargetPath) -or ($smSc.TargetPath -ne $targetExe)) {",
    "          if (Test-Path -LiteralPath $smLnk) { Remove-Item -LiteralPath $smLnk -Force -ErrorAction SilentlyContinue }",
    "          $nsc = $wsh.CreateShortcut($smLnk)",
    "          $nsc.TargetPath = $targetExe",
    "          $nsc.WorkingDirectory = $installDir",
    "          $nsc.IconLocation = \"$targetExe,0\"",
    "          $nsc.Save()",
    "        }",
    "        $dkLnk = Join-Path ([Environment]::GetFolderPath('Desktop')) '本地智控.lnk'",
    "        $dkExists = Test-Path -LiteralPath $dkLnk",
    "        $dkTp = if ($dkExists) { [string]($wsh.CreateShortcut($dkLnk).TargetPath) } else { '' }",
    "        if (($dkExists -and (-not $dkTp -or -not (Test-Path -LiteralPath $dkTp) -or ($dkTp -ne $targetExe))) -or (-not $dkExists -and $hadDeadPubDesk)) {",
    "          if ($dkExists) { Remove-Item -LiteralPath $dkLnk -Force -ErrorAction SilentlyContinue }",
    "          $dsc = $wsh.CreateShortcut($dkLnk)",
    "          $dsc.TargetPath = $targetExe",
    "          $dsc.WorkingDirectory = $installDir",
    "          $dsc.IconLocation = \"$targetExe,0\"",
    "          $dsc.Save()",
    "        }",
    "      } catch {}",
    "    }",
    "    if (($installDir -eq $canonicalDir) -and (Test-Path -LiteralPath $legacyLowerDir) -and ($canonVer -ge $lowerVer)) {",
    "      try {",
    "        Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction Stop",
    "        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($legacyLowerDir, 'OnlyErrorDialogs', 'SendToRecycleBin')",
    "      } catch {",
    "        Remove-Item -LiteralPath $legacyLowerDir -Recurse -Force -ErrorAction SilentlyContinue",
    "      }",
    "      Write-UpdLog \"[cleanup] moved legacy lowercase dir to Recycle Bin: $legacyLowerDir\"",
    "    }",
    "  } else {",
    "    $exeProc = Start-Process -FilePath $installer -ArgumentList @('/S') -Wait -PassThru -WindowStyle Hidden",
    "    Write-UpdLog \"[nsis] finished exitCode=$($exeProc.ExitCode)\"",
    "  }",
    "  Start-Sleep -Milliseconds 400",
    "  if ($targetExe -and (Test-Path -LiteralPath $targetExe)) {",
    "    $running = Get-Process -Name 'LocalMCP' -ErrorAction SilentlyContinue",
    "    if (-not $running) {",
    "      $relaunchArgs = @()",
    "      if ($argsJson) { $relaunchArgs = @($argsJson | ConvertFrom-Json) }",
    "      if ($relaunchArgs.Count -gt 0) {",
    "        Start-Process -FilePath $targetExe -ArgumentList $relaunchArgs -WindowStyle Normal",
    "      } else {",
    "        Start-Process -FilePath $targetExe -WindowStyle Normal",
    "      }",
    "      Write-UpdLog \"[relaunch] launched $targetExe args=$($relaunchArgs -join ' ')\"",
    "    } else {",
    "      Write-UpdLog \"[relaunch] skipped because LocalMCP is already running\"",
    "    }",
    "  } else {",
    "    Write-UpdLog \"[error] targetExe missing after install: $targetExe\"",
    "  }",
    "  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue",
    "}",
    "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");
}

function spawnDetachedWindowsPsScript({ scriptPath, env = process.env, spawnFn = spawn }) {
  const vbsPath = `${scriptPath}.vbs`;
  const vbsBody = [
    'Set sh = CreateObject("WScript.Shell")',
    'sh.Run "powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & WScript.Arguments(0) & """", 0, False',
  ].join("\r\n") + "\r\n";
  fs.writeFileSync(vbsPath, vbsBody, "ascii");
  const childEnv = { ...env, __MCP_UPD_VBS: vbsPath };
  delete childEnv.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
  delete childEnv.LOCAL_MCP_BUNDLED_APP_DIR;
  const child = spawnFn("wscript.exe", ["//B", "//NoLogo", vbsPath, scriptPath], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: childEnv,
  });
  child?.unref?.();
  return { vbsPath, child };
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
  const targetExe = path.join(localAppData, "Programs", "LocalMCP", "LocalMCP.exe");
  const scriptPath = path.join(tmpDir, `localmcp-win-update-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + buildWindowsSilentUpdateScript() + "\r\n", "utf8");
  const { vbsPath } = spawnDetachedWindowsPsScript({
    scriptPath,
    spawnFn,
    env: {
      ...env,
      __MCP_UPD_PID: String(currentPid),
      __MCP_UPD_INSTALLER: installerPath,
      __MCP_UPD_TARGET_EXE: targetExe,
      __MCP_UPD_ARGS_JSON: JSON.stringify(Array.isArray(relaunchArgs) ? relaunchArgs : []),
    },
  });
  return { scriptPath, vbsPath, targetExe };
}

function buildWindowsPortableUpdateScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$targetPid = [int]$env:__MCP_UPD_PID",
    "$zipPath = $env:__MCP_UPD_ZIP",
    "$installDir = $env:__MCP_UPD_INSTALL_DIR",
    "$argsJson = $env:__MCP_UPD_ARGS_JSON",
    "$stageDir = Join-Path $env:TEMP (\"localmcp-portable-stage-\" + [DateTime]::UtcNow.Ticks)",
    "$logDir = Join-Path $installDir 'data\\.mcp-logs'",
    "New-Item -ItemType Directory -Force -Path $logDir | Out-Null",
    "$logFile = Join-Path $logDir 'win-updater.log'",
    "function Write-UpdLog([string]$msg) {",
    "  Add-Content -LiteralPath $logFile -Value (\"$([DateTime]::UtcNow.ToString('o')) $msg\") -Encoding UTF8 -ErrorAction SilentlyContinue",
    "}",
    "Write-UpdLog \"[portable] waiting for pid=$targetPid zip=$zipPath\"",
    "for ($i = 0; $i -lt 120; $i++) {",
    "  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "if ($zipPath -and (Test-Path -LiteralPath $zipPath) -and $installDir -and (Test-Path -LiteralPath $installDir)) {",
    "  try {",
    "    Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $stageDir)",
    "    $srcRoot = $stageDir",
    "    if (-not (Test-Path -LiteralPath (Join-Path $srcRoot 'LocalMCP.exe'))) {",
    "      $subExe = Get-ChildItem -LiteralPath $stageDir -Filter 'LocalMCP.exe' -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1",
    "      if ($subExe) { $srcRoot = $subExe.DirectoryName }",
    "    }",
    "    if (Test-Path -LiteralPath (Join-Path $srcRoot 'LocalMCP.exe')) {",
    "      Get-ChildItem -LiteralPath $installDir -Force -ErrorAction SilentlyContinue | ForEach-Object {",
    "        if ($_.Name -ne 'data' -and $_.Name -ne 'portable.flag') {",
    "          Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue",
    "        }",
    "      }",
    "      Get-ChildItem -LiteralPath $srcRoot -Force -ErrorAction SilentlyContinue | ForEach-Object {",
    "        if ($_.Name -ne 'data') {",
    "          Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $installDir $_.Name) -Recurse -Force -ErrorAction SilentlyContinue",
    "        }",
    "      }",
    "      $flagPath = Join-Path $installDir 'portable.flag'",
    "      if (-not (Test-Path -LiteralPath $flagPath)) { Set-Content -LiteralPath $flagPath -Value \"portable=1`n\" -Encoding UTF8 }",
    "      Write-UpdLog \"[portable] replaced app files preserving data/ in $installDir\"",
    "    } else {",
    "      Write-UpdLog \"[portable] LocalMCP.exe not found inside extracted zip\"",
    "    }",
    "  } catch {",
    "    Write-UpdLog \"[portable] update failed: $($_.Exception.Message)\"",
    "  }",
    "  Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue",
    "  Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue",
    "}",
    "$targetExe = Join-Path $installDir 'LocalMCP.exe'",
    "if (Test-Path -LiteralPath $targetExe) {",
    "  $relaunchArgs = @()",
    "  if ($argsJson) { $relaunchArgs = @($argsJson | ConvertFrom-Json) }",
    "  if ($relaunchArgs.Count -gt 0) {",
    "    Start-Process -FilePath $targetExe -ArgumentList $relaunchArgs -WindowStyle Normal",
    "  } else {",
    "    Start-Process -FilePath $targetExe -WindowStyle Normal",
    "  }",
    "}",
    "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");
}

function launchWindowsPortableUpdater({
  zipPath,
  currentPid = process.pid,
  installDir,
  relaunchArgs = [],
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  if (!zipPath || !installDir) {
    throw new Error("Missing zipPath or installDir for portable update.");
  }
  const scriptPath = path.join(tmpDir, `localmcp-win-portable-update-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + buildWindowsPortableUpdateScript() + "\r\n", "utf8");
  const { vbsPath } = spawnDetachedWindowsPsScript({
    scriptPath,
    spawnFn,
    env: {
      ...env,
      __MCP_UPD_PID: String(currentPid),
      __MCP_UPD_ZIP: zipPath,
      __MCP_UPD_INSTALL_DIR: installDir,
      __MCP_UPD_ARGS_JSON: JSON.stringify(Array.isArray(relaunchArgs) ? relaunchArgs : []),
    },
  });
  return { scriptPath, vbsPath, installDir, targetExe: path.join(installDir, "LocalMCP.exe") };
}

function healWindowsInstalledShortcuts({
  execPath = process.execPath,
  platform = process.platform,
  env = process.env,
  shellApi = null,
  dirs = {},
} = {}) {
  if (platform !== "win32" || !execPath || !shellApi || typeof shellApi.writeShortcutLink !== "function") {
    return { healed: false, reason: "unsupported" };
  }
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const canonicalDir = path.win32.normalize(path.join(localAppData, "Programs", "LocalMCP"));
  const normExec = path.win32.normalize(String(execPath));
  if (
    !normExec.toLowerCase().startsWith(`${canonicalDir.toLowerCase()}\\`) ||
    path.win32.basename(normExec).toLowerCase() !== "localmcp.exe" ||
    !fs.existsSync(execPath)
  ) {
    return { healed: false, reason: "not_canonical_installed_exe" };
  }

  const userProfile = env.USERPROFILE || os.homedir();
  const appData = env.APPDATA || path.join(userProfile, "AppData", "Roaming");
  const publicRoot = env.PUBLIC || "C:\\Users\\Public";
  const programData = env.ProgramData || "C:\\ProgramData";

  const userDesktopDir = dirs.userDesktopDir || path.join(userProfile, "Desktop");
  const userProgramsDir =
    dirs.userProgramsDir || path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
  const publicDesktopDir = dirs.publicDesktopDir || path.join(publicRoot, "Desktop");
  const publicProgramsDir =
    dirs.publicProgramsDir || path.join(programData, "Microsoft", "Windows", "Start Menu", "Programs");

  const shortcutFile = "本地智控.lnk";
  const userDesktopLnk = path.join(userDesktopDir, shortcutFile);
  const userStartMenuLnk = path.join(userProgramsDir, shortcutFile);
  const publicDesktopLnk = path.join(publicDesktopDir, shortcutFile);
  const publicStartMenuLnk = path.join(publicProgramsDir, shortcutFile);

  const inspectLnk = (lnkPath) => {
    if (!lnkPath || !fs.existsSync(lnkPath)) {
      return { exists: false, valid: false, target: "" };
    }
    try {
      const info = shellApi.readShortcutLink(lnkPath);
      const target = String(info?.target || "").trim();
      if (!target || !fs.existsSync(target)) {
        return { exists: true, valid: false, target };
      }
      const valid = path.win32.normalize(target).toLowerCase() === normExec.toLowerCase();
      return { exists: true, valid, target };
    } catch {
      return { exists: true, valid: false, target: "" };
    }
  };

  const workDir = path.dirname(execPath);
  const details = {
    target: execPath,
    cwd: workDir,
    icon: execPath,
    iconIndex: 0,
    description: "本地智控 (LocalMCP)",
    appUserModelId: "dev.localmcp.desktop",
  };

  const writeFreshShortcut = (lnkPath) => {
    fs.mkdirSync(path.dirname(lnkPath), { recursive: true });
    if (fs.existsSync(lnkPath)) {
      try {
        fs.unlinkSync(lnkPath);
      } catch {}
    }
    const ok = shellApi.writeShortcutLink(lnkPath, "create", details);
    return Boolean(ok);
  };

  const removedPublic = [];
  const removedDuplicates = [];
  const repaired = [];
  let hadBrokenPublicDesktop = false;

  for (const pubLnk of [publicDesktopLnk, publicStartMenuLnk]) {
    const st = inspectLnk(pubLnk);
    if (st.exists && !st.valid) {
      if (pubLnk === publicDesktopLnk) hadBrokenPublicDesktop = true;
      try {
        fs.unlinkSync(pubLnk);
        removedPublic.push(pubLnk);
      } catch {
        try {
          if (shellApi.writeShortcutLink(pubLnk, "replace", details)) {
            repaired.push(pubLnk);
            if (pubLnk === publicDesktopLnk) hadBrokenPublicDesktop = false;
          }
        } catch {}
      }
    }
  }

  let hadDuplicateUserDesktop = false;
  const duplicateRe = /^(?:本地智控|LocalMCP)\s*\(\d+\)\.lnk$/i;
  for (const dirPath of [userDesktopDir, userProgramsDir]) {
    if (!dirPath || !fs.existsSync(dirPath)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dirPath);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!duplicateRe.test(name)) continue;
      const dupPath = path.join(dirPath, name);
      const st = inspectLnk(dupPath);
      const isOwnedOrBroken =
        !st.target ||
        !fs.existsSync(st.target) ||
        st.valid ||
        /localmcp\.exe$/i.test(path.win32.basename(st.target));
      if (!isOwnedOrBroken) continue;
      try {
        fs.unlinkSync(dupPath);
        removedDuplicates.push(dupPath);
        if (dirPath === userDesktopDir) hadDuplicateUserDesktop = true;
      } catch {}
    }
  }

  const smState = inspectLnk(userStartMenuLnk);
  if (!smState.exists || !smState.valid) {
    try {
      if (writeFreshShortcut(userStartMenuLnk)) {
        repaired.push(userStartMenuLnk);
      }
    } catch {}
  }

  const dkState = inspectLnk(userDesktopLnk);
  if (
    (dkState.exists && !dkState.valid) ||
    (!dkState.exists && (hadBrokenPublicDesktop || hadDuplicateUserDesktop))
  ) {
    try {
      if (writeFreshShortcut(userDesktopLnk)) {
        repaired.push(userDesktopLnk);
      }
    } catch {}
  }

  return {
    healed: repaired.length > 0 || removedPublic.length > 0 || removedDuplicates.length > 0,
    repaired,
    removedPublic,
    removedDuplicates,
  };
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
    "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  const scriptPath = path.join(tmpDir, `localmcp-legacy-cleanup-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + psLines + "\r\n", "utf8");
  const { vbsPath } = spawnDetachedWindowsPsScript({
    scriptPath,
    spawnFn,
    env: {
      ...env,
      __MCP_LEGACY_UNINST: legacyUninstaller,
      __MCP_CURRENT_EXE: execPath,
      __MCP_CLEANUP_FLAG: flagPath,
    },
  });
  return { triggered: true, scriptPath, vbsPath, legacyUninstaller };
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
  const canonicalDirHost = path.join(localAppData, "Programs", "LocalMCP");
  const canonicalDirWin = path.win32.normalize(canonicalDirHost);
  const legacyLowerHost = path.join(localAppData, "Programs", "local-mcp");
  const legacyLowerWin = path.win32.normalize(legacyLowerHost);
  const normExec = path.win32.normalize(String(execPath)).toLowerCase();
  if (!normExec.startsWith(`${canonicalDirWin.toLowerCase()}\\`)) {
    return { triggered: false, reason: "not_running_in_canonical_dir" };
  }
  if (!fs.existsSync(legacyLowerHost) && !fs.existsSync(legacyLowerWin)) {
    return { triggered: false, reason: "no_legacy_lowercase_user_dir" };
  }
  try {
    const curPkg = JSON.parse(fs.readFileSync(path.join(canonicalDirHost, "resources", "app", "package.json"), "utf8"));
    const legPkg = JSON.parse(fs.readFileSync(path.join(legacyLowerHost, "resources", "app", "package.json"), "utf8"));
    if (curPkg?.version && legPkg?.version && compareSemver(legPkg.version, curPkg.version) > 0) {
      return { triggered: false, reason: "legacy_dir_has_newer_version" };
    }
  } catch {}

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
    "          if ($sc.TargetPath -match '(?i)Programs\\\\local-mcp\\\\LocalMCP\\.exe$') {",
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
    "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");

  const scriptPath = path.join(tmpDir, `localmcp-legacy-nsis-cleanup-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + psLines + "\r\n", "utf8");
  const { vbsPath } = spawnDetachedWindowsPsScript({
    scriptPath,
    spawnFn,
    env: {
      ...env,
      __MCP_LEGACY_NSIS_DIR: legacyLowerWin,
      __MCP_CURRENT_EXE: execPath,
    },
  });
  return { triggered: true, scriptPath, vbsPath, legacyDir: legacyLowerWin };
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
    "LAUNCH_APP=\"$__MCP_UPD_APP\"",
    "if /usr/bin/ditto -x -k \"$__MCP_UPD_ZIP\" \"$__MCP_UPD_STAGE\"; then",
    "  NEW_APP=$(find \"$__MCP_UPD_STAGE\" -maxdepth 2 -name '*.app' -type d | head -n 1)",
    "  if [ -n \"$NEW_APP\" ] && [ -d \"$NEW_APP/Contents/MacOS\" ]; then",
    "    /usr/bin/xattr -cr \"$NEW_APP\" 2>/dev/null || true",
    "    TARGET_APP=\"$__MCP_UPD_APP\"",
    "    NEW_BASE=$(basename \"$NEW_APP\")",
    "    OLD_BASE=$(basename \"$__MCP_UPD_APP\")",
    "    APP_PARENT=$(dirname \"$__MCP_UPD_APP\")",
    "    if [ \"$OLD_BASE\" = \"本地智控.app\" ] && [ \"$NEW_BASE\" = \"LocalMCP.app\" ]; then",
    "      TARGET_APP=\"${APP_PARENT}/LocalMCP.app\"",
    "    fi",
    "    BACKUP_OLD=\"${__MCP_UPD_APP}.bak.$$\"",
    "    BACKUP_TGT=\"\"",
    "    OLD_MOVED=0",
    "    TGT_MOVED=0",
    "    rm -rf \"$BACKUP_OLD\"",
    "    if [ ! -e \"$__MCP_UPD_APP\" ] || mv \"$__MCP_UPD_APP\" \"$BACKUP_OLD\"; then",
    "      [ -d \"$BACKUP_OLD\" ] && OLD_MOVED=1",
    "      if [ \"$TARGET_APP\" != \"$__MCP_UPD_APP\" ] && [ -e \"$TARGET_APP\" ]; then",
    "        BACKUP_TGT=\"${TARGET_APP}.bak.$$\"",
    "        rm -rf \"$BACKUP_TGT\"",
    "        if mv \"$TARGET_APP\" \"$BACKUP_TGT\"; then",
    "          TGT_MOVED=1",
    "        fi",
    "      fi",
    "      if mv \"$NEW_APP\" \"$TARGET_APP\" 2>/dev/null || /usr/bin/ditto \"$NEW_APP\" \"$TARGET_APP\"; then",
    "        /usr/bin/xattr -cr \"$TARGET_APP\" 2>/dev/null || true",
    "        rm -rf \"$BACKUP_OLD\"",
    "        [ -n \"$BACKUP_TGT\" ] && rm -rf \"$BACKUP_TGT\"",
    "        LAUNCH_APP=\"$TARGET_APP\"",
    "      else",
    "        rm -rf \"$TARGET_APP\"",
    "        if [ \"$TGT_MOVED\" = \"1\" ] && [ -d \"$BACKUP_TGT\" ]; then",
    "          mv \"$BACKUP_TGT\" \"$TARGET_APP\"",
    "        fi",
    "        if [ \"$OLD_MOVED\" = \"1\" ] && [ -d \"$BACKUP_OLD\" ]; then",
    "          mv \"$BACKUP_OLD\" \"$__MCP_UPD_APP\"",
    "        fi",
    "        LAUNCH_APP=\"$__MCP_UPD_APP\"",
    "      fi",
    "    fi",
    "  fi",
    "fi",
    "rm -rf \"$__MCP_UPD_STAGE\" \"$__MCP_UPD_ZIP\"",
    "if [ -d \"$LAUNCH_APP\" ]; then",
    "  if [ \"$__MCP_UPD_SILENT\" = \"1\" ] && [ \"$__MCP_UPD_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -g -j -a \"$LAUNCH_APP\" --args --hot-relaunch --silent --reconnect-once",
    "  elif [ \"$__MCP_UPD_SILENT\" = \"1\" ]; then",
    "    /usr/bin/open -g -j -a \"$LAUNCH_APP\" --args --hot-relaunch --silent",
    "  elif [ \"$__MCP_UPD_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -a \"$LAUNCH_APP\" --args --hot-relaunch --show-window --reconnect-once",
    "  else",
    "    /usr/bin/open -a \"$LAUNCH_APP\" --args --hot-relaunch --show-window",
    "  fi",
    "fi",
    "for v in /Volumes/本地智控* /Volumes/LocalMCP*; do",
    "  if [ -d \"$v\" ]; then",
    "    case \"$LAUNCH_APP\" in",
    "      \"$v\"/*) continue ;;",
    "    esac",
    "    /usr/bin/hdiutil detach \"$v\" -quiet 2>/dev/null || true",
    "  fi",
    "done",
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
  const childEnv = {
    ...env,
    __MCP_UPD_PID: String(currentPid),
    __MCP_UPD_ZIP: zipPath,
    __MCP_UPD_APP: appBundlePath,
    __MCP_UPD_STAGE: stageDir,
    __MCP_UPD_SILENT: args.includes("--silent") ? "1" : "0",
    __MCP_UPD_RECONNECT: args.includes("--reconnect-once") ? "1" : "0",
  };
  delete childEnv.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
  delete childEnv.LOCAL_MCP_BUNDLED_APP_DIR;
  const child = spawnFn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env: childEnv,
  });
  child?.unref?.();
  return { scriptPath, stageDir, appBundlePath };
}

function buildMacAppRelaunchScript() {
  return [
    "#!/bin/sh",
    "i=0",
    "while [ \"$i\" -lt 80 ]; do",
    "  if ! kill -0 \"$__MCP_REL_PID\" 2>/dev/null; then",
    "    break",
    "  fi",
    "  sleep 0.15",
    "  i=$((i + 1))",
    "done",
    "sleep 0.2",
    "if [ -d \"$__MCP_REL_APP\" ]; then",
    "  if [ \"$__MCP_REL_SILENT\" = \"1\" ] && [ \"$__MCP_REL_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -n -g -j -a \"$__MCP_REL_APP\" --args --hot-relaunch --silent --reconnect-once",
    "  elif [ \"$__MCP_REL_SILENT\" = \"1\" ]; then",
    "    /usr/bin/open -n -g -j -a \"$__MCP_REL_APP\" --args --hot-relaunch --silent",
    "  elif [ \"$__MCP_REL_RECONNECT\" = \"1\" ]; then",
    "    /usr/bin/open -n -a \"$__MCP_REL_APP\" --args --hot-relaunch --show-window --reconnect-once",
    "  else",
    "    /usr/bin/open -n -a \"$__MCP_REL_APP\" --args --hot-relaunch --show-window",
    "  fi",
    "fi",
    "rm -f \"$0\"",
  ].join("\n");
}

function launchMacAppRelaunch({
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
  const scriptPath = path.join(tmpDir, `localmcp-mac-relaunch-${Date.now()}.sh`);
  fs.writeFileSync(scriptPath, buildMacAppRelaunchScript() + "\n", { encoding: "utf8", mode: 0o700 });
  fs.chmodSync(scriptPath, 0o700);
  const args = Array.isArray(relaunchArgs) ? relaunchArgs : [];
  const childEnv = {
    ...env,
    __MCP_REL_PID: String(currentPid),
    __MCP_REL_APP: appBundlePath,
    __MCP_REL_SILENT: args.includes("--silent") ? "1" : "0",
    __MCP_REL_RECONNECT: args.includes("--reconnect-once") ? "1" : "0",
  };
  delete childEnv.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
  delete childEnv.LOCAL_MCP_BUNDLED_APP_DIR;
  const child = spawnFn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env: childEnv,
  });
  child?.unref?.();
  return { scriptPath, appBundlePath };
}

function buildWindowsUninstallScript() {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$targetPid = [int]$env:__MCP_UNINST_PID",
    "$installDir = ([string]$env:__MCP_UNINST_INSTALL_DIR).Trim().TrimEnd('\\')",
    "$dataDir = ([string]$env:__MCP_UNINST_DATA_DIR).Trim().TrimEnd('\\')",
    "$purgeAll = $env:__MCP_UNINST_PURGE -eq '1'",
    "for ($i = 0; $i -lt 120; $i++) {",
    "  if ($targetPid -le 0 -or -not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) { break }",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "if ($installDir) {",
    "  $normPrefix = $installDir.ToLowerInvariant() + '\\'",
    "  foreach ($procName in @('LocalMCP', 'cloudflared', 'Everything', 'cua-driver')) {",
    "    Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object {",
    "      $procPath = ''",
    "      try { $procPath = [string]$_.Path } catch {}",
    "      if ($procPath -and $procPath.ToLowerInvariant().StartsWith($normPrefix)) {",
    "        Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue",
    "      }",
    "    }",
    "  }",
    "}",
    "Start-Sleep -Milliseconds 300",
    "if ($purgeAll -and $dataDir -and (Test-Path -LiteralPath $dataDir)) {",
    "  Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction SilentlyContinue",
    "}",
    "$msiCode = ''",
    "$regRoots = @(",
    "  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',",
    "  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',",
    "  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'",
    ")",
    "$normInstall = $installDir.ToLowerInvariant()",
    "foreach ($root in $regRoots) {",
    "  if ($msiCode) { break }",
    "  Get-ChildItem -Path $root -ErrorAction SilentlyContinue | ForEach-Object {",
    "    if ($msiCode) { return }",
    "    $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue",
    "    if (-not $props) { return }",
    "    $loc = ([string]$props.InstallLocation).Trim().Trim('\"').TrimEnd('\\').ToLowerInvariant()",
    "    $disp = ([string]$props.DisplayName).Trim()",
    "    $uninst = ([string]$props.UninstallString).Trim()",
    "    $matched = ($normInstall -and $loc -eq $normInstall) -or ($disp -eq '本地智控') -or ($disp -eq 'LocalMCP')",
    "    if (-not $matched) { return }",
    "    $isMsi = ($props.WindowsInstaller -eq 1) -or ($uninst -match '(?i)msiexec')",
    "    if (-not $isMsi) { return }",
    "    if ($_.PSChildName -match '^\\{[0-9A-Fa-f-]+\\}$') {",
    "      $msiCode = $_.PSChildName",
    "    } elseif ($uninst -match '(\\{[0-9A-Fa-f-]+\\})') {",
    "      $msiCode = $Matches[1]",
    "    }",
    "  }",
    "}",
    "if ($msiCode) {",
    "  Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/x', $msiCode, '/qb-', '/norestart') -Wait",
    "} elseif ($installDir -and (Test-Path -LiteralPath $installDir)) {",
    "  $nsisUninst = Get-ChildItem -LiteralPath $installDir -Filter 'Uninstall *.exe' -File -ErrorAction SilentlyContinue | Select-Object -First 1",
    "  if ($nsisUninst) {",
    "    Start-Process -FilePath $nsisUninst.FullName -ArgumentList @('/S') -Wait -WindowStyle Hidden",
    "  }",
    "}",
    "if ($purgeAll -and $dataDir -and (Test-Path -LiteralPath $dataDir)) {",
    "  Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction SilentlyContinue",
    "}",
    "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
    "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
  ].join("\r\n");
}

function launchWindowsUninstallScript({
  currentPid = process.pid,
  installDir = "",
  dataDir = "",
  purgeAllData = false,
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  const scriptPath = path.join(tmpDir, `localmcp-win-uninstall-${Date.now()}.ps1`);
  fs.writeFileSync(scriptPath, "\uFEFF" + buildWindowsUninstallScript() + "\r\n", "utf8");
  const { vbsPath } = spawnDetachedWindowsPsScript({
    scriptPath,
    spawnFn,
    env: {
      ...env,
      __MCP_UNINST_PID: String(currentPid),
      __MCP_UNINST_INSTALL_DIR: String(installDir || ""),
      __MCP_UNINST_DATA_DIR: String(dataDir || ""),
      __MCP_UNINST_PURGE: purgeAllData ? "1" : "0",
    },
  });
  return { scriptPath, vbsPath, installDir, dataDir, purgeAllData: Boolean(purgeAllData) };
}

function buildMacUninstallScript() {
  return [
    "#!/bin/sh",
    "i=0",
    "while [ \"$i\" -lt 120 ]; do",
    "  if [ -z \"$__MCP_UNINST_PID\" ] || ! kill -0 \"$__MCP_UNINST_PID\" 2>/dev/null; then",
    "    break",
    "  fi",
    "  sleep 0.25",
    "  i=$((i + 1))",
    "done",
    "if [ \"$__MCP_UNINST_PURGE\" = \"1\" ] && [ -n \"$__MCP_UNINST_DATA_DIR\" ] && [ -e \"$__MCP_UNINST_DATA_DIR\" ]; then",
    "  rm -rf \"$__MCP_UNINST_DATA_DIR\"",
    "fi",
    "if [ -n \"$__MCP_UNINST_APP\" ] && [ -d \"$__MCP_UNINST_APP\" ]; then",
    "  mkdir -p \"$HOME/.Trash\"",
    "  APP_BASE=$(basename \"$__MCP_UNINST_APP\")",
    "  TRASH_DEST=\"$HOME/.Trash/$APP_BASE\"",
    "  if [ -e \"$TRASH_DEST\" ]; then",
    "    STAMP=$(date +%Y%m%d%H%M%S)",
    "    STEM=${APP_BASE%.app}",
    "    TRASH_DEST=\"$HOME/.Trash/${STEM}-${STAMP}.app\"",
    "  fi",
    "  mv \"$__MCP_UNINST_APP\" \"$TRASH_DEST\" 2>/dev/null || true",
    "fi",
    "for v in /Volumes/本地智控* /Volumes/LocalMCP*; do",
    "  if [ -d \"$v\" ]; then",
    "    /usr/bin/hdiutil detach \"$v\" -quiet 2>/dev/null || true",
    "  fi",
    "done",
    "rm -f \"$0\"",
  ].join("\n");
}

function launchMacUninstallScript({
  currentPid = process.pid,
  appBundlePath,
  dataDir = "",
  purgeAllData = false,
  env = process.env,
  spawnFn = spawn,
  tmpDir = os.tmpdir(),
}) {
  if (!appBundlePath) {
    throw new Error("Unable to resolve current macOS .app bundle path.");
  }
  const scriptPath = path.join(tmpDir, `localmcp-mac-uninstall-${Date.now()}.sh`);
  fs.writeFileSync(scriptPath, buildMacUninstallScript() + "\n", { encoding: "utf8", mode: 0o700 });
  fs.chmodSync(scriptPath, 0o700);
  const child = spawnFn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: "ignore",
    env: {
      ...env,
      __MCP_UNINST_PID: String(currentPid),
      __MCP_UNINST_APP: String(appBundlePath),
      __MCP_UNINST_DATA_DIR: String(dataDir || ""),
      __MCP_UNINST_PURGE: purgeAllData ? "1" : "0",
    },
  });
  child?.unref?.();
  return { scriptPath, appBundlePath, dataDir, purgeAllData: Boolean(purgeAllData) };
}

module.exports = {
  compareSemver,
  computeRuntimeAbi,
  computeMainProcessHash,
  getHotUpdatePaths,
  safeRemoveDirSync,
  removeLinkOrDir,
  removeTreeSafe,
  unlinkJunctionOrSymlink,
  detachNestedSymlinks,
  cleanupLegacyHotUpdateArtifacts,
  isSafeIdleWindow,
  isLegacyProgramFilesInstall,
  resolveMacAppBundlePath,
  isRunningFromMacDmgVolume,
  resolveMacDmgVolumePath,
  ejectMountedLocalMcpDmgs,
  buildMacMoveFromDmgScript,
  launchMacDmgMoveToApplications,
  writeReconnectMarker,
  consumeReconnectMarker,
  writePostUpdateMarker,
  consumePostUpdateMarker,
  spawnDetachedWindowsPsScript,
  buildWindowsSilentUpdateScript,
  launchWindowsSilentInstaller,
  buildWindowsPortableUpdateScript,
  launchWindowsPortableUpdater,
  healWindowsInstalledShortcuts,
  cleanupLegacyProgramFilesInstall,
  cleanupLegacyNsisUserInstall,
  buildMacSilentUpdateScript,
  launchMacSilentInstaller,
  buildMacAppRelaunchScript,
  launchMacAppRelaunch,
  buildWindowsUninstallScript,
  launchWindowsUninstallScript,
  buildMacUninstallScript,
  launchMacUninstallScript,
};
