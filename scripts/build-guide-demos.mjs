#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commitSingleSnapshotOnAssets } from "./update-wechat-group-qr.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(REPO_ROOT, "desktop", "renderer-dist");

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(String(req.url || "/").split("?")[0]);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const filePath = path.resolve(rootDir, rel);
      if (!filePath.startsWith(path.resolve(rootDir)) || !existsSync(filePath) || !statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_MAP[ext] || "application/octet-stream" });
      createReadStream(filePath).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function recordAllViaPythonPlaywright(baseUrl, outDir) {
  const pyScript = String.raw`
import io, json, os, sys, time
from PIL import Image
from playwright.sync_api import sync_playwright

base_url = sys.argv[1]
out_dir = sys.argv[2]
os.makedirs(out_dir, exist_ok=True)

MOCK_INIT = """
(() => {
  const lang = window.__DEMO_LANG || 'zh';
  const listeners = [];
  let state = {
    platform: 'win32',
    dataDir: 'C:\\\\Users\\\\demo\\\\AppData\\\\Roaming\\\\local-mcp',
    phase: 'idle',
    phaseDetail: '',
    errorMessage: '',
    startedAt: 0,
    activeProvider: 'cloudflare_quick',
    publicOrigin: '',
    connectorUrl: '',
    connectorUrlMasked: '',
    webUiUrl: '',
    webUiUrlMasked: '',
    allowedRoots: ['C:\\\\Projects\\\\workspace', 'C:\\\\Projects\\\\docs'],
    permissions: {
      ALLOW_WRITES: true,
      ALLOW_SHELL: true,
      ALLOW_SCREENSHOT: true,
      ALLOW_OPEN: true,
      ALLOW_GUI: true,
      ALLOW_AGENTS: true
    },
    communityPrompt: { shouldShow: false, totalToolCalls: 12 },
    updateInfo: { currentVersion: '0.2.3', hasUpdate: false },
    settings: {
      language: lang,
      theme: 'dark',
      connectionMode: 'tunnel',
      tunnelProvider: 'auto',
      cfAuthAuthorized: true,
      cfAuthZoneName: 'example.com',
      cfAuthPrefix: 'mcp',
      cfAuthHostname: 'mcp.example.com',
      defaultCfAuthPrefix: 'mcp-pc',
      frpServerAddr: 'frp.example.com',
      frpServerPort: 7000,
      frpProxyType: 'http',
      frpCustomDomain: 'mcp.example.com',
      frpPublicUrl: 'https://mcp.example.com',
      frpConfigured: true,
      frpBinaryReady: true,
      autoConnect: false,
      autoUpdate: true,
      launchAtStartup: false,
      silentStartup: false,
      lightweightModeOnClose: true,
      rotateKeyEachSession: false,
      onboardingDismissed: true,
      copySecurityAcked: true,
      trayLightweightNotified: true,
      customSecretKey: 'demo-secret-key-8f92a1c4',
      deviceName: 'Studio-PC',
      defaultDeviceName: 'Studio-PC',
      guideSourceMode: 'auto',
      pinnedSkills: ['localmcp-mesh']
    }
  };

  let skillsData = {
    agents: [
      { id: 'codex', label: 'Codex', installed: true, sessionEnabled: true, skillCount: 18 },
      { id: 'claude', label: 'Claude Code', installed: true, sessionEnabled: true, skillCount: 18 }
    ],
    primaryDir: '~/.agents/skills',
    directories: [{ id: 'agents', label: 'Agents', path: '~/.agents/skills', isPrimary: true, count: 4 }],
    skills: [
      { name: 'localmcp-mesh', description: 'Cross-session local AI agent orchestration and live follow-up push', source: 'shared', exposed: true, pinned: true, path: '~/.agents/skills/localmcp-mesh' },
      { name: 'localmcp-calendar', description: 'Create and list native calendar events and reminders on Windows & macOS', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/localmcp-calendar' },
      { name: 'ui-frontend', description: 'Frontend design systems, restraint audit, and interactive motion craft', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/ui-frontend' },
      { name: 'web-perf', description: 'Core Web Vitals, LCP/CLS diagnostics, and rendering optimization', source: 'shared', exposed: true, pinned: false, path: '~/.agents/skills/web-perf' }
    ],
    packs: []
  };

  let guideData = {
    content: '- Keep responses concise and direct.\\n- Move deleted files to Recycle Bin.',
    preview: {
      totalChars: 420,
      guideSources: {
        mode: 'auto',
        activeFile: { id: 'codex', label: 'Codex', sharedLabels: ['Codex', 'Agents'], fileName: 'AGENTS.md', path: '~/.codex/AGENTS.md', charCount: 340 },
        files: [{ id: 'codex', label: 'Codex', sharedLabels: ['Codex', 'Agents'], fileName: 'AGENTS.md', path: '~/.codex/AGENTS.md', charCount: 340 }],
        missing: []
      }
    }
  };

  const emit = () => {
    const snap = JSON.parse(JSON.stringify(state));
    listeners.forEach((fn) => fn(snap));
  };

  window.mcpDesktop = {
    platform: 'win32',
    onState: (fn) => {
      listeners.push(fn);
      setTimeout(() => fn(JSON.parse(JSON.stringify(state))), 0);
      return () => {};
    },
    onAuditEvent: () => () => {},
    onLogLine: () => () => {},
    onUsage: () => () => {},
    invoke: async (channel, payload = {}) => {
      if (channel === 'getState') return JSON.parse(JSON.stringify(state));
      if (channel === 'startSession') {
        state.phase = 'connected';
        state.startedAt = Date.now() - 8000;
        state.publicOrigin = 'https://demo-7f9a.trycloudflare.com';
        state.connectorUrl = 'https://demo-7f9a.trycloudflare.com/mcp?secret-key=demo-secret';
        state.connectorUrlMasked = 'https://demo-7f9a.trycloudflare.com/mcp?secret-key=••••••••';
        state.webUiUrl = 'https://demo-7f9a.trycloudflare.com/ui';
        state.webUiUrlMasked = 'https://demo-7f9a.trycloudflare.com/ui';
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'stopSession') {
        state.phase = 'idle';
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'updateDesktopSettings') {
        Object.assign(state.settings, payload || {});
        if (Array.isArray(payload?.pinnedSkills)) {
          const pset = new Set(payload.pinnedSkills);
          skillsData.skills = skillsData.skills.map((s) => ({ ...s, pinned: pset.has(s.name) }));
        }
        emit();
        return JSON.parse(JSON.stringify(state));
      }
      if (channel === 'getGuide') return JSON.parse(JSON.stringify(guideData));
      if (channel === 'saveGuide') {
        guideData.content = payload?.content || guideData.content;
        return JSON.parse(JSON.stringify(guideData));
      }
      if (channel === 'discoverLocalTools') return JSON.parse(JSON.stringify(skillsData));
      if (channel === 'toggleSkillPinned') {
        const name = payload?.skillName;
        const pinned = Boolean(payload?.pinned);
        skillsData.skills = skillsData.skills.map((s) => (s.name === name ? { ...s, pinned } : s));
        state.settings.pinnedSkills = skillsData.skills.filter((s) => s.pinned).map((s) => s.name);
        emit();
        return JSON.parse(JSON.stringify(skillsData));
      }
      return { ok: true };
    }
  };
})();
"""

CURSOR_CSS_JS = """
(() => {
  const style = document.createElement('style');
  style.textContent = [
    'canvas { display: none !important; }',
    '* { caret-color: transparent !important; }',
    '#__demo_cursor { position: fixed; left: -40px; top: -40px; width: 22px; height: 22px; z-index: 999999; pointer-events: none; transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1); filter: drop-shadow(0 2px 5px rgba(0,0,0,0.65)); }',
    '#__demo_ring { position: fixed; left: -40px; top: -40px; width: 26px; height: 26px; margin-left: -13px; margin-top: -13px; border-radius: 999px; border: 2px solid #dfb053; z-index: 999998; pointer-events: none; opacity: 0; transform: scale(0.4); }',
    '#__demo_ring.is-click { opacity: 0.95; transform: scale(1.15); transition: transform 0.18s ease-out, opacity 0.18s ease-out; }'
  ].join('\\n');
  document.head.appendChild(style);

  const cur = document.createElement('div');
  cur.id = '__demo_cursor';
  cur.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M4 3l15 7.5-6.8 1.9L9.6 19z" fill="#f8f7f4" stroke="#161513" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(cur);

  const ring = document.createElement('div');
  ring.id = '__demo_ring';
  document.body.appendChild(ring);

  window.__moveCursor = (x, y, click = false) => {
    cur.style.left = '0px';
    cur.style.top = '0px';
    cur.style.transform = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px) scale(' + (click ? 0.9 : 1) + ')';
    ring.style.left = Math.round(x) + 'px';
    ring.style.top = Math.round(y) + 'px';
    ring.classList.remove('is-click');
    if (click) {
      void ring.offsetWidth;
      ring.classList.add('is-click');
    }
  };
})();
"""

def snap_frame(page, frames, durations, ms, crop_box=None):
    raw = page.screenshot(type="png")
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    if crop_box:
        im = im.crop(crop_box)
    im = im.resize((520, 422), Image.Resampling.LANCZOS)
    frames.append(im)
    durations.append(ms)

def glide_and_click(page, locator, frames, durations, crop_box):
    box = locator.bounding_box()
    if not box:
        return
    cx = box["x"] + box["width"] * 0.5
    cy = box["y"] + box["height"] * 0.5
    page.evaluate(f"window.__moveCursor({cx}, {cy}, false)")
    time.sleep(0.24)
    snap_frame(page, frames, durations, 380, crop_box)
    page.evaluate(f"window.__moveCursor({cx}, {cy}, true)")
    locator.click()
    time.sleep(0.20)
    snap_frame(page, frames, durations, 520, crop_box)
    page.evaluate(f"window.__moveCursor({cx}, {cy}, false)")

def save_webp(path_out, frames, durations):
    frames[0].save(
        path_out,
        "WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=durations,
        loop=0,
        quality=82,
        method=6,
    )
    kb = os.path.getsize(path_out) / 1024.0
    print(f"Saved {os.path.basename(path_out)}: {len(frames)} frames, {kb:.1f} KB")

with sync_playwright() as p:
    browser = None
    for ch in ["msedge", "chrome"]:
        try:
            browser = p.chromium.launch(channel=ch, headless=True)
            break
        except Exception:
            pass
    if browser is None:
        browser = p.chromium.launch(headless=True)

    for lang in ["zh", "en", "ja"]:
        ctx = browser.new_context(viewport={"width": 880, "height": 560}, device_scale_factor=1.5)
        page = ctx.new_page()
        page.add_init_script(f"window.__DEMO_LANG = '{lang}';\n" + MOCK_INIT)
        page.goto(base_url, wait_until="domcontentloaded")
        page.wait_for_selector(".hg-core-disc", timeout=10000)
        page.evaluate(CURSOR_CSS_JS)
        time.sleep(0.25)

        # Crop right+center main stage (excluding window edge, 16:13 proportion -> 688x559 at 1.5x = 1032x838)
        stage_crop = (252, 54, 1320, 840)  # 1068 x 786 (~16:12.8)
        full_crop = (0, 54, 1320, 840)

        # 1) connect-{lang}.webp
        f1, d1 = [], []
        page.evaluate("window.__moveCursor(480, 360, false)")
        time.sleep(0.15)
        snap_frame(page, f1, d1, 650, stage_crop)
        disc = page.locator(".hg-core-disc").first
        glide_and_click(page, disc, f1, d1, stage_crop)
        time.sleep(0.22)
        snap_frame(page, f1, d1, 650, stage_crop)
        copy_btn = page.locator("main button.hg-accent-chip").first
        glide_and_click(page, copy_btn, f1, d1, stage_crop)
        time.sleep(0.25)
        snap_frame(page, f1, d1, 1200, stage_crop)
        save_webp(os.path.join(out_dir, f"connect-{lang}.webp"), f1, d1)

        # 2) domain-{lang}.webp
        f2, d2 = [], []
        settings_nav = page.locator("aside div.mt-auto button").nth(1)
        settings_nav.click()
        time.sleep(0.2)
        page.evaluate("""
          document.querySelector('[data-settings-sec="cloudflare"]')?.scrollIntoView({ behavior: 'instant', block: 'start' });
          window.__moveCursor(520, 150, false);
        """)
        time.sleep(0.2)
        snap_frame(page, f2, d2, 750, stage_crop)
        cf_input = page.locator('[data-settings-sec="cloudflare"] input').first
        glide_and_click(page, cf_input, f2, d2, stage_crop)
        cf_input.fill("mcp-studio")
        page.evaluate("document.activeElement?.blur()")
        time.sleep(0.2)
        snap_frame(page, f2, d2, 750, stage_crop)
        frp_agent_btn = page.locator('[data-settings-sec="cloudflare"] ~ div button').nth(2)
        glide_and_click(page, frp_agent_btn, f2, d2, stage_crop)
        time.sleep(0.22)
        snap_frame(page, f2, d2, 1200, stage_crop)
        save_webp(os.path.join(out_dir, f"domain-{lang}.webp"), f2, d2)

        # 3) context-{lang}.webp
        f3, d3 = [], []
        guide_nav = page.locator("aside button").nth(4)
        guide_nav.click()
        time.sleep(0.22)
        page.evaluate("window.__moveCursor(420, 220, false)")
        snap_frame(page, f3, d3, 750, full_crop)
        skills_nav = page.locator("aside button").nth(5)
        glide_and_click(page, skills_nav, f3, d3, full_crop)
        time.sleep(0.22)
        snap_frame(page, f3, d3, 550, full_crop)
        pin_btns = page.locator("main button[aria-label]")
        if pin_btns.count() >= 3:
            glide_and_click(page, pin_btns.nth(2), f3, d3, full_crop)
        time.sleep(0.22)
        snap_frame(page, f3, d3, 1200, full_crop)
        save_webp(os.path.join(out_dir, f"context-{lang}.webp"), f3, d3)

        ctx.close()
    browser.close()
`;

  const bin = process.platform === "win32" ? "python" : "python3";
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["-c", pyScript, baseUrl, outDir], {
      stdio: "inherit",
      windowsHide: true,
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Python Playwright demo capture exited with code ${code}`));
    });
  });
}

async function purgeTutorialsCdn(files) {
  for (const file of files) {
    const url = `https://purge.jsdelivr.net/gh/ssesweb/local-mcp@assets/tutorials/${file}`;
    try {
      const res = await fetch(url);
      console.log(`[purge] ${res.status} ${url}`);
    } catch {}
  }
}

async function main() {
  const push = process.argv.includes("--push");
  if (!existsSync(path.join(DIST_DIR, "index.html"))) {
    execFileSync("npm", ["run", "desktop:ui"], { cwd: REPO_ROOT, stdio: "inherit", shell: true });
  }

  execFileSync("git", ["-C", REPO_ROOT, "fetch", "origin", "assets"], { stdio: "inherit" });
  const wtDir = path.join(os.tmpdir(), `local-mcp-wt-tutorials-${process.pid}`);
  execFileSync("git", ["-C", REPO_ROOT, "worktree", "add", "-B", "assets", wtDir, "origin/assets"], {
    stdio: "inherit",
  });

  const { server, port } = await startStaticServer(DIST_DIR);
  try {
    const tutDir = path.join(wtDir, "tutorials");
    mkdirSync(tutDir, { recursive: true });
    await recordAllViaPythonPlaywright(`http://127.0.0.1:${port}/`, tutDir);

    const expectedFiles = [];
    const hashes = {};
    let totalBytes = 0;
    for (const step of ["connect", "domain", "context"]) {
      for (const lang of ["zh", "en", "ja"]) {
        const fname = `${step}-${lang}.webp`;
        const fp = path.join(tutDir, fname);
        if (!existsSync(fp)) throw new Error(`Missing generated demo: ${fname}`);
        const buf = readFileSync(fp);
        totalBytes += buf.length;
        hashes[fname] = {
          bytes: buf.length,
          sha256: createHash("sha256").update(buf).digest("hex").slice(0, 16),
        };
        expectedFiles.push(fname);
      }
    }

    const manifest = {
      rev: "20261209v1",
      updatedAt: new Date().toISOString(),
      totalBytes,
      files: hashes,
    };
    writeFileSync(path.join(tutDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(`[tutorials] Generated 9 WebP demos (${(totalBytes / 1024).toFixed(1)} KB total)`);

    const msg = [
      "chore(assets): 更新三语快速上手交互动图与外部媒体单提交快照",
      "",
      `在 tutorials/ 目录下托管 9 支中/英/日真实界面录制动图（共 ${(totalBytes / 1024).toFixed(1)} KB），并以无历史孤儿单提交保持 assets 分支精简。`,
    ].join("\n");
    commitSingleSnapshotOnAssets(wtDir, msg, push);

    if (push) {
      await purgeTutorialsCdn([...expectedFiles, "manifest.json"]);
    }
  } finally {
    server.close();
    try {
      execFileSync("git", ["-C", REPO_ROOT, "worktree", "remove", "--force", wtDir], { stdio: "ignore" });
    } catch {
      rmSync(wtDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
