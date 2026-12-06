"use strict";

const {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  shell,
  Tray,
} = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {
  activateStagedHotPatch,
  cleanupLegacyProgramFilesInstall,
  consumeReconnectMarker,
  isSafeIdleWindow,
  launchMacSilentInstaller,
  launchWindowsSilentInstaller,
  resolveMacAppBundlePath,
  tryBootHotOverride,
  writeReconnectMarker,
} = require("./hot-updater.cjs");

if (tryBootHotOverride(__dirname)) {
  return;
}

const { createAppIconPng, createMacTrayIconPng } = require("./icon-gen.cjs");
const { migrateLegacyUserData } = require("./migration.cjs");
const { RuntimeManager } = require("./runtime-manager.cjs");

const APP_DISPLAY_NAME = "本地智控";
const APP_WINDOW_TITLE = "本地智控 · LocalMCP";
const APP_DIR = path.resolve(__dirname, "..");
const EXE_DIR = path.dirname(process.execPath);
const IS_PORTABLE_MODE = fs.existsSync(path.join(EXE_DIR, "portable.flag"));
const IS_DEV_REPO = fs.existsSync(path.join(APP_DIR, ".git")) && !IS_PORTABLE_MODE;
const IS_SILENT_LAUNCH = process.argv.includes("--silent");
const IS_SMOKE_TEST = process.argv.includes("--smoke-test");
const IS_HOT_RELAUNCH = process.argv.includes("--hot-relaunch");
const IS_RECONNECT_ONCE = process.argv.includes("--reconnect-once");

// Fix userData to a pure-ASCII, space-free directory (%APPDATA%\local-mcp / ~/Library/Application Support/local-mcp).
app.setName(APP_DISPLAY_NAME);
const FIXED_USER_DATA_DIR = path.join(app.getPath("appData"), "local-mcp");
app.setPath("userData", FIXED_USER_DATA_DIR);
if (process.platform === "win32") {
  app.setAppUserModelId("dev.localmcp.desktop");
}

function resolveRuntimePaths() {
  let migrationResult = null;
  if (!IS_PORTABLE_MODE && !IS_DEV_REPO) {
    try {
      migrationResult = migrateLegacyUserData({
        appDataDir: app.getPath("appData"),
        targetDataDir: FIXED_USER_DATA_DIR,
      });
    } catch {
      migrationResult = null;
    }
  }

  const dataDir = IS_PORTABLE_MODE
    ? path.join(EXE_DIR, "data")
    : IS_DEV_REPO
    ? APP_DIR
    : FIXED_USER_DATA_DIR;
  const binCandidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "bin") : "",
    path.join(EXE_DIR, "resources", "bin"),
    path.join(APP_DIR, "bin"),
  ];
  const binDir = binCandidates.find((d) => d && fs.existsSync(d)) || "";
  return {
    appDir: APP_DIR,
    dataDir,
    binDir,
    isBundled: !IS_DEV_REPO,
    mode: IS_PORTABLE_MODE ? "portable" : IS_DEV_REPO ? "dev" : "installed",
    migrationResult,
  };
}

let activeRuntimeForErrors = null;
process.on("uncaughtException", (err) => {
  const code = err && err.code ? String(err.code) : "";
  const msg = err && err.message ? String(err.message) : String(err);
  if (msg === "aborted" || code === "ECONNRESET" || code === "EPIPE") {
    return;
  }
  activeRuntimeForErrors?.writeAppLog("error", `uncaughtException: ${err?.stack || msg}`);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
  if (msg === "aborted" || msg.includes("AbortError")) {
    return;
  }
  activeRuntimeForErrors?.writeAppLog("error", `unhandledRejection: ${msg}`);
});

let gotSingleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock && IS_HOT_RELAUNCH) {
  const waitBuf = new Int32Array(new SharedArrayBuffer(4));
  for (let i = 0; i < 20 && !gotSingleInstanceLock; i += 1) {
    Atomics.wait(waitBuf, 0, 0, 150);
    gotSingleInstanceLock = app.requestSingleInstanceLock();
  }
}
if (!gotSingleInstanceLock) {
  app.quit();
}

class McpDesktopApplication {
  constructor() {
    this.win = null;
    this.tray = null;
    this.quitting = false;
    this.disposedDone = false;
    this.startedAtMs = Date.now();
    this.updatePollTimer = null;
    this.idleUpdateTimer = null;
    this.overrideRendererIndex = "";
    this.lastTrayLevel = "";
    this.rendererWatcher = null;
    this.uiCopyMod = null;
    const paths = resolveRuntimePaths();
    this.runtimePaths = paths;
    this.runtime = new RuntimeManager(paths.appDir, {
      dataDir: paths.dataDir,
      binDir: paths.binDir,
      isBundled: paths.isBundled,
      mode: paths.mode,
    });
    activeRuntimeForErrors = this.runtime;
    if (paths.migrationResult?.migrated) {
      this.runtime.writeAppLog(
        "info",
        `已从旧版目录安全复制迁移配置 (${paths.migrationResult.copiedItems.length} 项): ${paths.migrationResult.sourceDir}`
      );
    }

    this.appIcon = nativeImage.createFromBuffer(createAppIconPng(64, null));
    const makeTrayIcon = (level) => {
      if (process.platform === "darwin") {
        const img = nativeImage.createFromBuffer(createMacTrayIconPng(36, level), {
          width: 18,
          height: 18,
          scaleFactor: 2,
        });
        img.setTemplateImage(true);
        return img;
      }
      return nativeImage.createFromBuffer(createAppIconPng(32, level));
    };
    this.trayIcons = {
      healthy: makeTrayIcon("healthy"),
      partial: makeTrayIcon("partial"),
      error: makeTrayIcon("error"),
      stopped: makeTrayIcon("stopped"),
    };
  }

  isEffectiveDark() {
    const mode = this.runtime.settings?.theme || "auto";
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return nativeTheme.shouldUseDarkColors;
  }

  getOverlayColors() {
    const dark = this.isEffectiveDark();
    return dark
      ? { color: "#151412", symbolColor: "#9e988e", height: 40 }
      : { color: "#ffffff", symbolColor: "#666159", height: 40 };
  }

  syncWindowOverlayTheme() {}

  async bootstrap() {
    Menu.setApplicationMenu(null);
    try {
      this.uiCopyMod = await import("../src/ui/copy.js");
    } catch {}
    this.registerIpcHandlers();
    this.bindRuntimeEvents();
    const silent = IS_SILENT_LAUNCH || Boolean(this.runtime.settings.silentStartup);
    const lightweight = this.runtime.settings.lightweightModeOnClose !== false;
    if (!silent || IS_SMOKE_TEST || !lightweight) {
      this.createMainWindow({ forceShow: false });
    } else if (process.platform === "darwin") {
      app.dock?.hide();
    }
    this.createTray();
    if (IS_DEV_REPO) {
      this.watchRendererFiles();
    }
    await this.runtime.initialize();
    this.updateTray(this.runtime.getSnapshot());
    if (!IS_SMOKE_TEST) {
      if (this.runtimePaths.mode === "installed") {
        if (this.runtime.settings.launchAtStartup) {
          this.applyAutoLaunchSetting(true, this.runtime.settings.silentStartup);
        }
        try {
          cleanupLegacyProgramFilesInstall({
            execPath: process.execPath,
            dataDir: this.runtimePaths.dataDir,
          });
        } catch {}
      }
      const shouldReconnect = IS_RECONNECT_ONCE || consumeReconnectMarker(this.runtimePaths.dataDir);
      if (this.runtime.settings.autoConnect || shouldReconnect) {
        void this.runtime.startSession();
      }
      const pollAndStage = async () => {
        if (this.quitting || this.runtime.settings.autoUpdate === false) return;
        try {
          const info = await this.runtime.checkForUpdates({ silent: true });
          if (info?.hasUpdate && this.runtime.settings.autoUpdate !== false && !info.readyToApply) {
            await this.runtime.stageHotUpdateIfCompatible({ silent: true });
          }
        } catch {}
      };
      setTimeout(() => {
        void pollAndStage();
      }, 4000);
      this.updatePollTimer = setInterval(() => {
        void pollAndStage();
      }, 90 * 60 * 1000);
      this.updatePollTimer.unref?.();

      this.idleUpdateTimer = setInterval(() => {
        if (this.quitting || this.runtime.settings.autoUpdate === false) return;
        if (!this.runtime.updateInfo?.readyToApply) return;
        const isWindowActive = Boolean(
          this.win && !this.win.isDestroyed() && this.win.isVisible() && this.win.isFocused()
        );
        const check = isSafeIdleWindow({
          dataDir: this.runtimePaths.dataDir,
          startedAtMs: this.startedAtMs,
          isWindowActive,
        });
        if (check.safe) {
          const wasVisible = Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
          this.runtime.writeAppLog(
            "info",
            `Auto-applying staged hot-update v${this.runtime.updateInfo.latestVersion} during idle window`
          );
          void this.applyOrRelaunchHotUpdate({ forceSilent: !wasVisible });
        }
      }, 3 * 60 * 1000);
      this.idleUpdateTimer.unref?.();
    }

    nativeTheme.on("updated", () => {
      this.syncWindowOverlayTheme();
    });

    if (IS_SMOKE_TEST) {
      setTimeout(async () => {
        const snap = this.runtime.getSnapshot();
        process.stdout.write(
            `MCP_DESKTOP_SMOKE_OK:${JSON.stringify({
              phase: snap.phase,
              hasTray: Boolean(this.tray),
              hasWindow: Boolean(this.win && !this.win.isDestroyed()),
              mode: this.runtimePaths.mode,
              dataDir: this.runtimePaths.dataDir,
              hasBundledSsh: fs.existsSync(this.runtime.resolveSshBinary()),
              hasBundledCloudflared: fs.existsSync(this.runtime.resolveCloudflaredBinary()),
            })}\n`
        );
        this.quitting = true;
        this.disposedDone = true;
        this.rendererWatcher?.close?.();
        await this.runtime.dispose();
        app.exit(0);
      }, 900);
    }
  }

  resolveRendererIndex() {
    if (this.overrideRendererIndex && fs.existsSync(this.overrideRendererIndex)) {
      return this.overrideRendererIndex;
    }
    return path.join(__dirname, "renderer-dist", "index.html");
  }

  watchRendererFiles() {
    const watchDir = path.join(__dirname, "renderer-dist");
    if (!fs.existsSync(watchDir)) return;
    let reloadDebounce = null;
    try {
      this.rendererWatcher = fs.watch(watchDir, () => {
        clearTimeout(reloadDebounce);
        reloadDebounce = setTimeout(() => {
          if (this.win && !this.win.isDestroyed() && !this.quitting) {
            this.win.webContents.reloadIgnoringCache();
          }
        }, 180);
      });
    } catch {}
  }

  createMainWindow({ forceShow = false } = {}) {
    const silent = !forceShow && (IS_SILENT_LAUNCH || Boolean(this.runtime.settings.silentStartup));
    const dark = this.isEffectiveDark();
    const isMac = process.platform === "darwin";

    const win = new BrowserWindow({
      title: APP_WINDOW_TITLE,
      icon: this.appIcon,
      width: 880,
      height: 560,
      minWidth: 800,
      minHeight: 500,
      show: false,
      frame: isMac ? true : false,
      ...(isMac ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 11 } } : {}),
      backgroundColor: dark ? "#111110" : "#f5f4f1",
      autoHideMenuBar: true,
      webPreferences: {
        preload: this.overridePreloadPath && fs.existsSync(this.overridePreloadPath)
          ? this.overridePreloadPath
          : path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.win = win;

    win.once("ready-to-show", () => {
      if (this.win !== win || win.isDestroyed()) return;
      if ((forceShow || !silent) && !IS_SMOKE_TEST && !this.quitting) {
        if (process.platform === "darwin") {
          app.dock?.show();
        }
        win.show();
        win.focus();
      } else if (process.platform === "darwin" && silent) {
        app.dock?.hide();
      }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://") || url.startsWith("http://")) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    win.on("close", (event) => {
      if (this.quitting) return;
      const lightweight = this.runtime.settings.lightweightModeOnClose !== false;
      if (lightweight) {
        if (process.platform === "darwin") {
          app.dock?.hide();
        }
        return;
      }
      event.preventDefault();
      win.hide();
      if (process.platform === "darwin") {
        app.dock?.hide();
      }
    });

    win.on("closed", () => {
      if (this.win === win) {
        this.win = null;
      }
    });

    void win.loadFile(this.resolveRendererIndex());
  }

  showMainWindow() {
    if (this.quitting) return;
    if (!this.win || this.win.isDestroyed()) {
      this.createMainWindow({ forceShow: true });
      return;
    }
    if (process.platform === "darwin") {
      app.dock?.show();
    }
    if (this.win.isMinimized()) {
      this.win.restore();
    }
    this.win.show();
    this.win.focus();
  }

  createTray() {
    const snap = this.runtime.getSnapshot();
    const icon = this.trayIcons[snap.trayLevel] || this.trayIcons.stopped;
    this.tray = new Tray(icon);
    this.tray.setToolTip(APP_WINDOW_TITLE);
    this.tray.on("click", () => this.showMainWindow());
    this.tray.on("double-click", () => this.showMainWindow());
    this.rebuildTrayMenu(snap);
  }

  getTrayCopy(snapshot) {
    const pref = snapshot?.settings?.language || this.runtime.settings?.language || "auto";
    const sysLocale = (() => {
      try {
        return app.getLocale();
      } catch {
        return "zh";
      }
    })();
    if (this.uiCopyMod?.getUiCopy) {
      return this.uiCopyMod.getUiCopy(pref, sysLocale);
    }
    return null;
  }

  updateTray(snapshot) {
    if (!this.tray) return;
    const level = snapshot.trayLevel || "stopped";
    if (level !== this.lastTrayLevel) {
      this.tray.setImage(this.trayIcons[level] || this.trayIcons.stopped);
      this.lastTrayLevel = level;
    }
    const copy = this.getTrayCopy(snapshot);
    const t = copy?.desktop?.tray || {
      idle: "未连接",
      connecting: "正在建立隧道",
      connected: "已连接",
      disconnecting: "正在断开",
      error: "连接未成功",
    };
    const appTitle = copy?.brand?.name || APP_DISPLAY_NAME;
    this.tray.setToolTip(`${appTitle} - ${t[snapshot.phase] || t.idle}`);
    this.rebuildTrayMenu(snapshot, copy);
  }

  rebuildTrayMenu(snapshot, copy = this.getTrayCopy(snapshot)) {
    if (!this.tray) return;
    const isConnected = snapshot.phase === "connected";
    const isBusy = snapshot.phase === "connecting" || snapshot.phase === "disconnecting";
    const t = copy?.desktop?.tray || {
      showWindow: "显示主窗口",
      copyUrl: "复制连接地址",
      openCockpit: "打开远程工作台",
      disconnect: "断开连接",
      connectLast: "开启连接 (沿用上次权限)",
      quit: "退出",
    };

    const menu = Menu.buildFromTemplate([
      {
        label: t.showWindow,
        click: () => this.showMainWindow(),
      },
      {
        label: t.copyUrl,
        enabled: snapshot.hasConnectorUrl,
        click: () => {
          const full = this.runtime.getConnectorUrl({ masked: false });
          if (full) clipboard.writeText(full);
        },
      },
      {
        label: t.openCockpit,
        enabled: snapshot.hasConnectorUrl,
        click: () => {
          const uiUrl = this.runtime.getWebUiUrl({ masked: false });
          if (uiUrl) shell.openExternal(uiUrl);
        },
      },
      { type: "separator" },
      {
        label: isConnected ? t.disconnect : t.connectLast,
        enabled: !isBusy,
        click: () => {
          if (isConnected) {
            void this.runtime.stopSession();
          } else {
            this.showMainWindow();
            void this.runtime.startSession();
          }
        },
      },
      { type: "separator" },
      {
        label: t.quit,
        click: () => {
          this.quitting = true;
          app.quit();
        },
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  bindRuntimeEvents() {
    this.runtime.on("state", (state) => {
      this.updateTray(state);
      this.syncWindowOverlayTheme();
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:state", state);
      }
    });
    this.runtime.on("audit-event", (entry) => {
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:audit-event", entry);
      }
    });
    this.runtime.on("log-line", (entry) => {
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send("mcp-desktop:log-line", entry);
      }
    });
    this.runtime.on("request-hot-apply", () => {
      const wasVisible = Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
      void this.applyOrRelaunchHotUpdate({ forceSilent: !wasVisible }).catch((err) => {
        this.runtime.writeAppLog("error", `MCP self_update hot-apply failed: ${err?.message || err}`);
      });
    });
  }

  applyAutoLaunchSetting(launchAtStartup, silentStartup) {
    try {
      app.setLoginItemSettings({
        openAtLogin: Boolean(launchAtStartup),
        openAsHidden: Boolean(silentStartup),
        args: silentStartup ? ["--silent"] : [],
      });
    } catch {}
  }

  async applyOrRelaunchHotUpdate({ forceSilent = false } = {}) {
    const activated = activateStagedHotPatch({
      dataDir: this.runtimePaths.dataDir,
      currentVersion: this.runtime.appVersion,
    });
    if (!activated) {
      throw new Error("No staged hot update available to activate.");
    }

    // Preserve active tunnel (especially ephemeral temporary domains!) and secret key by hot-swapping backend + UI in place!
    if (this.runtime.phase === "connected") {
      await this.runtime.hotSwapBackendAndVersion(activated);
      this.overrideRendererIndex = path.join(activated.appDir, "desktop", "renderer-dist", "index.html");
      const nextPreload = path.join(activated.appDir, "desktop", "preload.cjs");
      if (fs.existsSync(nextPreload)) {
        this.overridePreloadPath = nextPreload;
      }
      if (this.win && !this.win.isDestroyed()) {
        // Defer reload slightly so IPC response resolves cleanly in renderer before navigation
        setTimeout(() => {
          if (!this.win || this.win.isDestroyed() || this.quitting) return;
          if (!fs.existsSync(path.join(__dirname, "preload.cjs"))) {
            const wasVisible = this.win.isVisible();
            this.win.destroy();
            this.win = null;
            if (wasVisible) this.createMainWindow({ forceShow: true });
          } else {
            void this.win.loadFile(this.resolveRendererIndex());
          }
        }, 120);
      }
      return { ok: true, inPlace: true, version: activated.version };
    }

    const relaunchArgs = ["--hot-relaunch"];
    if (forceSilent) relaunchArgs.push("--silent");

    this.quitting = true;
    this.disposedDone = true;
    clearInterval(this.updatePollTimer);
    clearInterval(this.idleUpdateTimer);
    this.rendererWatcher?.close?.();
    await this.runtime.dispose().catch(() => {});
    try { app.releaseSingleInstanceLock(); } catch {}
    app.relaunch({ args: relaunchArgs });
    app.exit(0);
    return { ok: true, inPlace: false, version: activated.version };
  }

  registerIpcHandlers() {
    ipcMain.handle("mcp-desktop:invoke", async (_event, action, payload = {}) => {
      switch (action) {
        case "getState":
          return this.runtime.getSnapshot();
        case "winMinimize":
          this.win?.minimize();
          return { ok: true };
        case "winToggleMaximize":
          if (this.win?.isMaximized()) this.win.unmaximize();
          else this.win?.maximize();
          return { ok: true, maximized: Boolean(this.win?.isMaximized()) };
        case "winClose":
          this.win?.close();
          return { ok: true };
        case "startSession":
          return await this.runtime.startSession(payload);
        case "stopSession":
          return await this.runtime.stopSession();
        case "authorizeCloudflare":
          return await this.runtime.authorizeCloudflareLogin({ reset: Boolean(payload?.reset) });
        case "cancelCloudflareAuth":
          return this.runtime.cancelCloudflareAuth();
        case "copyConnectorUrl": {
          const full = this.runtime.getConnectorUrl({ masked: false });
          if (!full) throw new Error("当前尚未建立连接");
          clipboard.writeText(full);
          return { ok: true };
        }
        case "copyText":
          clipboard.writeText(String(payload.text ?? ""));
          return { ok: true };
        case "updatePermission":
          return await this.runtime.updatePermission(payload.key, Boolean(payload.enabled));
        case "updatePermissionsBatch":
          return await this.runtime.updatePermissionsBatch(payload.permissions || {});
        case "pickDirectory": {
          const res = await dialog.showOpenDialog(this.win, {
            title: "选择授权访问的目录",
            properties: ["openDirectory"],
          });
          if (res.canceled || !res.filePaths?.[0]) return { canceled: true, path: null };
          return { canceled: false, path: res.filePaths[0] };
        }
        case "setWorkspaceRoots":
          return await this.runtime.setWorkspaceRoots(payload.roots);
        case "updateAllowedRoots":
          return await this.runtime.updateAllowedRoots(payload.roots);
        case "setAutoScanDrives":
          return await this.runtime.setAutoScanDrives(Boolean(payload.enabled));
        case "rescanDrives":
          return await this.runtime.rescanDrives();
        case "updateDesktopSettings": {
          const updated = this.runtime.saveSettings(payload);
          if (payload.launchAtStartup !== undefined || payload.silentStartup !== undefined) {
            this.applyAutoLaunchSetting(updated.launchAtStartup, updated.silentStartup);
          }
          this.syncWindowOverlayTheme();
          this.runtime.emitState();
          return this.runtime.getSnapshot();
        }
        case "getGuide":
          return {
            content: this.runtime.readGuideContent(),
            preview: await this.runtime.buildInstructionPreview(),
          };
        case "saveGuide": {
          const saved = this.runtime.saveGuideContent(payload.content);
          return {
            ...saved,
            preview: await this.runtime.buildInstructionPreview(),
          };
        }
        case "previewGuide":
          return await this.runtime.buildInstructionPreview(payload?.content);
        case "setAutoInjectMesh":
          return await this.runtime.setAutoInjectMesh(Boolean(payload?.enabled));
        case "toggleSkillPack":
          return await this.runtime.setSkillPackEnabled(payload?.id, Boolean(payload?.enabled));
        case "setPrimarySkillDir": {
          const { cleanupOwnedMeshEverywhere, meshInstalled } = await import("../src/core/mesh.js");
          const { uninstallSkillPack } = await import("../src/core/skill-packs.js");
          const oldPrimary = this.runtime.settings.primarySkillDir;
          let dir = "";
          if (!payload.reset) {
            const result = await dialog.showOpenDialog(this.win, { properties: ["openDirectory"] });
            if (result.canceled) return;
            dir = result.filePaths[0];
          }
          const homedir = require("node:os").homedir();
          const prevResolved = path.resolve(oldPrimary || path.join(homedir, ".agents", "skills"));
          const nextResolved = path.resolve(dir || path.join(homedir, ".agents", "skills"));
          if (prevResolved !== nextResolved) {
            if (this.runtime.settings.autoInjectMesh !== false) {
              cleanupOwnedMeshEverywhere(this.runtime.settings.meshDir || oldPrimary, homedir);
            }
            for (const packId of this.runtime.settings.enabledSkillPacks || []) {
              try {
                uninstallSkillPack(packId, { primarySkillDir: oldPrimary, homedir });
              } catch {}
            }
          }
          const meshDir =
            this.runtime.settings.autoInjectMesh !== false
              ? nextResolved
              : this.runtime.settings.meshDir || (meshInstalled(oldPrimary) ? prevResolved : "");
          this.runtime.saveSettings({ primarySkillDir: dir, meshDir });
          await this.runtime.discoverLocalTools({ autoSync: true });
          await this.runtime.notifyActiveBackendReload();
          this.runtime.emitState();
          return;
        }
        case "installMesh":
        case "uninstallMesh": {
          const mesh = await import("../src/core/mesh.js");
          const dir = this.runtime.settings.primarySkillDir;
          if (action === "installMesh") {
            mesh.installMesh(dir, payload.targets, undefined, this.runtime.settings.language || "auto");
          } else {
            mesh.uninstallMesh(this.runtime.settings.meshDir || dir);
          }
          this.runtime.saveSettings({ meshDir: action === "installMesh" ? path.resolve(dir || path.join(require("node:os").homedir(), ".agents", "skills")) : "" });
          return;
        }
        case "openAuditFile": {
          const current = path.join(this.runtime.auditDir, "actions.jsonl");
          const legacy = path.join(this.runtime.auditDir, "events.jsonl");
          const file = fs.existsSync(legacy) && (!fs.existsSync(current) || !fs.statSync(current).size) ? legacy : current;
          fs.mkdirSync(this.runtime.auditDir, { recursive: true });
          fs.closeSync(fs.openSync(file, "a"));
          const error = await shell.openPath(file);
          if (error) throw Error(error);
          return;
        }
        case "discoverLocalTools":
          return this.runtime.discoverLocalTools();
        case "importLocalFrpcConfig":
          return this.runtime.importLocalFrpcConfig();
        case "importFrpConfigFile": {
          const res = await dialog.showOpenDialog(this.win, {
            title: "选择 frpc 配置文件",
            properties: ["openFile"],
            filters: [
              { name: "FRP 配置文件", extensions: ["toml", "ini", "conf", "txt"] },
              { name: "所有文件", extensions: ["*"] },
            ],
          });
          if (res.canceled || !res.filePaths?.[0]) return { canceled: true, found: false };
          return this.runtime.importFrpConfigFromFile(res.filePaths[0]);
        }
        case "testFrpConnection":
          return await this.runtime.testFrpConnection(payload || {});
        case "respondCommunityPrompt":
          return this.runtime.respondCommunityPrompt(payload?.action);
        case "checkUpdates":
          return await this.runtime.checkForUpdates({ silent: Boolean(payload?.silent) });
        case "installUpdate": {
          if (!payload?.forceFull) {
            const hotRes = await this.runtime.stageHotUpdateIfCompatible({ silent: false });
            if (hotRes?.mode === "error") {
              throw new Error(`增量更新包下载失败 (${hotRes.reason || "network_error"})，请稍后重试`);
            }
            if (hotRes?.mode === "hot") {
              if (this.runtime.phase === "connected") {
                const swapRes = await this.applyOrRelaunchHotUpdate({ forceSilent: false });
                return { ok: true, hotApplied: true, inPlace: swapRes.inPlace, version: swapRes.version };
              }
              setTimeout(() => {
                void this.applyOrRelaunchHotUpdate({ forceSilent: false });
              }, 250);
              return { ok: true, hotApplied: true, inPlace: false };
            }
          }
          const prep = await this.runtime.downloadAndPrepareUpdate();
          const wasConnected = this.runtime.phase === "connected";
          const wasVisible = Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
          const relaunchArgs = [];
          if (!wasVisible) relaunchArgs.push("--silent");
          if (wasConnected) {
            relaunchArgs.push("--reconnect-once");
            writeReconnectMarker(this.runtimePaths.dataDir);
          }

          if (process.platform === "win32" && prep.ext === ".exe" && this.runtimePaths.mode === "installed") {
            launchWindowsSilentInstaller({
              installerPath: prep.installerPath,
              currentPid: process.pid,
              relaunchArgs,
            });
            setTimeout(() => {
              this.quitting = true;
              app.quit();
            }, 350);
            return { ok: true, launchedInstaller: true, silent: true, installerPath: prep.installerPath };
          }
          if (process.platform === "darwin" && prep.ext === ".zip") {
            const appBundlePath = resolveMacAppBundlePath(process.execPath);
            if (appBundlePath) {
              launchMacSilentInstaller({
                zipPath: prep.installerPath,
                currentPid: process.pid,
                appBundlePath,
                relaunchArgs,
              });
              setTimeout(() => {
                this.quitting = true;
                app.quit();
              }, 350);
              return { ok: true, launchedInstaller: true, silent: true, installerPath: prep.installerPath };
            }
          }
          await shell.openPath(prep.installerPath);
          return { ok: true, launchedInstaller: false, installerPath: prep.installerPath };
        }
        case "openExternalUrl": {
          const rawUrl = String(payload?.url || "").trim();
          const isAllowed =
            /^https:\/\/[a-zA-Z0-9.-]+/.test(rawUrl) ||
            /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(rawUrl);
          if (!isAllowed) {
            throw new Error("仅允许打开 HTTPS 或本机回环链接");
          }
          await shell.openExternal(rawUrl);
          return { ok: true };
        }
        case "getLogs":
          return { records: this.runtime.readLogs(payload.source || "audit", payload.limit || 300) };
        case "clearLogs":
          return await this.runtime.clearLog(payload.source || "audit");
        case "openPath": {
          const target =
            payload.which === "logs"
              ? this.runtime.logDir
              : payload.which === "audit"
              ? this.runtime.auditDir
              : payload.path || this.runtimePaths.dataDir;
          await shell.openPath(target);
          return { ok: true };
        }
        default:
          throw new Error(`Unknown action: ${action}`);
      }
    });
  }
}

if (gotSingleInstanceLock) {
  let desktopApp = null;

  app.on("window-all-closed", (event) => {
    event.preventDefault();
  });

  app.on("second-instance", () => {
    desktopApp?.showMainWindow();
  });

  app.on("activate", () => {
    desktopApp?.showMainWindow();
  });

  app.whenReady().then(async () => {
    desktopApp = new McpDesktopApplication();
    await desktopApp.bootstrap();
  });

  app.on("before-quit", (event) => {
    if (desktopApp && !desktopApp.disposedDone) {
      event.preventDefault();
      desktopApp.quitting = true;
      desktopApp.disposedDone = true;
      desktopApp.rendererWatcher?.close?.();
      void desktopApp.runtime.dispose().finally(() => {
        app.exit(0);
      });
    }
  });
}
