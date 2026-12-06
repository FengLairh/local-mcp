import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { platformLabel } from "./config.js";
import { resolveRuntimeLocale } from "../ui/copy.js";
import { TOOL_CATALOG, resolveCatalogSkillDir } from "./tool-catalog.js";

export function getStandardSkillCandidates(homedir = os.homedir()) {
  return TOOL_CATALOG.map((entry) => ({
    id: entry.id,
    label: entry.label,
    dir: resolveCatalogSkillDir(entry, homedir),
  }));
}

function meshPointsToPrimary(dir, primary) {
  const link = path.join(dir, "localmcp-mesh");
  try {
    return (
      lstatSync(link).isSymbolicLink() &&
      path.relative(realpathSync(link), realpathSync(path.join(primary, "localmcp-mesh"))) === ""
    );
  } catch {
    return false;
  }
}

function safeMtimeMs(targetPath) {
  try {
    return statSync(targetPath).mtimeMs || 0;
  } catch {
    return 0;
  }
}

export function discoverLocalSkills({
  homedir = os.homedir(),
  primarySkillDir = "",
  maxSkillsPreview = 15,
} = {}) {
  const candidates = getStandardSkillCandidates(homedir);
  const primaryPath = path.resolve(primarySkillDir || path.join(homedir, ".agents", "skills"));
  const selected = candidates.find((item) => path.relative(item.dir, primaryPath) === "") || {
    id: "custom",
    label: "主目录",
    dir: primaryPath,
  };
  if (!candidates.includes(selected)) candidates.push(selected);
  const directories = [];
  let globalMostRecent = null;

  for (const item of candidates) {
    if (!item.dir || !existsSync(item.dir)) continue;
    let entries = [];
    try {
      entries = readdirSync(item.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const skills = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillDir = path.join(item.dir, entry.name);
      const skillMd = path.join(skillDir, "SKILL.md");
      const hasSkillMd = existsSync(skillMd);
      if (!hasSkillMd) continue;
      let description = "";
      try {
        description =
          readFileSync(skillMd, "utf8")
            .match(/^description:[ \t]*(.+)$/m)?.[1]
            ?.trim() || "";
      } catch {}
      const updatedAtMs = Math.max(safeMtimeMs(skillDir), hasSkillMd ? safeMtimeMs(skillMd) : 0);
      const skillInfo = {
        name: entry.name,
        description,
        sourceId: item.id,
        sourceLabel: item.label,
        path: hasSkillMd ? skillMd : skillDir,
        updatedAtMs,
        updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : "",
      };
      skills.push(skillInfo);
      if (!globalMostRecent || skillInfo.updatedAtMs > globalMostRecent.updatedAtMs) {
        globalMostRecent = skillInfo;
      }
    }

    skills.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name));
    const latestUpdatedAtMs = Math.max(safeMtimeMs(item.dir), skills[0]?.updatedAtMs || 0);

    directories.push({
      id: item.id,
      label: item.label,
      path: item.dir,
      linked: lstatSync(item.dir).isSymbolicLink() || meshPointsToPrimary(item.dir, primaryPath),
      hasMesh: skills.some((s) => s.name === "localmcp-mesh"),
      skillCount: skills.length,
      latestUpdatedAtMs,
      latestUpdatedAt: latestUpdatedAtMs > 0 ? new Date(latestUpdatedAtMs).toISOString() : "",
      _skills: skills,
    });
  }

  directories.sort((a, b) => b.latestUpdatedAtMs - a.latestUpdatedAtMs || b.skillCount - a.skillCount);

  const primary = directories.find((item) => item.id === selected.id) || {
    ...selected,
    path: primaryPath,
    skillCount: 0,
    _skills: [],
  };
  const activeDirectory = {
    id: primary.id,
    label: primary.label,
    path: primary.path,
    skillCount: primary.skillCount,
    latestUpdatedAt: primary.latestUpdatedAt,
    skills: primary._skills.slice(0, maxSkillsPreview).map((s) => s.name),
  };
  const recognized = new Map();
  for (const dir of [primary, ...directories]) {
    for (const { name, description } of dir._skills) {
      if (!recognized.has(name)) recognized.set(name, { name, description });
    }
  }

  const mostRecentSkill = globalMostRecent
    ? {
        name: globalMostRecent.name,
        sourceLabel: globalMostRecent.sourceLabel,
        path: globalMostRecent.path,
        updatedAt: globalMostRecent.updatedAt,
      }
    : null;

  return {
    skills: [...recognized.values()].sort((a, b) => a.name.localeCompare(b.name)),
    directories: directories.map(({ _skills, latestUpdatedAtMs: _ms, ...rest }) => rest),
    activeDirectory,
    mostRecentSkill,
  };
}

export function parseGuideRaw(rawText, guideFilePath = "") {
  const raw = String(rawText ?? "");
  const rules = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith(">"))
    .map((line) => (line.startsWith("- ") ? line.slice(2).trim() : line))
    .filter(Boolean)
    .slice(0, 30);
  return {
    path: guideFilePath || "",
    exists: rules.length > 0 || raw.trim().length > 0,
    rules,
    raw: raw.trim(),
  };
}

export function loadGuideState(guideFilePath) {
  if (!guideFilePath || !existsSync(guideFilePath)) {
    return {
      path: guideFilePath || "",
      exists: false,
      rules: [],
      raw: "",
    };
  }
  try {
    return parseGuideRaw(readFileSync(guideFilePath, "utf8"), guideFilePath);
  } catch {
    return {
      path: guideFilePath,
      exists: false,
      rules: [],
      raw: "",
    };
  }
}

export function buildDefaultHints(platform = process.platform, localePref = "auto") {
  const locale = resolveRuntimeLocale(localePref);
  if (locale === "en") {
    return [
      "Prefer edit_file (surgical replacements) or apply_patch (multi-file diffs) over write_file full-file overwrites on existing files.",
      "Use search_files with pattern for millisecond system-indexed file lookup (Everything on Windows, Spotlight mdfind on macOS, plocate on Linux); paginate large files via read_file offset/limit and use transfer_file for binary chunks or HTTP transfers.",
      "Call self_update directly to check or hot-swap LocalMCP in place (~300ms) without dropping active tunnels or rotating keys.",
      platform === "win32"
        ? "Run scripts via run_shell or run_powershell (pwsh 7 preferred, UTF-8 .ps1): avoid Bash <<EOF heredocs or \\\" escaping; use single-quoted @'...'@ here-strings, & $exe @argList (not $args), -LiteralPath, and curl.exe. Move deleted user files to Recycle Bin first."
        : "Run shell scripts via run_shell (native bash/zsh -lc with cwd and timeoutMs); move deleted user files to Trash first; use run_applescript for macOS native GUI automation.",
    ];
  }
  if (locale === "ja") {
    return [
      "既存コードやテキストの変更には write_file の全体上書きではなく、edit_file（部分置換）または apply_patch（複数ファイル差分）を優先してください。",
      "ファイル名・ワイルドカード検索はシステムインデックス対応の search_files（Windows は内蔵 Everything、macOS は mdfind）を使用し、大容量ファイルは read_file の offset/limit、バイナリ転送は transfer_file を使用してください。",
      "LocalMCP 本体の確認・無停止ホットアップデートには self_update（トンネルや鍵を維持したまま約 300ms で切替）を呼び出せます。",
      platform === "win32"
        ? "スクリプト実行には run_shell または run_powershell（pwsh 7 優先・UTF-8 .ps1）を使用し、Bash の <<EOF や \\\" エスケープを避け、@'...'@ ヒアストリング・& $exe @argList・-LiteralPath・curl.exe を使用してください。通常ファイルの削除はゴミ箱への移動を優先してください。"
        : "シェル実行には run_shell（ネイティブ bash/zsh -lc）を使用し、通常ファイルの削除はゴミ箱への移動を優先してください。macOS GUI 自動化には run_applescript を使用してください。",
    ];
  }
  return [
    "修改现有代码或文本优先使用 edit_file（局部替换）或 apply_patch（多文件补丁），避免用 write_file 整文件覆盖大文件。",
    "按文件名或通配符找文件优先用 search_files（Windows 内置 Everything、macOS 调原生 mdfind 毫秒级检索）；读大文件用 read_file 的 offset/limit 分页，二进制分片或上传下载用 transfer_file。",
    "如需检查或无损升级本机 LocalMCP 版本，可直接调用 self_update（先回包再热切换，不断临时隧道、不变密钥）。",
    platform === "win32"
      ? "执行终端脚本用 run_shell 或 run_powershell（已内置 pwsh 7 优先与 UTF-8 .ps1 执行）：禁止使用 Bash <<EOF heredoc 或 \\\" 转义，请用单引号 @'...'@ here-string、数组参数 & $exe @argList（勿用自动变量 $args）、-LiteralPath 及 curl.exe；需 Linux/GNU 参数时可显式调 grep.exe/ls.exe（coreutils）。删除普通文件优先移入回收站。"
      : "执行终端脚本直接用 run_shell（原生 bash/zsh -lc，支持 cwd 与 timeoutMs）；删除普通文件优先移入废纸篓；macOS 桌面 GUI 自动化用 run_applescript。",
  ];
}

export function buildServerInstructions({ config, guideRawOverride } = {}) {
  const osName = platformLabel(config.state.platform);
  const roots = config.state.allowedRoots.join(", ");
  const guide =
    guideRawOverride !== undefined
      ? parseGuideRaw(guideRawOverride, config.state.guideFilePath)
      : loadGuideState(config.state.guideFilePath);
  const skills = discoverLocalSkills({ primarySkillDir: config.state.primarySkillDir });
  const defaults = buildDefaultHints(config.state.platform, config.state.uiLanguage || "auto");

  const lines = [
    `Connected to ${config.state.serverName} (${osName}, v${config.state.version}). Allowed roots: ${roots}.`,
  ];

  // Priority #1: User GUIDE.md goes into the top 512-char primary window so ChatGPT/Gemini read it immediately!
  if (guide.rules.length > 0) {
    lines.push("", `Priority user guide (${guide.path} — follow first):`, ...guide.rules.map((r) => `- ${r}`));
  } else if (guide.path) {
    lines.push("", `User guide (${guide.path}): empty (maintainable via write_file/edit_file).`);
  }

  lines.push("", "Default working practices:", ...defaults.map((d) => `- ${d}`));

  if (skills.directories.length > 0) {
    const syncedLabels = skills.directories.map((d) => `${d.label}(${d.skillCount})`).join(", ");
    lines.push(
      "",
      `Local skills [${skills.activeDirectory.label}: ${skills.activeDirectory.path}] (${skills.skills.length} total; dirs: ${syncedLabels}):`,
    );
    if (skills.activeDirectory?.skills?.length) {
      lines.push(`- Preview: ${skills.activeDirectory.skills.join(", ")}`);
    }
    if (skills.mostRecentSkill) {
      lines.push(
        `- Latest: ${skills.mostRecentSkill.name} -> ${skills.mostRecentSkill.path}`,
      );
    }
  }

  return lines.join("\n");
}
