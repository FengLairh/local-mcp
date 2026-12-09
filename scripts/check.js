import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(?:c|m)?js$/.test(file) ? [file] : [];
  });
}

const files = [...sources("bin"), ...sources("src"), ...sources("scripts"), ...sources("desktop")];
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const ver = String(pkg.version || "").trim();
for (const doc of ["README.md", "docs/README_ZH.md", "docs/README_JA.md"]) {
  if (!existsSync(doc)) continue;
  const text = readFileSync(doc, "utf8");
  for (const suffix of ["win-x64.msi", "win-x64-portable.zip", "mac-arm64.dmg"]) {
    const permanent = `releases/latest/download/LocalMCP-${suffix}`;
    const versioned = `releases/download/v${ver}/LocalMCP-${ver}-${suffix}`;
    if (!text.includes(permanent) && !text.includes(versioned)) {
      console.error(`Version drift in ${doc}: missing ${permanent} (run: npm run version:sync)`);
      process.exit(1);
    }
  }
}
if (existsSync("docs/badges/version.svg")) {
  const svg = readFileSync("docs/badges/version.svg", "utf8");
  if (!svg.includes(`>v${ver}<`)) {
    console.error(`Version drift in docs/badges/version.svg: expected v${ver} (run: npm run version:sync)`);
    process.exit(1);
  }
}
if (existsSync("version.json")) {
  const vj = JSON.parse(readFileSync("version.json", "utf8"));
  if (String(vj.version || "").trim() !== ver) {
    console.error(`Version drift in version.json: expected ${ver}, got ${vj.version} (run: npm run version:sync)`);
    process.exit(1);
  }
  if (!Array.isArray(vj.notes) || vj.notes.length === 0) {
    console.error("version.json must include a non-empty notes array.");
    process.exit(1);
  }
  for (const locale of ["zh", "en", "ja"]) {
    if (!Array.isArray(vj.notesI18n?.[locale]) || vj.notesI18n[locale].length === 0) {
      console.error(`version.json missing localized release notes: notesI18n.${locale}`);
      process.exit(1);
    }
  }
  for (const [dlKey, dlUrl] of Object.entries(vj.downloads || {})) {
    if (!String(dlUrl || "").includes(`/v${ver}/`)) {
      console.error(`Version drift in version.json downloads.${dlKey}: expected /v${ver}/ in ${dlUrl}`);
      process.exit(1);
    }
  }
}

const rendererIndex = path.join("desktop", "renderer-dist", "index.html");
if (existsSync(rendererIndex)) {
  const assetsDir = path.join("desktop", "renderer-dist", "assets");
  const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
  const indexJs = assetFiles.filter((f) => /^index-[A-Za-z0-9_-]+\.js$/.test(f));
  if (indexJs.length !== 1) {
    console.error(`Stale or missing renderer bundle in desktop/renderer-dist/assets: found [${indexJs.join(", ")}] (run: npm run desktop:ui)`);
    process.exit(1);
  }
  const html = readFileSync(rendererIndex, "utf8");
  for (const m of html.matchAll(/(?:src|href)="\.\/assets\/([^"?#]+)"/g)) {
    if (!existsSync(path.join(assetsDir, m[1]))) {
      console.error(`desktop/renderer-dist/index.html references missing asset: ${m[1]}`);
      process.exit(1);
    }
  }
}

if (process.platform === "win32") {
  for (const psFile of ["scripts/install.ps1", "desktop/win-uninstall-cleanup.ps1"]) {
    if (!existsSync(psFile)) continue;
    const astRes = spawnSync(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        "$t=$null;$e=$null;[System.Management.Automation.Language.Parser]::ParseFile($env:__PS_FILE,[ref]$t,[ref]$e)|Out-Null;if($e.Count -gt 0){$e|ForEach-Object{Write-Error $_.Message};exit 1}",
      ],
      { stdio: "inherit", windowsHide: true, env: { ...process.env, __PS_FILE: path.resolve(psFile) } }
    );
    if (astRes.status !== 0) process.exit(astRes.status ?? 1);
  }
}

console.log(`Syntax & version links OK: ${files.length} files (v${ver})`);
