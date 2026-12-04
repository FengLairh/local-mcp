import { randomUUID } from "node:crypto";

const DEFAULT_UPDATE_SOURCES = [
  "https://cdn.jsdelivr.net/gh/ssesweb/local-mcp@main/version.json",
  "https://raw.githubusercontent.com/ssesweb/local-mcp/main/version.json",
  "https://api.github.com/repos/ssesweb/local-mcp/releases/latest",
];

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

export async function checkRemoteVersion(currentVersion, { sources = DEFAULT_UPDATE_SOURCES } = {}) {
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
      let releasePage = "https://github.com/ssesweb/local-mcp/releases/latest";
      let patchUrl = "";
      let patchManifestUrl = "";

      if (data?.version) {
        latestVersion = String(data.version).replace(/^v/i, "").trim();
        notes = Array.isArray(data.notes) ? data.notes.map(String) : [];
        releasePage = data.releasePage || releasePage;
        patchUrl =
          data.downloads?.patch ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/LocalMCP-${latestVersion}-app-patch.zip`;
        patchManifestUrl =
          data.downloads?.patchManifest ||
          `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-manifest.json`;
      } else if (data?.tag_name) {
        latestVersion = String(data.tag_name).replace(/^v/i, "").trim();
        notes = String(data.body || "")
          .split(/\r?\n/)
          .map((l) => l.replace(/^[-*]\s*/, "").trim())
          .filter(Boolean)
          .slice(0, 6);
        releasePage = data.html_url || releasePage;
        patchUrl = `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/LocalMCP-${latestVersion}-app-patch.zip`;
        patchManifestUrl = `https://github.com/ssesweb/local-mcp/releases/download/v${latestVersion}/patch-manifest.json`;
      }

      if (!latestVersion) continue;
      return {
        ok: true,
        currentVersion,
        latestVersion,
        hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
        notes,
        releasePage,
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
    error: `检查更新失败: ${lastErr || "网络不可达"}`,
  };
}

export async function invokeSelfUpdate(action = "check", { currentVersion, force = false, timeoutMs = 45000 } = {}) {
  if (typeof process.send === "function") {
    return await new Promise((resolve, reject) => {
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
          action,
          force: Boolean(force),
        });
      } catch (err) {
        clearTimeout(timer);
        process.off("message", onMessage);
        reject(err);
      }
    });
  }

  const remote = await checkRemoteVersion(currentVersion);
  if (action === "check") {
    return {
      ...remote,
      mode: "standalone",
      liveHotSwapSupported: false,
    };
  }

  if (!remote.ok) {
    return remote;
  }
  if (!remote.hasUpdate && !force) {
    return {
      ok: true,
      updated: false,
      alreadyLatest: true,
      mode: "standalone",
      currentVersion,
      latestVersion: remote.latestVersion,
    };
  }

  return {
    ok: false,
    updated: false,
    mode: "standalone_or_legacy_supervisor",
    currentVersion,
    latestVersion: remote.latestVersion,
    releasePage: remote.releasePage,
    notes: remote.notes,
    message:
      "当前后端运行在独立命令行或旧版桌面壳下（未挂载 IPC 热切换通道）。请先升级一次桌面端至 v0.0.10+，后续即可直接通过 MCP 全自动无感自更新。",
  };
}
