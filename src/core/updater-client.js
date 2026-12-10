import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pickLocalizedNotes } from "../ui/copy.js";
import { computeSrcCodeHash } from "./config.js";
import { invalidateDiscoveryCache } from "./context-discovery.js";

const DEFAULT_UPDATE_SOURCES = [
  "https://cdn.jsdelivr.net/gh/ssesweb/local-mcp@main/version.json",
  "https://raw.githubusercontent.com/ssesweb/local-mcp/main/version.json",
  "https://api.github.com/repos/ssesweb/local-mcp/releases/latest",
];

function readJsonSafe(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  if (!filePath) return;
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function getUpdateStatePath(artifactDir) {
  return artifactDir ? path.join(artifactDir, "update-state.json") : "";
}

export function getReloadNotifyPath(artifactDir) {
  return artifactDir ? path.join(artifactDir, "reload-notify.json") : "";
}

export function readAutoUpdateSetting(artifactDir) {
  const desktopSettings = readJsonSafe(artifactDir ? path.join(artifactDir, "desktop-settings.json") : "");
  if (desktopSettings && typeof desktopSettings.autoUpdate === "boolean") {
    return desktopSettings.autoUpdate;
  }
  const updateState = readJsonSafe(getUpdateStatePath(artifactDir));
  if (updateState && typeof updateState.autoUpdate === "boolean") {
    return updateState.autoUpdate;
  }
  return true;
}

export function writeStandaloneAutoUpdateSetting(artifactDir, enabled) {
  const filePath = getUpdateStatePath(artifactDir);
  if (!filePath) return Boolean(enabled);
  const existing = readJsonSafe(filePath) || {};
  writeJsonAtomic(filePath, {
    ...existing,
    autoUpdate: Boolean(enabled),
    updatedAt: new Date().toISOString(),
  });
  return Boolean(enabled);
}

export function readCachedUpdateState(artifactDir, currentVersion = "") {
  const raw = readJsonSafe(getUpdateStatePath(artifactDir)) || {};
  const cur = String(currentVersion || raw.currentVersion || "").trim();
  const rawLatest = String(raw.latestVersion || cur || "").trim();
  const isNewer = Boolean(rawLatest && cur && compareSemver(rawLatest, cur) > 0);
  const notesI18n = {};
  if (raw.notesI18n && typeof raw.notesI18n === "object") {
    for (const k of ["zh", "en", "ja"]) {
      if (Array.isArray(raw.notesI18n[k]) && raw.notesI18n[k].length > 0) {
        notesI18n[k] = raw.notesI18n[k].map(String);
      }
    }
  }
  return {
    currentVersion: cur,
    latestVersion: isNewer ? rawLatest : cur || rawLatest,
    hasUpdate: isNewer,
    readyToApply: isNewer ? Boolean(raw.readyToApply) : false,
    updateMode: isNewer ? String(raw.updateMode || "") : "",
    expectedBytes: isNewer ? Number(raw.expectedBytes) || 0 : 0,
    notes: Array.isArray(raw.notes) ? raw.notes.map(String) : [],
    notesI18n,
    releasePage: String(raw.releasePage || "https://github.com/ssesweb/local-mcp/releases/latest"),
    downloadUrl: String(raw.downloadUrl || ""),
    patchUrl: String(raw.patchUrl || ""),
    patchManifestUrl: String(raw.patchManifestUrl || ""),
    checkedAt: String(raw.checkedAt || ""),
    error: String(raw.error || ""),
  };
}

export function writeCachedUpdateState(artifactDir, info = {}) {
  const filePath = getUpdateStatePath(artifactDir);
  if (!filePath) return;
  const existing = readJsonSafe(filePath) || {};
  const next = {
    ...existing,
    currentVersion: String(info.currentVersion || existing.currentVersion || ""),
    latestVersion: String(info.latestVersion || existing.latestVersion || ""),
    hasUpdate: Boolean(info.hasUpdate),
    readyToApply: Boolean(info.readyToApply),
    updateMode: String(info.updateMode || ""),
    expectedBytes: Number(info.expectedBytes) || 0,
    notes: Array.isArray(info.notes) ? info.notes.map(String) : [],
    notesI18n: info.notesI18n && typeof info.notesI18n === "object" ? info.notesI18n : {},
    releasePage: String(info.releasePage || existing.releasePage || "https://github.com/ssesweb/local-mcp/releases/latest"),
    downloadUrl: String(info.downloadUrl || existing.downloadUrl || ""),
    patchUrl: String(info.patchUrl || existing.patchUrl || ""),
    patchManifestUrl: String(info.patchManifestUrl || existing.patchManifestUrl || ""),
    checkedAt: String(info.checkedAt || existing.checkedAt || ""),
    error: String(info.error || ""),
  };
  if (typeof info.autoUpdate === "boolean") {
    next.autoUpdate = info.autoUpdate;
  }
  writeJsonAtomic(filePath, next);
}

export function recordReloadNotificationMarker(artifactDir, ttlMs = 15000) {
  const filePath = getReloadNotifyPath(artifactDir);
  if (!filePath) return;
  const now = Date.now();
  try {
    writeJsonAtomic(filePath, {
      reloadAt: now,
      expiresAt: now + Math.max(1000, ttlMs),
      notifiedSessions: [],
    });
  } catch {}
}

export function consumePendingReloadNotification(artifactDir, sessionId, sessionCreatedAt = 0) {
  const filePath = getReloadNotifyPath(artifactDir);
  const sid = String(sessionId || "").trim();
  if (!filePath || !sid) return false;
  const data = readJsonSafe(filePath);
  if (!data || !Number(data.expiresAt) || Date.now() > Number(data.expiresAt)) {
    return false;
  }
  if (Number(sessionCreatedAt) > Number(data.reloadAt || 0)) {
    return false;
  }
  const notified = Array.isArray(data.notifiedSessions) ? data.notifiedSessions.map(String) : [];
  if (notified.includes(sid)) {
    return false;
  }
  notified.push(sid);
  try {
    writeJsonAtomic(filePath, {
      ...data,
      notifiedSessions: notified.slice(-256),
    });
  } catch {}
  return true;
}

export function buildMcpRuntimeInfo({ config, toolCount = 0, toolsHash = "", authContext = null } = {}) {
  const state = config?.state || {};
  const loadedCodeHash = String(state.loadedCodeHash || "");
  const diskCodeHash = state.codeRootDir ? computeSrcCodeHash(state.codeRootDir) : loadedCodeHash;
  const reloadRequired = Boolean(loadedCodeHash && diskCodeHash && loadedCodeHash !== diskCodeHash);
  return {
    version: String(state.version || ""),
    loadedAt: state.startedAt instanceof Date ? state.startedAt.toISOString() : new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    loadedCodeHash,
    diskCodeHash,
    reloadRequired,
    toolCount: Number(toolCount) || 0,
    toolsHash: String(toolsHash || ""),
    port: Number(state.port) || 0,
    host: String(state.host || "127.0.0.1"),
    connectionMode: String(state.connectionMode || "tunnel"),
    tunnelMode: String(state.tunnelMode || (state.connectionMode === "local" ? "local" : "")),
    publicMcpUrl: String(state.publicMcpUrl || ""),
    callerIdentity: authContext?.caller || null,
  };
}

export function normalizeUpgradeInfo(raw = {}, { currentVersion = "", uiLanguage = "auto", autoUpdate = true } = {}) {
  const cur = String(raw?.currentVersion || currentVersion || "");
  const latest = String(raw?.latestVersion || cur || "");
  const hasUpdate = Boolean(raw?.hasUpdate && compareSemver(latest, cur) > 0);
  const notesI18n = {};
  if (raw?.notesI18n && typeof raw.notesI18n === "object") {
    for (const k of ["zh", "en", "ja"]) {
      if (Array.isArray(raw.notesI18n[k]) && raw.notesI18n[k].length > 0) {
        notesI18n[k] = raw.notesI18n[k].map(String);
      }
    }
  }
  const rawNotes = Array.isArray(raw?.notes) ? raw.notes.map(String) : [];
  const localizedNotes = pickLocalizedNotes({ notes: rawNotes, notesI18n }, uiLanguage);
  return {
    currentVersion: cur,
    latestVersion: latest,
    hasUpdate,
    autoUpdate: Boolean(autoUpdate),
    readyToApply: Boolean(hasUpdate && raw?.readyToApply),
    updateMode: String(raw?.updateMode || ""),
    expectedBytes: Number(raw?.expectedBytes) || 0,
    notes: localizedNotes.length > 0 ? localizedNotes : rawNotes,
    notesI18n,
    releasePage: String(raw?.releasePage || "https://github.com/ssesweb/local-mcp/releases/latest"),
    checkedAt: String(raw?.checkedAt || ""),
    ...(raw?.error ? { error: String(raw.error) } : {}),
  };
}

export function getCachedUpgradeSummary({ config } = {}) {
  const state = config?.state || {};
  const artifactDir = String(state.artifactDir || "");
  const currentVersion = String(state.version || "");
  const uiLanguage = String(state.uiLanguage || "auto");
  const autoUpdate = readAutoUpdateSetting(artifactDir);
  const cached = readCachedUpdateState(artifactDir, currentVersion);
  return normalizeUpgradeInfo(cached, { currentVersion, uiLanguage, autoUpdate });
}

function parseReleaseBodyNotes(rawBody) {
  const clean = String(rawBody || "").split(/(?:###|<summary[^>]*>(?:<b>)?)\s*SHA-256/i)[0];
  const lines = clean.split(/\r?\n/);
  const notesI18n = {};
  let currentLang = "";
  const flat = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("```") || line.startsWith("|")) continue;
    if (/^(?:###|<summary[^>]*>(?:<b>)?)\s*(简体中文|中文)/i.test(line)) {
      currentLang = "zh";
      notesI18n.zh = notesI18n.zh || [];
      continue;
    }
    if (/^(?:###|<summary[^>]*>(?:<b>)?)\s*English\b/i.test(line)) {
      currentLang = "en";
      notesI18n.en = notesI18n.en || [];
      continue;
    }
    if (/^(?:###|<summary[^>]*>(?:<b>)?)\s*(日本語|Japanese)/i.test(line)) {
      currentLang = "ja";
      notesI18n.ja = notesI18n.ja || [];
      continue;
    }
    if (/^<\/details>/i.test(line) || /^#{1,3}\s+/.test(line)) {
      currentLang = "";
      continue;
    }
    if (/^<\/?[a-z][^>]*>$/i.test(line)) continue;
    const item = line.replace(/^[-*]\s*/, "").trim();
    if (!item) continue;
    if (currentLang) {
      notesI18n[currentLang].push(item);
    } else {
      flat.push(item);
    }
  }
  const primary = notesI18n.zh?.length ? notesI18n.zh : flat.slice(0, 6);
  return { notes: primary, notesI18n };
}

export function compareSemver(a, b) {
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

function pickStandaloneDownloadUrl(downloads, releasePage, platform = process.platform) {
  if (!downloads || typeof downloads !== "object") return releasePage;
  if (platform === "darwin") return downloads.macZip || downloads.macDmg || releasePage;
  return downloads.winSetup || downloads.winPortable || releasePage;
}

async function probeStandaloneModeAndBytes({ hasUpdate, patchManifestUrl, downloadUrl, releasePage, currentVersion }) {
  if (!hasUpdate) return { updateMode: "", expectedBytes: 0 };
  if (patchManifestUrl) {
    try {
      const res = await fetch(patchManifestUrl, {
        redirect: "follow",
        signal: AbortSignal.timeout(2500),
        headers: { Accept: "application/json", "User-Agent": `LocalMCP/${currentVersion}` },
      });
      if (res.ok) {
        const manifest = await res.json();
        const patchSize = Number(manifest?.patchSize || 0);
        if (patchSize > 0) {
          return { updateMode: "hot", expectedBytes: patchSize };
        }
      }
    } catch {}
  }
  if (downloadUrl && downloadUrl !== releasePage) {
    try {
      const res = await fetch(downloadUrl, {
        method: "HEAD",
        redirect: "follow",
        signal: AbortSignal.timeout(2500),
        headers: { "User-Agent": `LocalMCP/${currentVersion}` },
      });
      if (res.ok) {
        const len = Number(res.headers.get("content-length") || 0);
        if (Number.isFinite(len) && len > 0) {
          return { updateMode: "full", expectedBytes: len };
        }
      }
    } catch {}
  }
  return { updateMode: "full", expectedBytes: 0 };
}

export async function checkRemoteVersion(
  currentVersion,
  {
    sources = DEFAULT_UPDATE_SOURCES,
    uiLanguage = "",
    platform = process.platform,
    autoUpdate = true,
  } = {}
) {
  let lastErr = "";
  for (const url of sources) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(6000),
        headers: {
          Accept: "application/json",
          "User-Agent": `LocalMCP/${currentVersion}`,
        },
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const data = await res.json();
      let latestVersion = "";
      let notes = [];
      let notesI18n = {};
      let releasePage = "https://github.com/ssesweb/local-mcp/releases/latest";
      let downloadUrl = releasePage;
      let patchUrl = "";
      let patchManifestUrl = "";

      if (data?.version) {
        latestVersion = String(data.version).replace(/^v/i, "").trim();
        if (data.notesI18n && typeof data.notesI18n === "object") {
          for (const k of ["zh", "en", "ja"]) {
            if (Array.isArray(data.notesI18n[k]) && data.notesI18n[k].length > 0) {
              notesI18n[k] = data.notesI18n[k].map(String);
            }
          }
        }
        notes = Array.isArray(data.notes) ? data.notes.map(String) : notesI18n.zh || [];
        releasePage = data.releasePage || releasePage;
        downloadUrl = pickStandaloneDownloadUrl(data.downloads, releasePage, platform);
        patchUrl =
          data.downloads?.patch ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-LocalMCP-${latestVersion}-app-patch.zip`;
        patchManifestUrl =
          data.downloads?.patchManifest ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-manifest.json`;
      } else if (data?.tag_name) {
        latestVersion = String(data.tag_name).replace(/^v/i, "").trim();
        const parsed = parseReleaseBodyNotes(data.body);
        notes = parsed.notes;
        notesI18n = parsed.notesI18n;
        releasePage = data.html_url || releasePage;
        const assetDownloads = {};
        if (Array.isArray(data.assets)) {
          for (const a of data.assets) {
            const name = String(a?.name || "");
            const dl = String(a?.browser_download_url || "");
            if (!name || !dl) continue;
            if (name.endsWith("-win-x64.msi") || name.includes("-win-x64-setup.")) assetDownloads.winSetup = dl;
            else if (name.endsWith("-win-x64-portable.zip")) assetDownloads.winPortable = dl;
            else if (name.endsWith("-mac-arm64.zip")) assetDownloads.macZip = dl;
            else if (name.endsWith("-mac-arm64.dmg")) assetDownloads.macDmg = dl;
            else if (name.endsWith("-app-patch.zip")) assetDownloads.patch = dl;
            else if (name === "patch-manifest.json") assetDownloads.patchManifest = dl;
          }
        }
        downloadUrl = pickStandaloneDownloadUrl(assetDownloads, releasePage, platform);
        patchUrl =
          assetDownloads.patch ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-LocalMCP-${latestVersion}-app-patch.zip`;
        patchManifestUrl =
          assetDownloads.patchManifest ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-manifest.json`;
      }

      if (!latestVersion) continue;
      const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
      const probe = await probeStandaloneModeAndBytes({
        hasUpdate,
        patchManifestUrl,
        downloadUrl,
        releasePage,
        currentVersion,
      });
      const sysLocale = uiLanguage || process.env.UI_LANGUAGE || process.env.LC_ALL || process.env.LANG || "zh";
      const localizedNotes = pickLocalizedNotes({ notes, notesI18n }, sysLocale, sysLocale);
      return {
        ok: true,
        currentVersion,
        latestVersion,
        hasUpdate,
        autoUpdate: Boolean(autoUpdate),
        updateMode: probe.updateMode,
        expectedBytes: probe.expectedBytes,
        notes: localizedNotes.length > 0 ? localizedNotes : notes,
        notesI18n,
        releasePage,
        downloadUrl,
        patchUrl,
        patchManifestUrl,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    ok: false,
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    autoUpdate: Boolean(autoUpdate),
    updateMode: "",
    expectedBytes: 0,
    notes: [],
    notesI18n: {},
    releasePage: "https://github.com/ssesweb/local-mcp/releases/latest",
    checkedAt: new Date().toISOString(),
    error: `检查更新失败: ${lastErr || "网络不可达"}`,
  };
}

function normalizeAction(action) {
  const clean = String(action || "status").trim().toLowerCase();
  if (["status", "check", "apply", "reload", "configure"].includes(clean)) return clean;
  return "status";
}

export async function invokeSelfUpdate(
  action = "status",
  {
    currentVersion = "",
    config = null,
    mcpRuntime = null,
    autoUpdateArg = undefined,
    force = false,
    onToolsChanged = null,
    onMeshRefresh = null,
    timeoutMs = 45000,
  } = {}
) {
  const resolvedAction = normalizeAction(action);
  const state = config?.state || {};
  const resolvedVersion = String(currentVersion || state.version || "");
  const artifactDir = String(state.artifactDir || "");
  const uiLanguage = String(state.uiLanguage || "auto");
  const hasAutoUpdateArg = typeof autoUpdateArg === "boolean";

  if (typeof process.send === "function") {
    const supervisorRes = await new Promise((resolve, reject) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        process.off("message", onMessage);
        reject(new Error(`Desktop supervisor self_update timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      function onMessage(msg) {
        if (!msg || msg.type !== "mcp-supervisor-res" || msg.requestId !== requestId) return;
        clearTimeout(timer);
        process.off("message", onMessage);
        if (msg.ok === false && msg.error) {
          reject(new Error(String(msg.error)));
          return;
        }
        resolve(msg.result);
      }

      process.on("message", onMessage);
      try {
        process.send({
          type: "mcp-supervisor-req",
          requestId,
          action: resolvedAction,
          force: Boolean(force),
          ...(hasAutoUpdateArg ? { autoUpdate: Boolean(autoUpdateArg) } : {}),
          ...(mcpRuntime ? { mcpRuntime } : {}),
          uiLanguage,
        });
      } catch (err) {
        clearTimeout(timer);
        process.off("message", onMessage);
        reject(err);
      }
    });

    const isLegacyReloadFallback =
      resolvedAction === "reload" && !supervisorRes?.reloading && !supervisorRes?.reloaded;
    const isLegacyConfigureFallback =
      resolvedAction === "configure" && !supervisorRes?.configured && hasAutoUpdateArg;

    if (resolvedAction === "reload" && supervisorRes?.reloading) {
      recordReloadNotificationMarker(artifactDir);
      try {
        onToolsChanged?.({ reason: "self_update_reload" });
      } catch {}
    }

    const effectiveAutoUpdate =
      typeof supervisorRes?.autoUpdate === "boolean"
        ? supervisorRes.autoUpdate
        : typeof supervisorRes?.upgradeInfo?.autoUpdate === "boolean"
        ? supervisorRes.upgradeInfo.autoUpdate
        : readAutoUpdateSetting(artifactDir);

    const upgradeInfo = normalizeUpgradeInfo(
      supervisorRes?.upgradeInfo || supervisorRes || {},
      {
        currentVersion: resolvedVersion,
        uiLanguage,
        autoUpdate: effectiveAutoUpdate,
      }
    );

    if (isLegacyReloadFallback || isLegacyConfigureFallback) {
      return {
        ok: false,
        action: resolvedAction,
        legacySupervisor: true,
        reloading: false,
        liveRestartSupported: false,
        mode: "desktop-ipc-legacy",
        ...upgradeInfo,
        ...(mcpRuntime ? { mcpRuntime } : {}),
        upgradeInfo,
        message:
          "当前运行中的桌面端父进程尚未加载最新 Supervisor IPC（仅支持旧版 check/apply）。请在桌面端开关一次连接或重启一次 LocalMCP 客户端以永久激活原地 reload 与远程 configure。",
      };
    }

    return {
      ...supervisorRes,
      action: resolvedAction,
      autoUpdate: upgradeInfo.autoUpdate,
      ...(mcpRuntime ? { mcpRuntime: supervisorRes?.mcpRuntime || mcpRuntime } : {}),
      upgradeInfo,
    };
  }

  let autoUpdate = readAutoUpdateSetting(artifactDir);
  if (hasAutoUpdateArg) {
    autoUpdate = writeStandaloneAutoUpdateSetting(artifactDir, autoUpdateArg);
  }

  if (resolvedAction === "configure") {
    const upgradeInfo = getCachedUpgradeSummary({ config });
    return {
      ok: true,
      action: "configure",
      configured: true,
      autoUpdate: upgradeInfo.autoUpdate,
      mode: "standalone",
      liveHotSwapSupported: false,
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
      message: `已持久化更新策略：autoUpdate=${upgradeInfo.autoUpdate}。`,
    };
  }

  if (resolvedAction === "status") {
    const upgradeInfo = getCachedUpgradeSummary({ config });
    return {
      ok: true,
      action: "status",
      ...(hasAutoUpdateArg ? { configured: true } : {}),
      mode: "standalone",
      liveHotSwapSupported: false,
      ...upgradeInfo,
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
    };
  }

  if (resolvedAction === "reload") {
    let configReloaded = false;
    if (typeof config?.reload === "function") {
      configReloaded = Boolean(config.reload({ force: true }));
    }
    invalidateDiscoveryCache();
    let skillsRefreshed = false;
    if (typeof onMeshRefresh === "function") {
      try {
        skillsRefreshed = Boolean(await onMeshRefresh());
      } catch {}
    }
    let notifiedSessions = 0;
    if (typeof onToolsChanged === "function") {
      try {
        notifiedSessions = Number(onToolsChanged({ reason: "standalone_reload" }) || 0);
      } catch {}
    }
    const upgradeInfo = getCachedUpgradeSummary({ config });
    return {
      ok: true,
      action: "reload",
      reloading: false,
      configReloaded,
      skillsRefreshed,
      notifiedSessions,
      liveRestartSupported: false,
      mode: "standalone",
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
      message:
        "独立命令行/Server 模式下无法由父进程原地拉起新子进程；已完成配置热加载、技能文件刷新与工具变更通知广播（若修改了 JS 源码需重启独立进程生效）。",
    };
  }

  const remote = await checkRemoteVersion(resolvedVersion, {
    uiLanguage,
    platform: state.platform || process.platform,
    autoUpdate,
  });
  if (artifactDir && remote.ok) {
    writeCachedUpdateState(artifactDir, { ...remote, autoUpdate });
  }
  const upgradeInfo = normalizeUpgradeInfo(remote, {
    currentVersion: resolvedVersion,
    uiLanguage,
    autoUpdate,
  });

  if (resolvedAction === "check") {
    return {
      ...upgradeInfo,
      ok: remote.ok,
      action: "check",
      ...(hasAutoUpdateArg ? { configured: true } : {}),
      mode: "standalone",
      liveHotSwapSupported: false,
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
      ...(remote.error ? { error: remote.error } : {}),
    };
  }

  if (!remote.ok) {
    return {
      ...upgradeInfo,
      ok: false,
      action: "apply",
      updated: false,
      mode: "standalone",
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
      error: remote.error,
    };
  }

  if (!remote.hasUpdate && !force) {
    return {
      ok: true,
      action: "apply",
      updated: false,
      alreadyLatest: true,
      mode: "standalone",
      ...upgradeInfo,
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
    };
  }

  if (mcpRuntime?.reloadRequired && !force) {
    return {
      ok: false,
      action: "apply",
      updated: false,
      blocked: true,
      requiresForce: true,
      reason: "local_code_modified_reload_required",
      mode: "standalone",
      ...upgradeInfo,
      mcpRuntime,
      upgradeInfo,
      message:
        "检测到磁盘 src/ 存在未重载的本地代码改动（reloadRequired=true）。为防止覆盖本地改动，已拦截升级；如需强制继续请传入 force=true。",
    };
  }

  if (!autoUpdate && !force) {
    return {
      ok: false,
      action: "apply",
      updated: false,
      blocked: true,
      requiresForce: true,
      reason: "auto_update_disabled",
      mode: "standalone",
      ...upgradeInfo,
      ...(mcpRuntime ? { mcpRuntime } : {}),
      upgradeInfo,
      message:
        "当前已禁用自动更新（autoUpdate=false）。如确需应用更新，请传入 force=true 调用 action='apply'。",
    };
  }

  return {
    ok: false,
    action: "apply",
    updated: false,
    mode: "standalone_or_legacy_supervisor",
    ...upgradeInfo,
    ...(mcpRuntime ? { mcpRuntime } : {}),
    upgradeInfo,
    message:
      "当前后端运行在独立命令行或旧版桌面壳下（未挂载 IPC 热切换通道）。请先升级一次桌面端至 v0.0.10+，后续即可直接通过 MCP 全自动无感自更新。",
  };
}
