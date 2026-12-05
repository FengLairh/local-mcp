import { existsSync, lstatSync, realpathSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { platformLabel } from "./config.js";

export function getStandardSkillCandidates(homedir = os.homedir()) {
  return [
    { id: "codex", label: "Codex", dir: path.join(homedir, ".codex", "skills") },
    { id: "claude", label: "Claude Code", dir: path.join(homedir, ".claude", "skills") },
    { id: "cursor", label: "Cursor", dir: path.join(homedir, ".cursor", "skills") },
    { id: "gemini-config", label: "Gemini", dir: path.join(homedir, ".gemini", "config", "skills") },
    {
      id: "antigravity",
      label: "Antigravity",
      dir: path.join(homedir, ".gemini", "antigravity", "skills"),
    },
    { id: "agents", label: "Agents", dir: path.join(homedir, ".agents", "skills") },
    { id: "dsh", label: "DSH", dir: path.join(homedir, ".dsh", "skills") },
    { id: "zcode", label: "ZCode", dir: path.join(homedir, ".zcode", "skills") },
    { id: "workbuddy", label: "WorkBuddy", dir: path.join(homedir, ".workbuddy", "skills") },
  ];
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
    const raw = readFileSync(guideFilePath, "utf8");
    const rules = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && !line.startsWith(">"))
      .map((line) => (line.startsWith("- ") ? line.slice(2).trim() : line))
      .filter(Boolean)
      .slice(0, 30);
    return {
      path: guideFilePath,
      exists: rules.length > 0 || raw.trim().length > 0,
      rules,
      raw: raw.trim(),
    };
  } catch {
    return {
      path: guideFilePath,
      exists: false,
      rules: [],
      raw: "",
    };
  }
}

export function buildDefaultHints(platform = process.platform) {
  return [
    "修改现有代码或文本优先使用 edit_file（局部替换）或 apply_patch（多文件补丁），避免用 write_file 整文件覆盖大文件。",
    "读取大文件用 read_file 的 offset/limit 按行分页；二进制读写、大文件分片或 URL 上传下载用 transfer_file。",
    "如需检查或无损升级本机 LocalMCP 版本，可直接调用 self_update（先回包再热切换，不断临时隧道、不变密钥）。",
    platform === "win32"
      ? "执行终端脚本用 run_shell 或 run_powershell（已内置 pwsh 7 优先与 UTF-8 .ps1 执行）：禁止使用 Bash <<EOF heredoc 或 \\\" 转义，请用单引号 @'...'@ here-string、数组参数 & $exe @argList（勿用自动变量 $args）、-LiteralPath 及 curl.exe；需 Linux/GNU 参数时可显式调 grep.exe/ls.exe（coreutils）。删除普通文件优先移入回收站。"
      : "执行终端脚本直接用 run_shell（原生 bash/zsh -lc，支持 cwd 与 timeoutMs）；删除普通文件优先移入废纸篓；macOS 桌面 GUI 自动化用 run_applescript。",
  ];
}

export function buildServerInstructions({ config }) {
  const osName = platformLabel(config.state.platform);
  const roots = config.state.allowedRoots.join(", ");
  const guide = loadGuideState(config.state.guideFilePath);
  const skills = discoverLocalSkills({ primarySkillDir: config.state.primarySkillDir });
  const defaults = buildDefaultHints(config.state.platform);

  const lines = [
    `Connected to ${config.state.serverName} (${osName}, v${config.state.version}). Allowed roots: ${roots}.`,
    "Default working practices:",
    ...defaults.map((d) => `- ${d}`),
  ];

  if (guide.rules.length > 0) {
    lines.push("", `User guide (${guide.path}):`, ...guide.rules.map((r) => `- ${r}`));
  } else if (guide.path) {
    lines.push(
      "",
      `User guide (${guide.path}): currently empty. If the user shares durable local preferences or workspace paths, you may maintain this file via write_file/edit_file.`,
    );
  }

  if (skills.directories.length > 0) {
    lines.push(
      "",
      "Discovered local skill directories (read-only accessible; inspect with list_directory/read_file only if relevant):",
    );
    for (const dir of skills.directories) {
      lines.push(
        `- ${dir.label}: ${dir.path} (${dir.skillCount} skills, updated ${dir.latestUpdatedAt || "unknown"})`,
      );
    }
    if (skills.activeDirectory) {
      lines.push(
        `Primary skill library [${skills.activeDirectory.label}]: ${skills.activeDirectory.skills.join(", ")}`,
      );
    }
    if (skills.mostRecentSkill) {
      lines.push(
        `Latest modified skill: ${skills.mostRecentSkill.name} (${skills.mostRecentSkill.sourceLabel}) -> ${skills.mostRecentSkill.path}`,
      );
    }
  }

  return lines.join("\n");
}
