import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { platformLabel } from "./config.js";
import { resolveRuntimeLocale } from "../ui/copy.js";
import { TOOL_CATALOG, resolveCatalogSkillDir } from "./tool-catalog.js";

const SKILLS_CACHE_TTL_MS = 5000;
const skillsCache = new Map();
const guideCache = new Map();

export function invalidateDiscoveryCache() {
  skillsCache.clear();
  guideCache.clear();
}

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
  useCache = false,
} = {}) {
  const primaryPath = path.resolve(primarySkillDir || path.join(homedir, ".agents", "skills"));
  const cacheKey = `${homedir}|${primaryPath}|${maxSkillsPreview}`;
  if (useCache) {
    const hit = skillsCache.get(cacheKey);
    if (hit && Date.now() - hit.cachedAt < SKILLS_CACHE_TTL_MS && safeMtimeMs(primaryPath) === hit.primaryMtimeMs) {
      return hit.value;
    }
  }

  const candidates = getStandardSkillCandidates(homedir);
  const selected = candidates.find((item) => path.relative(item.dir, primaryPath) === "") || {
    id: "custom",
    label: "主目录",
    dir: primaryPath,
  };
  if (!candidates.includes(selected)) candidates.push(selected);
  const directories = [];
  let globalMostRecent = null;
  const realDirMemo = new Map();

  for (const item of candidates) {
    if (!item.dir || !existsSync(item.dir)) continue;

    let realItemDir = item.dir;
    try {
      realItemDir = realpathSync(item.dir);
    } catch {}

    // Deduplicate junctioned/symlinked directories that point to an already-scanned real directory!
    const cachedSkills = realDirMemo.get(realItemDir);
    let skills = [];
    if (cachedSkills) {
      skills = cachedSkills.map((s) => ({ ...s, sourceId: item.id, sourceLabel: item.label }));
    } else {
      let entries = [];
      try {
        entries = readdirSync(item.dir, { withFileTypes: true });
      } catch {
        continue;
      }

      const realSkillMemo = new Map();
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const skillDir = path.join(item.dir, entry.name);
        const skillMd = path.join(skillDir, "SKILL.md");
        if (!existsSync(skillMd)) continue;

        let description = "";
        let updatedAtMs = 0;
        let realMd = skillMd;
        try {
          realMd = realpathSync(skillMd);
        } catch {}
        const memo = realSkillMemo.get(realMd);
        if (memo) {
          description = memo.description;
          updatedAtMs = memo.updatedAtMs;
        } else {
          try {
            description =
              readFileSync(skillMd, "utf8")
                .match(/^description:[ \t]*(.+)$/m)?.[1]
                ?.trim() || "";
          } catch {}
          updatedAtMs = Math.max(safeMtimeMs(skillDir), safeMtimeMs(skillMd));
          realSkillMemo.set(realMd, { description, updatedAtMs });
        }

        const skillInfo = {
          name: entry.name,
          description,
          sourceId: item.id,
          sourceLabel: item.label,
          path: skillMd,
          updatedAtMs,
          updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : "",
        };
        skills.push(skillInfo);
        if (!globalMostRecent || skillInfo.updatedAtMs > globalMostRecent.updatedAtMs) {
          globalMostRecent = skillInfo;
        }
      }
      skills.sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.name.localeCompare(b.name));
      realDirMemo.set(realItemDir, skills);
    }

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

  const result = {
    skills: [...recognized.values()].sort((a, b) => a.name.localeCompare(b.name)),
    directories: directories.map(({ _skills, latestUpdatedAtMs: _ms, ...rest }) => ({
      ...rest,
      skills: _skills.map(({ name, description }) => ({ name, description })),
    })),
    activeDirectory,
    mostRecentSkill,
  };

  if (useCache) {
    skillsCache.set(cacheKey, {
      cachedAt: Date.now(),
      primaryMtimeMs: safeMtimeMs(primaryPath),
      value: result,
    });
  }
  return result;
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
    return { path: guideFilePath || "", exists: false, rules: [], raw: "" };
  }
  try {
    const mtimeMs = statSync(guideFilePath).mtimeMs;
    const hit = guideCache.get(guideFilePath);
    if (hit && hit.mtimeMs === mtimeMs) return hit.value;
    const parsed = parseGuideRaw(readFileSync(guideFilePath, "utf8"), guideFilePath);
    guideCache.set(guideFilePath, { mtimeMs, value: parsed });
    return parsed;
  } catch {
    return { path: guideFilePath, exists: false, rules: [], raw: "" };
  }
}

export function buildDefaultHints(platform = process.platform, localePref = "auto") {
  const locale = resolveRuntimeLocale(localePref);
  if (locale === "en") {
    return [
      "Prefer edit_file or apply_patch over full-file write_file overwrites; use search_files for indexed filename lookup and read_file offset/limit for large files.",
      platform === "win32"
        ? "Use run_shell or run_powershell (UTF-8 .ps1, @'...'@ here-strings, -LiteralPath); move deleted files to Recycle Bin."
        : "Use run_shell (bash/zsh -lc); move deleted files to Trash.",
    ];
  }
  if (locale === "ja") {
    return [
      "既存ファイルの変更には edit_file または apply_patch を優先し、search_files と read_file (offset/limit) を活用してください。",
      platform === "win32"
        ? "スクリプト実行には run_shell / run_powershell（UTF-8 .ps1・@'...'@・-LiteralPath）を使用し、削除時はゴミ箱へ移動してください。"
        : "シェル実行には run_shell（bash/zsh -lc）を使用し、削除時はゴミ箱へ移動してください。",
    ];
  }
  return [
    "改代码优先用 edit_file 或 apply_patch；找文件用 search_files 毫秒索引，读大文件用 read_file 分页。",
    platform === "win32"
      ? "终端执行用 run_shell 或 run_powershell（UTF-8 .ps1、@'...'@ 单引号块、-LiteralPath）；删文件优先移入回收站。"
      : "终端执行用 run_shell（原生 bash/zsh -lc）；删文件优先移入废纸篓。",
  ];
}

export function buildServerInstructions({ config, guideRawOverride } = {}) {
  const osName = platformLabel(config.state.platform);
  const roots = config.state.allowedRoots.join(", ");
  const guide =
    guideRawOverride !== undefined
      ? parseGuideRaw(guideRawOverride, config.state.guideFilePath)
      : loadGuideState(config.state.guideFilePath);
  const skills = discoverLocalSkills({
    primarySkillDir: config.state.primarySkillDir,
    maxSkillsPreview: 10,
    useCache: guideRawOverride === undefined,
  });
  const defaults = buildDefaultHints(config.state.platform, config.state.uiLanguage || "auto");

  const lines = [
    `Connected to ${config.state.serverName} (${osName}, v${config.state.version}). Roots: ${roots}.`,
  ];

  if (guide.rules.length > 0) {
    lines.push("", `Priority user guide (${guide.path}):`, ...guide.rules.map((r) => `- ${r}`));
  } else if (guide.path) {
    lines.push("", `User guide (${guide.path}): empty.`);
  }

  lines.push("", "Default working practices:", ...defaults.map((d) => `- ${d}`));

  if (skills.skills.length > 0) {
    lines.push(
      "",
      `Local skills (${skills.skills.length} in ${skills.activeDirectory.path}): ${skills.activeDirectory.skills.join(", ")}`
    );
  }

  return lines.join("\n");
}
