import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { computeRuntimeAbi, computeMainProcessHash } = require("../desktop/hot-updater.cjs");

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE_DIR = path.join(ROOT_DIR, "dist-release");
const DISPLAY_NAME = "本地智控";
const ASCII_NAME = "LocalMCP";

function resolveElectronVersion(rootPkg) {
  try {
    const elPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "node_modules", "electron", "package.json"), "utf8"));
    if (elPkg.version) return elPkg.version;
  } catch {}
  return String(rootPkg?.devDependencies?.electron || "45.0.0").replace(/^[^\d]*/, "");
}

export function createZipFromDirectory(srcDir, zipPath) {
  fs.rmSync(zipPath, { force: true });
  const realSrcDir = fs.realpathSync.native ? fs.realpathSync.native(srcDir) : fs.realpathSync(srcDir);
  if (process.platform === "win32") {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.IO.Compression",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem",
      "$src = (Get-Item -LiteralPath $env:PATCH_SRC).FullName.TrimEnd('\\', '/')",
      "$prefix = $src + '\\'",
      "$dst = $env:PATCH_DST",
      "if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }",
      "$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)",
      "try {",
      "  Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {",
      "    if (-not $_.FullName.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) { throw \"Unexpected path prefix: $($_.FullName)\" }",
      "    $rel = $_.FullName.Substring($prefix.Length).Replace('\\', '/')",
      "    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null",
      "  }",
      "} finally {",
      "  $zip.Dispose()",
      "}",
    ].join("\n");
    execFileSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      {
        stdio: "inherit",
        windowsHide: true,
        env: {
          ...process.env,
          PATCH_SRC: realSrcDir,
          PATCH_DST: zipPath,
        },
      }
    );
    return;
  }
  try {
    execFileSync("zip", ["-qr", zipPath, "."], { cwd: srcDir, stdio: "inherit" });
  } catch {
    execFileSync(
      "python3",
      [
        "-c",
        "import os,sys,zipfile; src,dst=sys.argv[1],sys.argv[2];\nwith zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED) as z:\n  for r,_,fs in os.walk(src):\n    for f in fs:\n      fp=os.path.join(r,f); z.write(fp, os.path.relpath(fp,src).replace('\\\\','/'))",
        srcDir,
        zipPath,
      ],
      { stdio: "inherit" }
    );
  }
}

export function buildHotPatchBundle({ outDir = RELEASE_DIR } = {}) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const version = String(rootPkg.version || "0.0.7").trim();
  const rendererIndex = path.join(ROOT_DIR, "desktop", "renderer-dist", "index.html");
  if (!fs.existsSync(rendererIndex)) {
    execSync("npm run desktop:ui", { cwd: ROOT_DIR, stdio: "inherit" });
  }

  fs.mkdirSync(outDir, { recursive: true });
  const stageDir = path.join(outDir, "_hot-patch-stage");
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, "desktop"), { recursive: true });

  const prodPkg = {
    name: "local-mcp",
    productName: DISPLAY_NAME,
    version,
    type: "module",
    main: "desktop/main.cjs",
    dependencies: { ...rootPkg.dependencies },
  };
  delete prodPkg.dependencies.cloudflared;
  fs.writeFileSync(path.join(stageDir, "package.json"), JSON.stringify(prodPkg, null, 2) + "\n", "utf8");

  const desktopFiles = [
    "desktop/main.cjs",
    "desktop/hot-updater.cjs",
    "desktop/migration.cjs",
    "desktop/perf-profile.cjs",
    "desktop/preload.cjs",
    "desktop/runtime-manager.cjs",
    "desktop/tunnel-subdomain.cjs",
    "desktop/frp-helper.cjs",
    "desktop/icon-gen.cjs",
    "desktop/win-uninstall-cleanup.ps1",
  ];
  for (const rel of desktopFiles) {
    const src = path.join(ROOT_DIR, rel);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required desktop file for hot-patch: ${rel}`);
    }
    fs.copyFileSync(src, path.join(stageDir, rel));
  }

  fs.cpSync(path.join(ROOT_DIR, "desktop", "renderer-dist"), path.join(stageDir, "desktop", "renderer-dist"), {
    recursive: true,
  });
  fs.cpSync(path.join(ROOT_DIR, "src"), path.join(stageDir, "src"), { recursive: true });

  for (const forbidden of ["GUIDE.md", ".env"]) {
    if (fs.existsSync(path.join(stageDir, forbidden))) {
      throw new Error(`Refusing to include private file in hot-patch: ${forbidden}`);
    }
  }

  const patchFile = `patch-${ASCII_NAME}-${version}-app-patch.zip`;
  const patchPath = path.join(outDir, patchFile);
  fs.rmSync(patchPath, { force: true });

  try {
    createZipFromDirectory(stageDir, patchPath);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  const zipBytes = fs.readFileSync(patchPath);
  const patchSha256 = createHash("sha256").update(zipBytes).digest("hex");
  const runtimeAbi = computeRuntimeAbi(prodPkg, resolveElectronVersion(rootPkg));
  const mainProcessHash = computeMainProcessHash(ROOT_DIR);
  const manifest = {
    version,
    runtimeAbi,
    mainProcessHash,
    patchFile,
    patchSize: zipBytes.length,
    patchSha256,
  };
  const manifestPath = path.join(outDir, "patch-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  return { patchPath, manifestPath, manifest };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { manifest } = buildHotPatchBundle();
  console.log("[hot-patch] Built:", JSON.stringify(manifest));
}
