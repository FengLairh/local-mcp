import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function buildReleaseNotesMarkdown({
  tagName,
  repoUrl = "https://github.com/ssesweb/local-mcp",
  versionMeta = {},
  checksumLines = [],
} = {}) {
  const cleanRepo = String(repoUrl || "https://github.com/ssesweb/local-mcp")
    .replace(/^git\+/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
  const tag = String(tagName || `v${versionMeta.version || "0.1.0"}`).trim();
  const ver = tag.replace(/^v/i, "");
  const dlBase = `${cleanRepo}/releases/download/${tag}`;

  const winMsiName = `LocalMCP-${ver}-win-x64.msi`;
  const macDmgName = `LocalMCP-${ver}-mac-arm64.dmg`;
  const winZipName = `LocalMCP-${ver}-win-x64-portable.zip`;

  const winMsiUrl = `${dlBase}/${winMsiName}`;
  const macDmgUrl = `${dlBase}/${macDmgName}`;
  const winZipUrl = `${dlBase}/${winZipName}`;

  const zhNotes = Array.isArray(versionMeta?.notesI18n?.zh) && versionMeta.notesI18n.zh.length > 0
    ? versionMeta.notesI18n.zh
    : Array.isArray(versionMeta?.notes)
      ? versionMeta.notes
      : [];
  const enNotes = Array.isArray(versionMeta?.notesI18n?.en) && versionMeta.notesI18n.en.length > 0
    ? versionMeta.notesI18n.en
    : zhNotes;
  const jaNotes = Array.isArray(versionMeta?.notesI18n?.ja) && versionMeta.notesI18n.ja.length > 0
    ? versionMeta.notesI18n.ja
    : enNotes;

  const lines = [];

  // 1. Simplified Chinese (expanded by default)
  lines.push("<details open>");
  lines.push("<summary><b>简体中文 — 快速下载与更新说明</b></summary>");
  lines.push("");
  lines.push("| 平台 | 一键下载 | 说明 |");
  lines.push("| :--- | :--- | :--- |");
  lines.push(`| **Windows 安装包** | [**${winMsiName}**](${winMsiUrl}) | Windows 10 / 11 (x64) 推荐 |`);
  lines.push(`| **macOS 安装包** | [**${macDmgName}**](${macDmgUrl}) | Apple Silicon (M1 – M4) |`);
  lines.push(`| **Windows 便携版** | [**${winZipName}**](${winZipUrl}) | 免安装解压即用 |`);
  lines.push("| **命令行 CLI** | `npx localmcp-cli` | Node.js 20+ 跨平台 |");
  lines.push("");
  for (const item of zhNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");

  // 2. English (1-click collapsible)
  lines.push("<details>");
  lines.push("<summary><b>English — Quick Download &amp; Release Notes</b></summary>");
  lines.push("");
  lines.push("| Platform | Direct Download | Notes |");
  lines.push("| :--- | :--- | :--- |");
  lines.push(`| **Windows Installer** | [**${winMsiName}**](${winMsiUrl}) | Windows 10 / 11 (x64) Recommended |`);
  lines.push(`| **macOS Installer** | [**${macDmgName}**](${macDmgUrl}) | Apple Silicon (M1 – M4) |`);
  lines.push(`| **Windows Portable** | [**${winZipName}**](${winZipUrl}) | Standalone ZIP (No install) |`);
  lines.push("| **Node.js CLI** | `npx localmcp-cli` | Node.js 20+ Cross-platform |");
  lines.push("");
  for (const item of enNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");

  // 3. Japanese (1-click collapsible)
  lines.push("<details>");
  lines.push("<summary><b>日本語 — クイックダウンロード＆更新内容</b></summary>");
  lines.push("");
  lines.push("| プラットフォーム | ダウンロード | 備考 |");
  lines.push("| :--- | :--- | :--- |");
  lines.push(`| **Windows インストーラー** | [**${winMsiName}**](${winMsiUrl}) | Windows 10 / 11 (x64) 推奨 |`);
  lines.push(`| **macOS インストーラー** | [**${macDmgName}**](${macDmgUrl}) | Apple Silicon (M1 – M4) |`);
  lines.push(`| **Windows ポータブル版** | [**${winZipName}**](${winZipUrl}) | 解凍してすぐ起動 |`);
  lines.push("| **コマンドライン CLI** | `npx localmcp-cli` | Node.js 20+ 対応 |");
  lines.push("");
  for (const item of jaNotes) {
    lines.push(`- ${String(item).trim()}`);
  }
  lines.push("");
  lines.push("</details>");
  lines.push("");
  lines.push("<details>");
  lines.push("<summary><b>一行命令极速安装 / One-Line Quick Install / ワンライン高速インストール</b></summary>");
  lines.push("");
  lines.push("Windows (PowerShell):");
  lines.push("```powershell");
  lines.push("irm https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.ps1 | iex");
  lines.push("```");
  lines.push("");
  lines.push("macOS (Apple Silicon):");
  lines.push("```bash");
  lines.push("curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.sh | bash");
  lines.push("```");
  lines.push("");
  lines.push("</details>");

  const cleanSums = (Array.isArray(checksumLines) ? checksumLines : [])
    .map((l) => String(l || "").trim())
    .filter(Boolean);
  if (cleanSums.length > 0) {
    lines.push("");
    lines.push("<details>");
    lines.push("<summary><b>SHA-256 Checksums</b></summary>");
    lines.push("");
    lines.push("```text");
    for (const s of cleanSums) {
      lines.push(s);
    }
    lines.push("```");
    lines.push("");
    lines.push("</details>");
  }

  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const opts = {
    tag: "",
    sums: "",
    out: "",
    versionJson: path.join(ROOT, "version.json"),
    packageJson: path.join(ROOT, "package.json"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--tag" && argv[i + 1]) opts.tag = argv[++i];
    else if (arg === "--sums" && argv[i + 1]) opts.sums = argv[++i];
    else if (arg === "--out" && argv[i + 1]) opts.out = argv[++i];
    else if (arg === "--version-json" && argv[i + 1]) opts.versionJson = argv[++i];
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = existsSync(opts.packageJson) ? JSON.parse(readFileSync(opts.packageJson, "utf8")) : {};
  const vj = existsSync(opts.versionJson) ? JSON.parse(readFileSync(opts.versionJson, "utf8")) : {};
  const tagName = opts.tag || `v${pkg.version || vj.version || "0.1.0"}`;
  const checksumLines = opts.sums && existsSync(opts.sums)
    ? readFileSync(opts.sums, "utf8").split(/\r?\n/)
    : [];
  const md = buildReleaseNotesMarkdown({
    tagName,
    repoUrl: pkg.repository?.url || "https://github.com/ssesweb/local-mcp",
    versionMeta: vj,
    checksumLines,
  });
  if (opts.out) {
    writeFileSync(opts.out, md, "utf8");
    console.log(`Wrote formatted trilingual release notes for ${tagName} to ${opts.out}`);
  } else {
    process.stdout.write(md);
  }
}
