"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LEGACY_APP_DIR_NAMES = [
  "MCP 本地控制",
  "MCP本地控制",
  "mcp-local-control",
  "chatgpt-local-control-mcp",
];

const MIGRATION_MARKER = ".migrated-from-legacy.json";
const TRANSIENT_ARTIFACT_FILES = new Set(["quick-session.env", "tunnel-url.txt"]);

function hasExistingConfig(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return false;
  const markers = [
    path.join(targetDir, ".mcp-artifacts", MIGRATION_MARKER),
    path.join(targetDir, ".mcp-artifacts", "desktop-settings.json"),
    path.join(targetDir, ".env"),
  ];
  return markers.some((filePath) => fs.existsSync(filePath));
}

function hasLegacyPayload(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return false;
  const probes = [
    path.join(dirPath, ".mcp-artifacts", "desktop-settings.json"),
    path.join(dirPath, ".env"),
    path.join(dirPath, "GUIDE.md"),
  ];
  return probes.some((filePath) => fs.existsSync(filePath));
}

function copyTreeWithoutOverwrite(srcDir, dstDir, copiedItems, prefix = "") {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (!prefix && TRANSIENT_ARTIFACT_FILES.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      copyTreeWithoutOverwrite(srcPath, dstPath, copiedItems, rel);
    } else if (entry.isFile() && !fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath);
      copiedItems.push(`.mcp-artifacts/${rel}`);
    }
  }
}

function migrateLegacyUserData({ appDataDir, targetDataDir, legacyNames = LEGACY_APP_DIR_NAMES } = {}) {
  if (!appDataDir || !targetDataDir) {
    return { migrated: false, reason: "invalid_paths", copiedItems: [] };
  }

  const resolvedTarget = path.resolve(targetDataDir);
  if (hasExistingConfig(resolvedTarget)) {
    return { migrated: false, reason: "already_initialized", copiedItems: [] };
  }

  let sourceDir = "";
  for (const name of legacyNames) {
    const candidate = path.resolve(appDataDir, name);
    if (candidate === resolvedTarget) continue;
    if (hasLegacyPayload(candidate)) {
      sourceDir = candidate;
      break;
    }
  }

  if (!sourceDir) {
    return { migrated: false, reason: "no_legacy_found", copiedItems: [] };
  }

  fs.mkdirSync(resolvedTarget, { recursive: true });
  const copiedItems = [];

  for (const rootFile of [".env", "GUIDE.md"]) {
    const src = path.join(sourceDir, rootFile);
    const dst = path.join(resolvedTarget, rootFile);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.copyFileSync(src, dst);
      copiedItems.push(rootFile);
    }
  }

  const srcArtifacts = path.join(sourceDir, ".mcp-artifacts");
  const dstArtifacts = path.join(resolvedTarget, ".mcp-artifacts");
  copyTreeWithoutOverwrite(srcArtifacts, dstArtifacts, copiedItems);

  fs.mkdirSync(dstArtifacts, { recursive: true });
  const markerPayload = {
    version: 1,
    migratedAt: new Date().toISOString(),
    sourceDir,
    copiedItems,
  };
  fs.writeFileSync(path.join(dstArtifacts, MIGRATION_MARKER), `${JSON.stringify(markerPayload, null, 2)}\n`, "utf8");

  return {
    migrated: true,
    reason: "copied_from_legacy",
    sourceDir,
    targetDataDir: resolvedTarget,
    copiedItems,
  };
}

module.exports = {
  LEGACY_APP_DIR_NAMES,
  MIGRATION_MARKER,
  migrateLegacyUserData,
};
