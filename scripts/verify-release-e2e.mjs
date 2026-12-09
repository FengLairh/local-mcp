import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const hotUpdater = require("../desktop/hot-updater.cjs");

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const opts = {
    platform: process.platform,
    appDir: "",
    exe: "",
    msi: "",
    patchZip: "",
    patchManifest: "",
    testMsiUpgrade: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--platform") opts.platform = String(argv[++i] || "").trim();
    else if (a === "--app-dir") opts.appDir = path.resolve(argv[++i]);
    else if (a === "--exe") opts.exe = path.resolve(argv[++i]);
    else if (a === "--msi") opts.msi = path.resolve(argv[++i]);
    else if (a === "--patch-zip") opts.patchZip = path.resolve(argv[++i]);
    else if (a === "--patch-manifest") opts.patchManifest = path.resolve(argv[++i]);
    else if (a === "--test-msi-upgrade") opts.testMsiUpgrade = true;
  }
  return opts;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export function verifyRendererDistIntegrity(appDir, label = "appDir") {
  const distDir = path.join(appDir, "desktop", "renderer-dist");
  const indexHtmlPath = path.join(distDir, "index.html");
  const assetsDir = path.join(distDir, "assets");
  assert.ok(fs.existsSync(indexHtmlPath), `[${label}] Missing renderer index.html: ${indexHtmlPath}`);
  assert.ok(fs.existsSync(assetsDir), `[${label}] Missing renderer assets dir: ${assetsDir}`);

  const assetFiles = fs.readdirSync(assetsDir);
  const indexJsFiles = assetFiles.filter((f) => /^index-[A-Za-z0-9_-]+\.js$/.test(f));
  const indexCssFiles = assetFiles.filter((f) => /^index-[A-Za-z0-9_-]+\.css$/.test(f));
  assert.equal(
    indexJsFiles.length,
    1,
    `[${label}] Expected exactly 1 index-*.js in renderer-dist/assets, found ${indexJsFiles.length}: ${indexJsFiles.join(", ")}`
  );
  assert.equal(
    indexCssFiles.length,
    1,
    `[${label}] Expected exactly 1 index-*.css in renderer-dist/assets, found ${indexCssFiles.length}: ${indexCssFiles.join(", ")}`
  );

  const html = fs.readFileSync(indexHtmlPath, "utf8");
  const refs = [...html.matchAll(/(?:src|href)="\.\/assets\/([^"?#]+)"/g)].map((m) => m[1]);
  assert.ok(refs.length >= 2, `[${label}] index.html has unexpectedly few ./assets/ references (${refs.length})`);
  for (const relAsset of refs) {
    const full = path.join(assetsDir, relAsset);
    assert.ok(fs.existsSync(full), `[${label}] index.html references missing asset: ${relAsset}`);
    assert.ok(fs.statSync(full).size > 0, `[${label}] index.html references empty asset: ${relAsset}`);
  }
  assert.ok(
    refs.includes(indexJsFiles[0]),
    `[${label}] index.html (${refs.join(", ")}) does not point to sole bundle ${indexJsFiles[0]}`
  );
  console.log(`[verify-e2e] OK renderer-dist integrity (${label}): ${indexJsFiles[0]}, ${indexCssFiles[0]}`);
}

export async function verifyPackagedServerBoot({ exePath, appDir, expectedVersion, label = "packaged" }) {
  assert.ok(fs.existsSync(exePath), `[${label}] Missing executable: ${exePath}`);
  const serverEntry = path.join(appDir, "src", "server.js");
  assert.ok(fs.existsSync(serverEntry), `[${label}] Missing server.js: ${serverEntry}`);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-e2e-boot-"));
  const port = await getFreePort();
  let stderrBuf = "";
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    PORT: String(port),
    HOST: "127.0.0.1",
    CONNECTION_MODE: "local",
    SECRET_KEY: "12345678-1234-4234-8234-1234567890ab",
    LOCAL_CONTROL_ROOTS: tmpRoot,
    ALLOW_WRITES: "0",
    ALLOW_SHELL: "0",
    ALLOW_AGENTS: "0",
  };
  delete childEnv.LOCAL_MCP_HOT_OVERRIDE_ACTIVE;
  delete childEnv.LOCAL_MCP_BUNDLED_APP_DIR;

  const child = spawn(exePath, [serverEntry], {
    cwd: tmpRoot,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stderr?.on("data", (chunk) => {
    stderrBuf += String(chunk);
  });

  try {
    const deadline = Date.now() + 12000;
    let health = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`[${label}] Server exited early (code=${child.exitCode}):\n${stderrBuf}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          health = await res.json();
          break;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(health && health.ok === true, `[${label}] /health did not become ready within 12s.\n${stderrBuf}`);
    assert.equal(
      health.version,
      expectedVersion,
      `[${label}] /health version mismatch: expected ${expectedVersion}, got ${health.version}`
    );
    console.log(`[verify-e2e] OK ${label} server boot via ${path.basename(exePath)} -> /health v${health.version}`);
  } finally {
    try {
      child.kill("SIGTERM");
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try {
      if (child.exitCode === null) child.kill("SIGKILL");
    } catch {}
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  }
}

export async function verifyHotPatchE2E({
  exePath,
  bundledAppDir,
  patchZipPath,
  patchManifestPath,
  expectedVersion,
}) {
  assert.ok(fs.existsSync(patchZipPath), `Missing patch zip: ${patchZipPath}`);
  assert.ok(fs.existsSync(patchManifestPath), `Missing patch manifest: ${patchManifestPath}`);

  const zipBuffer = fs.readFileSync(patchZipPath);
  const actualSha = createHash("sha256").update(zipBuffer).digest("hex");
  const manifest = JSON.parse(fs.readFileSync(patchManifestPath, "utf8"));
  assert.equal(manifest.version, expectedVersion, "patch-manifest version mismatch");
  assert.equal(manifest.patchSha256, actualSha, "patch-manifest SHA-256 mismatch");
  assert.ok(manifest.mainProcessHash && manifest.mainProcessHash.length >= 12, "patch-manifest missing mainProcessHash");

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-e2e-hotpatch-"));
  try {
    const staged = hotUpdater.stageHotPatch({
      zipBuffer,
      expectedSha256: manifest.patchSha256,
      targetVersion: "99.99.99",
      expectedRuntimeAbi: manifest.runtimeAbi,
      currentVersion: "0.0.1",
      currentRuntimeAbi: manifest.runtimeAbi,
      dataDir: tmpDataDir,
      bundledAppDir,
    });
    assert.equal(hotUpdater.computeMainProcessHash(staged.appDir), manifest.mainProcessHash);
    verifyRendererDistIntegrity(staged.appDir, "hot-patch");
    await verifyPackagedServerBoot({
      exePath,
      appDir: staged.appDir,
      expectedVersion,
      label: "hot-patch+junction",
    });
  } finally {
    try {
      hotUpdater.safeRemoveDirSync(tmpDataDir);
    } catch {}
  }
}

export async function verifyWindowsDetachedSurvival() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-e2e-wscript-"));
  const psPath = path.join(tmpDir, "survive-test.ps1");
  const vbsPath = `${psPath}.vbs`;
  const markerPath = path.join(tmpDir, "survived.txt");
  const launcherPath = path.join(tmpDir, "parent-exit.cjs");

  try {
    const psBody = [
      "Start-Sleep -Milliseconds 700",
      "Set-Content -LiteralPath $env:__SURVIVE_MARKER -Value 'SURVIVED_OK' -Encoding UTF8",
      "if ($env:__MCP_UPD_VBS) { Remove-Item -LiteralPath $env:__MCP_UPD_VBS -Force -ErrorAction SilentlyContinue }",
      "Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue",
    ].join("\r\n");
    fs.writeFileSync(psPath, "\uFEFF" + psBody + "\r\n", "utf8");

    const hotUpdaterPath = path.join(ROOT_DIR, "desktop", "hot-updater.cjs");
    fs.writeFileSync(
      launcherPath,
      [
        `const { spawnDetachedWindowsPsScript } = require(${JSON.stringify(hotUpdaterPath)});`,
        `spawnDetachedWindowsPsScript({ scriptPath: ${JSON.stringify(psPath)}, env: { ...process.env, __SURVIVE_MARKER: ${JSON.stringify(markerPath)} } });`,
        "setTimeout(() => process.exit(0), 150);",
      ].join("\n"),
      "utf8"
    );

    execFileSync(process.execPath, [launcherPath], { timeout: 5000, windowsHide: true });

    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !fs.existsSync(markerPath)) {
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(fs.existsSync(markerPath), "Detached Windows PowerShell script did not survive parent process exit!");
    assert.equal(fs.readFileSync(markerPath, "utf8").trim(), "SURVIVED_OK");

    for (let i = 0; i < 15 && (fs.existsSync(psPath) || fs.existsSync(vbsPath)); i += 1) {
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(fs.existsSync(vbsPath), false, "Temporary .vbs launcher should self-delete");
    console.log("[verify-e2e] OK Windows wscript detached PowerShell survived parent exit & cleaned up");
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

export function verifyMsiDatabaseTables(msiPath, expectedVersion) {
  assert.ok(fs.existsSync(msiPath), `Missing MSI: ${msiPath}`);
  const tmpCopy = path.join(os.tmpdir(), `verify-msi-${Date.now()}.msi`);
  fs.copyFileSync(msiPath, tmpCopy);
  try {
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      "$inst = New-Object -ComObject WindowsInstaller.Installer",
      "function Invoke-Com($obj, [string]$name, [string]$kind, [object[]]$argsList) {",
      "  $flags = [System.Reflection.BindingFlags]::$kind",
      "  return $obj.GetType().InvokeMember($name, $flags, $null, $obj, $argsList)",
      "}",
      "$db = Invoke-Com $inst 'OpenDatabase' 'InvokeMethod' @([string]$env:__VERIFY_MSI, [int]0)",
      "function Get-Scalar([string]$sql) {",
      "  $v = Invoke-Com $db 'OpenView' 'InvokeMethod' @([string]$sql)",
      "  $null = Invoke-Com $v 'Execute' 'InvokeMethod' $null",
      "  $r = Invoke-Com $v 'Fetch' 'InvokeMethod' $null",
      "  $val = if ($r) { [string](Invoke-Com $r 'StringData' 'GetProperty' @([int]1)) } else { '' }",
      "  $null = Invoke-Com $v 'Close' 'InvokeMethod' $null",
      "  return $val",
      "}",
      "$ver = Get-Scalar 'SELECT `Value` FROM `Property` WHERE `Property`=''ProductVersion'''",
      "$repSeqStr = Get-Scalar 'SELECT `Sequence` FROM `InstallExecuteSequence` WHERE `Action`=''RemoveExistingProducts'''",
      "$ifSeqStr  = Get-Scalar 'SELECT `Sequence` FROM `InstallExecuteSequence` WHERE `Action`=''InstallFiles'''",
      "$repSeq = if ($repSeqStr) { [int]$repSeqStr } else { -1 }",
      "$ifSeq  = if ($ifSeqStr) { [int]$ifSeqStr } else { -1 }",
      "$findEvt = Get-Scalar 'SELECT `Argument` FROM `ControlEvent` WHERE `Dialog_`=''WelcomeDlg'' AND `Control_`=''Next'' AND `Event`=''DoAction'' AND `Argument`=''FindRelatedProducts'''",
      "[PSCustomObject]@{ ProductVersion = $ver; RemoveExistingProductsSeq = $repSeq; InstallFilesSeq = $ifSeq; WelcomeFindRelated = $findEvt } | ConvertTo-Json -Compress",
    ].join("\n");

    const raw = execFileSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { encoding: "utf8", windowsHide: true, env: { ...process.env, __VERIFY_MSI: tmpCopy } }
    ).trim();
    const info = JSON.parse(raw);
    assert.ok(
      String(info.ProductVersion).startsWith(expectedVersion),
      `MSI ProductVersion (${info.ProductVersion}) does not match ${expectedVersion}`
    );
    assert.ok(
      info.RemoveExistingProductsSeq > 0 && info.RemoveExistingProductsSeq < info.InstallFilesSeq,
      `MSI RemoveExistingProducts (${info.RemoveExistingProductsSeq}) must run BEFORE InstallFiles (${info.InstallFilesSeq}) (afterInstallInitialize)`
    );
    assert.equal(
      info.WelcomeFindRelated,
      "FindRelatedProducts",
      "MSI WelcomeDlg Next must trigger FindRelatedProducts for single-user upgrade detection"
    );
    console.log(
      `[verify-e2e] OK MSI tables: ProductVersion=${info.ProductVersion}, RemoveExistingProducts(${info.RemoveExistingProductsSeq}) < InstallFiles(${info.InstallFilesSeq}), WelcomeFindRelated=OK`
    );
  } finally {
    try {
      fs.rmSync(tmpCopy, { force: true });
    } catch {}
  }
}

export function verifyMsiInPlaceUpgradeOnCi(msiPath, expectedVersion) {
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$newMsi = $env:__NEW_MSI",
    "$expVer = $env:__EXP_VER",
    "$canonicalDir = Join-Path $env:LOCALAPPDATA 'Programs\\LocalMCP'",
    "$prevMsi = Join-Path $env:TEMP 'localmcp-prev-ci.msi'",
    "$downloadedPrev = $false",
    "$sw = [System.Diagnostics.Stopwatch]::StartNew()",
    "try {",
    "  $headers = @{ 'User-Agent' = 'LocalMCP-Release-E2E' }",
    "  if ($env:GITHUB_TOKEN) { $headers['Authorization'] = \"Bearer $($env:GITHUB_TOKEN)\" }",
    "  $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/ssesweb/local-mcp/releases/latest' -Headers $headers -TimeoutSec 20",
    "  $asset = $rel.assets | Where-Object { $_.name -match '^LocalMCP-[0-9]+\\.[0-9]+\\.[0-9]+-win-x64\\.msi$' } | Select-Object -First 1",
    "  if ($asset) {",
    "    Write-Host \"[verify-e2e] Downloading previous release MSI $($asset.name) ($([math]::Round($asset.size / 1MB, 1)) MB)...\"",
    "    [Console]::Out.Flush()",
    "    $curlExe = Join-Path $env:SystemRoot 'System32\\curl.exe'",
    "    if (Test-Path $curlExe) {",
    "      & $curlExe -fsSL --retry 2 --connect-timeout 15 --max-time 90 -o $prevMsi $asset.browser_download_url",
    "      if ($LASTEXITCODE -ne 0) { Remove-Item -LiteralPath $prevMsi -Force -ErrorAction SilentlyContinue }",
    "    } else {",
    "      Invoke-WebRequest -UseBasicParsing -Uri $asset.browser_download_url -OutFile $prevMsi -TimeoutSec 90",
    "    }",
    "    if ((Test-Path $prevMsi) -and ((Get-Item $prevMsi).Length -gt 20MB)) {",
    "      $downloadedPrev = $true",
    "      Write-Host \"[verify-e2e] Downloaded $($asset.name) in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s\"",
    "      [Console]::Out.Flush()",
    "    }",
    "  }",
    "} catch {",
    "  Write-Host \"[verify-e2e] Previous MSI download skipped ($($_.Exception.Message)); falling back to same-version upgrade seed\"",
    "  [Console]::Out.Flush()",
    "}",
    "$seedMsi = if ($downloadedPrev) { $prevMsi } else { $newMsi }",
    "$sw.Restart()",
    "Write-Host \"[verify-e2e] Seeding initial MSI install from $(Split-Path $seedMsi -Leaf)...\"",
    "[Console]::Out.Flush()",
    "$p1 = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('\"' + $seedMsi + '\"'), '/qn', '/norestart') -Wait -PassThru -WindowStyle Hidden",
    "Write-Host \"[verify-e2e] Seed MSI install finished in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s (exit=$($p1.ExitCode))\"",
    "[Console]::Out.Flush()",
    "if ($p1.ExitCode -ne 0 -and $p1.ExitCode -ne 3010) { throw \"Initial MSI install failed with exit code $($p1.ExitCode)\" }",
    "Get-Process -Name 'LocalMCP' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "$seedIndexHtml = Join-Path $canonicalDir 'resources\\app\\desktop\\renderer-dist\\index.html'",
    "if (Test-Path $seedIndexHtml) {",
    "  Add-Content -LiteralPath $seedIndexHtml -Value '<!-- STALE_PRE_UPGRADE_MARKER -->' -Encoding UTF8",
    "}",
    "$sw.Restart()",
    "Write-Host \"[verify-e2e] Running in-place MSI upgrade to v$expVer...\"",
    "[Console]::Out.Flush()",
    "$p2 = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('\"' + $newMsi + '\"'), '/qn', '/norestart') -Wait -PassThru -WindowStyle Hidden",
    "Write-Host \"[verify-e2e] In-place MSI upgrade finished in $([math]::Round($sw.Elapsed.TotalSeconds, 1))s (exit=$($p2.ExitCode))\"",
    "[Console]::Out.Flush()",
    "if ($p2.ExitCode -ne 0 -and $p2.ExitCode -ne 3010) { throw \"In-place MSI upgrade failed with exit code $($p2.ExitCode)\" }",
    "Get-Process -Name 'LocalMCP' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "if ((Test-Path $seedIndexHtml) -and ((Get-Content -LiteralPath $seedIndexHtml -Raw -Encoding UTF8) -match 'STALE_PRE_UPGRADE_MARKER')) {",
    "  throw \"MSI upgrade failed to replace modified unversioned index.html in $canonicalDir\"",
    "}",
    "$installedPkg = Join-Path $canonicalDir 'resources\\app\\package.json'",
    "if (-not (Test-Path $installedPkg)) { throw \"Canonical install package.json missing at $installedPkg\" }",
    "$instVer = (Get-Content $installedPkg -Raw -Encoding UTF8 | ConvertFrom-Json).version",
    "if ($instVer -ne $expVer) { throw \"Installed version mismatch after MSI upgrade: expected $expVer, got $instVer\" }",
    "$msiEntries = @()",
    "foreach ($hive in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall')) {",
    "  Get-ChildItem -Path $hive -ErrorAction SilentlyContinue | ForEach-Object {",
    "    $pr = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue",
    "    if ($pr -and $pr.WindowsInstaller -eq 1 -and ($pr.DisplayName -match 'LocalMCP|本地智控')) { $msiEntries += $pr }",
    "  }",
    "}",
    "if ($msiEntries.Count -ne 1) { throw \"Expected exactly 1 MSI Uninstall registration after upgrade, found $($msiEntries.Count)\" }",
    "Remove-Item -LiteralPath $prevMsi -Force -ErrorAction SilentlyContinue",
    "Write-Host \"[verify-e2e] OK MSI in-place upgrade verified: v$instVer in $canonicalDir (1 clean Uninstall entry)\"",
    "[Console]::Out.Flush()",
  ].join("\n");

  execFileSync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps],
    {
      stdio: "inherit",
      windowsHide: true,
      timeout: 480000,
      env: { ...process.env, __NEW_MSI: msiPath, __EXP_VER: expectedVersion },
    }
  );

  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const installedAppDir = path.join(localAppData, "Programs", "LocalMCP", "resources", "app");
  verifyRendererDistIntegrity(installedAppDir, "msi-upgraded-install");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const expectedVersion = String(pkg.version || "").trim();

  if (opts.appDir) {
    verifyRendererDistIntegrity(opts.appDir, `${opts.platform}-packaged`);
  }
  if (opts.exe && opts.appDir) {
    await verifyPackagedServerBoot({
      exePath: opts.exe,
      appDir: opts.appDir,
      expectedVersion,
      label: `${opts.platform}-packaged`,
    });
  }
  if (opts.platform === "win32") {
    await verifyWindowsDetachedSurvival();
    if (opts.patchZip && opts.patchManifest && opts.exe && opts.appDir) {
      await verifyHotPatchE2E({
        exePath: opts.exe,
        bundledAppDir: opts.appDir,
        patchZipPath: opts.patchZip,
        patchManifestPath: opts.patchManifest,
        expectedVersion,
      });
    }
    if (opts.msi) {
      verifyMsiDatabaseTables(opts.msi, expectedVersion);
      if (opts.testMsiUpgrade) {
        verifyMsiInPlaceUpgradeOnCi(opts.msi, expectedVersion);
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("[verify-e2e] FAILED:", err);
    process.exit(1);
  });
}
