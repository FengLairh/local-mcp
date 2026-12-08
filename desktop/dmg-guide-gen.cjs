"use strict";

const zlib = require("node:zlib");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function blendPixel(buf, idx, r, g, b, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const dstA = buf[idx + 3] / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * a + buf[idx] * dstA * (1 - a)) / outA);
  buf[idx + 1] = Math.round((g * a + buf[idx + 1] * dstA * (1 - a)) / outA);
  buf[idx + 2] = Math.round((b * a + buf[idx + 2] * dstA * (1 - a)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - (halfW - radius);
  const dy = Math.abs(py - cy) - (halfH - radius);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - radius;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? clamp01((wx * vx + wy * vy) / lenSq) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function sdTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = sdSegment(px, py, ax, ay, bx, by);
  const d2 = sdSegment(px, py, bx, by, cx, cy);
  const d3 = sdSegment(px, py, cx, cy, ax, ay);
  const minD = Math.min(d1, d2, d3);
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  const inside = (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  return inside ? -minD : minD;
}

function createMacDmgBackgroundPng({ width = 540, height = 380 } = {}) {
  const w = Math.max(64, Math.round(width));
  const h = Math.max(64, Math.round(height));
  const sx = w / 540;
  const sy = h / 380;
  const sMin = Math.min(sx, sy);
  const rgba = Buffer.alloc(w * h * 4, 255);

  const gridStep = Math.max(8, Math.round(24 * sMin));
  const topAccentH = Math.max(2, Math.round(3 * sy));
  const borderW = Math.max(1, Math.round(1 * sMin));

  const arrowY = 130 * sy;
  const shaftX1 = 212 * sx;
  const shaftX2 = 304 * sx;
  const shaftHalfThick = 2.4 * sMin;
  const headTipX = 328 * sx;
  const headBackX = 300 * sx;
  const headHalfH = 14 * sy;

  const boxLeft = 40 * sx;
  const boxRight = 500 * sx;
  const boxTop = 235 * sy;
  const boxBottom = 355 * sy;
  const boxCx = (boxLeft + boxRight) * 0.5;
  const boxCy = (boxTop + boxBottom) * 0.5;
  const boxHalfW = (boxRight - boxLeft) * 0.5;
  const boxHalfH = (boxBottom - boxTop) * 0.5;
  const boxRadius = 8 * sMin;
  const boxAccentRight = boxLeft + 56 * sx;
  const boxAccentBottom = boxTop + Math.max(2, 3 * sy);

  const dividerY = 210 * sy;
  const dividerX1 = 40 * sx;
  const dividerX2 = 500 * sx;

  for (let y = 0; y < h; y += 1) {
    const isGridY = y % gridStep === 0;
    const isOuterY = y < borderW || y >= h - borderW;
    const isTopAccent = y < topAccentH;
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 246;
      rgba[idx + 1] = 245;
      rgba[idx + 2] = 241;
      rgba[idx + 3] = 255;

      if (isGridY || x % gridStep === 0) {
        blendPixel(rgba, idx, 22, 21, 19, 0.035);
      }

      if (Math.abs(y - dividerY) <= 0.6 && x >= dividerX1 && x <= dividerX2) {
        const dashPhase = Math.floor((x - dividerX1) / Math.max(3, 6 * sx)) % 2;
        if (dashPhase === 0) {
          blendPixel(rgba, idx, 22, 21, 19, 0.11);
        }
      }

      const dBox = sdRoundedBox(x, y, boxCx, boxCy, boxHalfW, boxHalfH, boxRadius);
      if (dBox < 1.5) {
        const fillAlpha = clamp01(0.5 - dBox);
        if (fillAlpha > 0) {
          blendPixel(rgba, idx, 255, 255, 255, fillAlpha * 0.9);
          if (y >= boxTop && y < boxAccentBottom && x >= boxLeft + 10 * sx && x <= boxAccentRight) {
            blendPixel(rgba, idx, 223, 176, 83, fillAlpha * 0.95);
          }
        }
        const borderAlpha = clamp01(0.8 - Math.abs(dBox));
        if (borderAlpha > 0) {
          blendPixel(rgba, idx, 22, 21, 19, borderAlpha * 0.14);
        }
      }

      if (x >= shaftX1 - 20 * sx && x <= headTipX + 8 * sx && Math.abs(y - arrowY) <= headHalfH + 6 * sy) {
        const dTick1 = sdSegment(x, y, shaftX1 - 12 * sx, arrowY, shaftX1 - 6 * sx, arrowY) - shaftHalfThick;
        const tickAlpha = clamp01(0.7 - dTick1);
        if (tickAlpha > 0) {
          blendPixel(rgba, idx, 223, 176, 83, tickAlpha * 0.9);
        }

        const dShaft = sdSegment(x, y, shaftX1, arrowY, shaftX2, arrowY) - shaftHalfThick;
        const shaftAlpha = clamp01(0.7 - dShaft);
        if (shaftAlpha > 0) {
          blendPixel(rgba, idx, 42, 40, 36, shaftAlpha);
        }

        const dTri = sdTriangle(
          x,
          y,
          headBackX,
          arrowY - headHalfH,
          headTipX,
          arrowY,
          headBackX,
          arrowY + headHalfH
        );
        const triAlpha = clamp01(0.65 - dTri);
        if (triAlpha > 0) {
          blendPixel(rgba, idx, 212, 155, 53, triAlpha);
        }
        const triEdgeAlpha = clamp01(0.7 - Math.abs(dTri));
        if (triEdgeAlpha > 0) {
          blendPixel(rgba, idx, 42, 40, 36, triEdgeAlpha * 0.35);
        }
      }

      if (isTopAccent) {
        blendPixel(rgba, idx, 223, 176, 83, 1);
      } else if (isOuterY || x < borderW || x >= w - borderW) {
        blendPixel(rgba, idx, 22, 21, 19, 0.12);
      }
    }
  }

  return encodePngRgba(w, h, rgba);
}

const INSTALL_CMD =
  'APP=$(ls -td /Volumes/*/LocalMCP.app /Volumes/*/本地智控.app 2>/dev/null | head -n 1); if [ -n "$APP" ]; then VOL="$(dirname "$APP")"; rm -rf "/Applications/LocalMCP.app" "/Applications/本地智控.app" && ditto "$APP" "/Applications/LocalMCP.app" && xattr -cr "/Applications/LocalMCP.app" && hdiutil detach "$VOL" -quiet; else curl -fsSL https://raw.githubusercontent.com/ssesweb/local-mcp/main/scripts/install.sh | bash; fi; open "/Applications/LocalMCP.app"';

const REPAIR_CMD =
  'if [ -d "/Applications/本地智控.app" ] && [ ! -d "/Applications/LocalMCP.app" ]; then mv "/Applications/本地智控.app" "/Applications/LocalMCP.app"; fi; xattr -cr "/Applications/LocalMCP.app" && open "/Applications/LocalMCP.app"';

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function createMacDmgInstallHelperHtml({ version = "" } = {}) {
  const cleanVer = String(version || "").trim().replace(/^v/i, "");
  const verBadge = cleanVer ? `v${escapeHtml(cleanVer)}` : "macOS";

  const i18n = {
    zh: {
      docTitle: "本地智控 · macOS 安装助手",
      brandSub: "macOS 离线安装助手",
      subtitle: "免重下 1 秒安装、自动解除 macOS“已损坏”拦截并自动推出 DMG 磁盘。",
      card1Tag: "推荐 · 交给 AI 助手或终端",
      card1Title: "一键安装到应用程序 + 解锁“已损坏” + 自动推出磁盘",
      card1Desc: "不会敲命令也没关系：点击下方按钮复制指令，直接发给 Codex / Claude / Antigravity 助手即可自动完成安装与解锁。",
      card2Tag: "已有应用解锁",
      card2Title: "已拖入 Applications 提示“已损坏，无法打开”？一键解锁",
      card2Desc: "未公证开源应用在 macOS 首次打开可能触发 Gatekeeper 拦截，复制给 AI 助手或终端执行即可解除隔离并启动。",
      aiInstallBtn: "复制给 AI 助手（解锁并安装）",
      aiRepairBtn: "复制给 AI 助手（解锁应用）",
      aiCopiedBtn: "已复制！直接发给 Codex / Claude 助手即可",
      copyBtn: "复制终端命令",
      copiedBtn: "已复制！请打开终端 Command+V 回车",
      showCmdLabel: "查看终端命令（极客可手动粘贴）",
      stepsTitle: "2 步完成",
      step1: "方式 A（最省事）：点击金色按钮，直接发给你的 AI 助手（Codex / Claude / Antigravity）让它自动执行",
      step2: "方式 B（手动终端）：按 ⌘ + 空格 搜索「终端」，粘贴命令回车即可自动启动",
      releasesLabel: "GitHub Releases 发布页",
      aiInstallPrompt: `请帮我在 macOS 上安装并解锁 LocalMCP（本地智控 ${verBadge}）：执行以下命令将已挂载 DMG 里的应用安装到 /Applications/LocalMCP.app、清除 Gatekeeper 隔离属性、推出 DMG 并启动应用（保留原有配置）：\n\n${INSTALL_CMD}`,
      aiRepairPrompt: `请帮我解锁 macOS 上的 LocalMCP（本地智控 ${verBadge}，解决“已损坏无法打开”提示）：执行以下命令清除 Gatekeeper 隔离属性并启动应用：\n\n${REPAIR_CMD}`,
    },
    en: {
      docTitle: "LocalMCP · macOS Install Helper",
      brandSub: "macOS Offline Install Helper",
      subtitle: "1-second offline install, auto-clear macOS \"damaged\" warning, and auto-eject DMG volume.",
      card1Tag: "RECOMMENDED · AI OR TERMINAL",
      card1Title: "Install to Applications + Unlock \"Damaged\" Warning + Eject DMG",
      card1Desc: "Skip manual shell commands: click below and paste into Codex / Claude / Antigravity to install and unlock automatically.",
      card2Tag: "QUICK UNLOCK",
      card2Title: "Already dragged to Applications and seeing \"is damaged\"? Unlock in 1 click",
      card2Desc: "Unsigned open-source apps may trigger macOS Gatekeeper quarantine. Send to your AI assistant or run in Terminal to unlock and launch.",
      aiInstallBtn: "Copy for AI Assistant (Install & Unlock)",
      aiRepairBtn: "Copy for AI Assistant (Unlock App)",
      aiCopiedBtn: "Copied! Send directly to Codex / Claude",
      copyBtn: "Copy Terminal Command",
      copiedBtn: "Copied! Open Terminal, press Command+V & Enter",
      showCmdLabel: "Show raw terminal command",
      stepsTitle: "2 Quick Ways",
      step1: "Option A (Easiest): Click the gold button and paste directly into Codex / Claude / Antigravity",
      step2: "Option B (Terminal): Press ⌘ + Space, open \"Terminal\", paste the command and press Enter",
      releasesLabel: "GitHub Releases",
      aiInstallPrompt: `Please install and unlock LocalMCP (${verBadge}) on my Mac by running the command below (installs to /Applications/LocalMCP.app, clears Gatekeeper quarantine, ejects the DMG, and launches the app):\n\n${INSTALL_CMD}`,
      aiRepairPrompt: `Please unlock LocalMCP (${verBadge}) on my Mac to fix the macOS Gatekeeper "is damaged" prompt by running:\n\n${REPAIR_CMD}`,
    },
    ja: {
      docTitle: "LocalMCP · macOS インストール支援",
      brandSub: "macOS オフライン導入ガイド",
      subtitle: "再ダウンロード不要で 1 秒導入、「壊れているため開けません」を自動解除し DMG を取り出します。",
      card1Tag: "推奨 · AI 助手または端末",
      card1Title: "Applications へ導入 + 「壊れている」解除 + DMG 自動取り出し",
      card1Desc: "コマンド操作不要：下のボタンを押して Codex / Claude / Antigravity に送るだけで自動導入・解除できます。",
      card2Tag: "導入済みアプリの解除",
      card2Title: "Applications に移動後「壊れているため開けません」と出る場合",
      card2Desc: "未公証のオープンソースアプリで Gatekeeper が反応した場合、AI 助手へ送るか端末で実行して即座に起動できます。",
      aiInstallBtn: "AI 助手へコピー（自動導入・解除）",
      aiRepairBtn: "AI 助手へコピー（隔離解除）",
      aiCopiedBtn: "コピー完了！Codex / Claude にそのまま送信",
      copyBtn: "端末コマンドをコピー",
      copiedBtn: "コピー完了！ターミナルで Command+V → Enter",
      showCmdLabel: "端末コマンドを表示",
      stepsTitle: "2 つの実行方法",
      step1: "方法 A（おすすめ）：金色ボタンでコピーして Codex / Claude / Antigravity にそのまま送信",
      step2: "方法 B（手動）：⌘ + Space で「ターミナル」を開き、コマンドを貼り付けて Enter",
      releasesLabel: "GitHub Releases ページ",
      aiInstallPrompt: `macOS で LocalMCP（${verBadge}）を導入して Gatekeeper の警告を解除してください（/Applications/LocalMCP.app へ配置し、DMG を取り出して起動）：\n\n${INSTALL_CMD}`,
      aiRepairPrompt: `macOS で LocalMCP（${verBadge}）の Gatekeeper 隔離を解除して起動してください：\n\n${REPAIR_CMD}`,
    },
  };

  const i18nJson = JSON.stringify(i18n).replace(/</g, "\\u003c");
  const cmdsJson = JSON.stringify({ install: INSTALL_CMD, repair: REPAIR_CMD }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(i18n.zh.docTitle)}</title>
  <style>
    :root {
      --bg: #f5f4f1;
      --card: #ffffff;
      --fg: #161513;
      --muted: #666159;
      --border: rgba(22, 21, 19, 0.14);
      --gold: #dfb053;
      --gold-ink: #16130d;
      --ok: #1b8a5a;
      --code-bg: #171614;
      --code-fg: #f3efe7;
      --mono: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans", "Segoe UI", sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 18px 40px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--sans);
      font-size: 14px;
      line-height: 1.55;
      background-image:
        linear-gradient(to right, rgba(22, 21, 19, 0.03) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(22, 21, 19, 0.03) 1px, transparent 1px);
      background-size: 24px 24px;
    }
    .wrap {
      max-width: 780px;
      margin: 0 auto;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 2px solid var(--fg);
      margin-bottom: 20px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .badge {
      background: var(--gold);
      color: var(--gold-ink);
      font-family: var(--mono);
      font-size: 13px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 2px;
    }
    .brand-title {
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .brand-sub {
      color: var(--muted);
      font-size: 13px;
    }
    .lang-bar {
      display: inline-flex;
      gap: 6px;
      background: var(--card);
      border: 1px solid var(--border);
      padding: 3px;
      border-radius: 3px;
    }
    .lang-btn {
      border: 0;
      background: transparent;
      color: var(--muted);
      font-size: 13px;
      font-weight: 600;
      padding: 5px 10px;
      border-radius: 2px;
      cursor: pointer;
    }
    .lang-btn.active {
      background: var(--fg);
      color: #f8f7f4;
    }
    .subtitle {
      margin: 0 0 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-top: 3px solid var(--gold);
      border-radius: 3px;
      padding: 18px 20px;
      margin-bottom: 16px;
      box-shadow: 0 6px 20px -12px rgba(22, 21, 19, 0.14);
    }
    .card.secondary {
      border-top-color: rgba(22, 21, 19, 0.35);
    }
    .card-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
    }
    .tag {
      display: inline-block;
      font-family: var(--mono);
      font-size: 13px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 2px;
      background: rgba(223, 176, 83, 0.24);
      color: var(--gold-ink);
    }
    .card.secondary .tag {
      background: #eeece6;
      color: var(--fg);
    }
    .card h2 {
      margin: 6px 0;
      font-size: 16px;
      line-height: 1.4;
    }
    .card p {
      margin: 0 0 12px;
      color: var(--muted);
      font-size: 13.5px;
    }
    .cmd-box {
      background: var(--code-bg);
      color: var(--code-fg);
      font-family: var(--mono);
      font-size: 13px;
      line-height: 1.5;
      padding: 12px 14px;
      border-radius: 3px;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-all;
      margin: 0 0 12px;
      user-select: all;
    }
    .copy-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 0;
      border-radius: 2px;
      padding: 9px 16px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      background: var(--gold);
      color: var(--gold-ink);
      transition: opacity 0.15s ease, background 0.15s ease;
    }
    .card.secondary .copy-btn {
      background: var(--fg);
      color: #f8f7f4;
    }
    .copy-btn:hover { opacity: 0.92; }
    .copy-btn.copied {
      background: var(--ok) !important;
      color: #ffffff !important;
    }
    .steps {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 14px 18px;
      margin-top: 18px;
    }
    .steps h3 {
      margin: 0 0 8px;
      font-size: 14px;
    }
    .steps ol {
      margin: 0;
      padding-left: 20px;
      color: var(--fg);
      font-size: 13.5px;
    }
    .steps li {
      margin: 4px 0;
    }
    .footer {
      margin-top: 18px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 13px;
      color: var(--muted);
    }
    .footer a {
      color: var(--fg);
      font-weight: 600;
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="brand">
        <span class="badge">LOCALMCP ${verBadge}</span>
        <div>
          <div class="brand-title">本地智控 · LocalMCP</div>
          <div class="brand-sub" data-i18n="brandSub">${escapeHtml(i18n.zh.brandSub)}</div>
        </div>
      </div>
      <div class="lang-bar" role="group" aria-label="Language">
        <button type="button" class="lang-btn" data-lang="zh">简体中文</button>
        <button type="button" class="lang-btn" data-lang="en">English</button>
        <button type="button" class="lang-btn" data-lang="ja">日本語</button>
      </div>
    </div>

    <p class="subtitle" data-i18n="subtitle">${escapeHtml(i18n.zh.subtitle)}</p>

    <section class="card">
      <div class="card-head">
        <span class="tag" data-i18n="card1Tag">${escapeHtml(i18n.zh.card1Tag)}</span>
      </div>
      <h2 data-i18n="card1Title">${escapeHtml(i18n.zh.card1Title)}</h2>
      <p data-i18n="card1Desc">${escapeHtml(i18n.zh.card1Desc)}</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <button type="button" class="copy-btn" data-ai="install" data-i18n="aiInstallBtn">${escapeHtml(i18n.zh.aiInstallBtn)}</button>
        <button type="button" class="copy-btn" style="background:transparent;color:var(--fg);border:1px solid var(--border);" data-copy="install" data-i18n="copyBtn">${escapeHtml(i18n.zh.copyBtn)}</button>
      </div>
      <details style="margin-top:10px;">
        <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);" data-i18n="showCmdLabel">${escapeHtml(i18n.zh.showCmdLabel)}</summary>
        <pre class="cmd-box" id="cmd-install" style="margin-top:8px;">${escapeHtml(INSTALL_CMD)}</pre>
      </details>
    </section>

    <section class="card secondary">
      <div class="card-head">
        <span class="tag" data-i18n="card2Tag">${escapeHtml(i18n.zh.card2Tag)}</span>
      </div>
      <h2 data-i18n="card2Title">${escapeHtml(i18n.zh.card2Title)}</h2>
      <p data-i18n="card2Desc">${escapeHtml(i18n.zh.card2Desc)}</p>
      <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
        <button type="button" class="copy-btn" data-ai="repair" data-i18n="aiRepairBtn">${escapeHtml(i18n.zh.aiRepairBtn)}</button>
        <button type="button" class="copy-btn" style="background:transparent;color:var(--fg);border:1px solid var(--border);" data-copy="repair" data-i18n="copyBtn">${escapeHtml(i18n.zh.copyBtn)}</button>
      </div>
      <details style="margin-top:10px;">
        <summary style="cursor:pointer;font-size:12.5px;color:var(--muted);" data-i18n="showCmdLabel">${escapeHtml(i18n.zh.showCmdLabel)}</summary>
        <pre class="cmd-box" id="cmd-repair" style="margin-top:8px;">${escapeHtml(REPAIR_CMD)}</pre>
      </details>
    </section>

    <section class="steps">
      <h3 data-i18n="stepsTitle">${escapeHtml(i18n.zh.stepsTitle)}</h3>
      <ol>
        <li data-i18n="step1">${escapeHtml(i18n.zh.step1)}</li>
        <li data-i18n="step2">${escapeHtml(i18n.zh.step2)}</li>
      </ol>
    </section>

    <div class="footer">
      <span>LocalMCP ${verBadge}</span>
      <a href="https://github.com/ssesweb/local-mcp/releases" target="_blank" rel="noopener noreferrer" data-i18n="releasesLabel">${escapeHtml(i18n.zh.releasesLabel)}</a>
    </div>
  </div>

  <script>
    (function () {
      var I18N = ${i18nJson};
      var CMDS = ${cmdsJson};
      var currentLang = "zh";

      function detectLang() {
        var raw = (navigator.language || navigator.userLanguage || "zh").toLowerCase();
        if (raw.indexOf("zh") === 0) return "zh";
        if (raw.indexOf("ja") === 0) return "ja";
        return "en";
      }

      function applyLang(lang) {
        currentLang = I18N[lang] ? lang : "en";
        var dict = I18N[currentLang];
        document.title = dict.docTitle;
        document.documentElement.lang = currentLang === "zh" ? "zh-CN" : currentLang;
        var nodes = document.querySelectorAll("[data-i18n]");
        for (var i = 0; i < nodes.length; i += 1) {
          var key = nodes[i].getAttribute("data-i18n");
          if (dict[key] && !nodes[i].classList.contains("copied")) {
            nodes[i].textContent = dict[key];
          }
        }
        var btns = document.querySelectorAll(".lang-btn");
        for (var j = 0; j < btns.length; j += 1) {
          btns[j].classList.toggle("active", btns[j].getAttribute("data-lang") === currentLang);
        }
      }

      function fallbackCopy(text) {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        var ok = false;
        try {
          ok = document.execCommand("copy");
        } catch (e) {
          ok = false;
        }
        document.body.removeChild(ta);
        return ok;
      }

      function copyText(text, btn, isAi) {
        var origKey = btn.getAttribute("data-i18n") || "copyBtn";
        var finish = function () {
          var dict = I18N[currentLang] || I18N.zh;
          btn.classList.add("copied");
          btn.textContent = isAi ? dict.aiCopiedBtn : dict.copiedBtn;
          clearTimeout(btn._resetTimer);
          btn._resetTimer = setTimeout(function () {
            btn.classList.remove("copied");
            var latest = I18N[currentLang] || I18N.zh;
            btn.textContent = latest[origKey] || latest.copyBtn;
          }, 3200);
        };
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(text).then(finish, function () {
            if (fallbackCopy(text)) finish();
          });
        } else if (fallbackCopy(text)) {
          finish();
        }
      }

      var langButtons = document.querySelectorAll(".lang-btn");
      for (var i = 0; i < langButtons.length; i += 1) {
        langButtons[i].addEventListener("click", function () {
          applyLang(this.getAttribute("data-lang"));
        });
      }

      var copyButtons = document.querySelectorAll(".copy-btn");
      for (var k = 0; k < copyButtons.length; k += 1) {
        copyButtons[k].addEventListener("click", function () {
          var aiKey = this.getAttribute("data-ai");
          if (aiKey) {
            var dict = I18N[currentLang] || I18N.zh;
            var prompt = aiKey === "repair" ? dict.aiRepairPrompt : dict.aiInstallPrompt;
            if (prompt) copyText(prompt, this, true);
            return;
          }
          var key = this.getAttribute("data-copy");
          if (CMDS[key]) copyText(CMDS[key], this, false);
        });
      }

      applyLang(detectLang());
    })();
  </script>
</body>
</html>
`;
}

module.exports = {
  INSTALL_CMD,
  REPAIR_CMD,
  createMacDmgBackgroundPng,
  createMacDmgInstallHelperHtml,
};
