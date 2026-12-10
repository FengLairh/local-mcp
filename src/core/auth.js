import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sendJson } from "./protocol.js";

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""), "utf8");
  const right = Buffer.from(String(b ?? ""), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

function pkceChallenge(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

async function readRequestBody(req, maxBytes = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error("Request body too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function extractCredentialFromInput(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed) || trimmed.includes("secret-key=")) {
    try {
      const parsed = new URL(trimmed.startsWith("http") ? trimmed : `https://local.invalid/${trimmed.replace(/^\/+/, "")}`);
      const key = parsed.searchParams.get("secret-key");
      if (key && key.trim()) return key.trim();
    } catch {
      const m = trimmed.match(/[?&]secret-key=([^&#\s]+)/i);
      if (m && m[1]) {
        try {
          return decodeURIComponent(m[1]).trim();
        } catch {
          return m[1].trim();
        }
      }
    }
  }
  return trimmed;
}

const OAUTH_I18N = {
  zh: {
    pageTitle: "连接授权 · 本地智控 LocalMCP",
    brand: "本地智控 · LocalMCP",
    headingTpl: "授权 {client} 连接本机",
    descKeyTpl: "即将接入「{server}」，两步完成本机授权：",
    descPinTpl: "即将接入「{server}」。请输入本机「本地智控」客户端中配置的独立控制授权码。",
    fieldKeyLabel: "连接密钥",
    fieldPinLabel: "控制授权码",
    placeholderKey: "粘贴连接密钥或带 secret-key 的完整链接",
    placeholderPin: "输入独立控制授权码",
    showBtn: "显示",
    hideBtn: "隐藏",
    pasteBtn: "粘贴",
    submitBtn: "确认授权",
    errorKey: "连接密钥不匹配，请打开本机「本地智控」客户端核对当前密钥后重试。",
    errorPin: "控制授权码不匹配，请核对本机设置后重试。",
    targetLabel: "目标设备",
    step1Pre: "打开本地智控「01 接入」，点击",
    step1Chip: "复制连接地址",
    step2Text: "回到此页点击下方「粘贴」并确认授权",
  },
  en: {
    pageTitle: "Authorize Connection · LocalMCP",
    brand: "LocalMCP",
    headingTpl: "Authorize {client}",
    descKeyTpl: "Connecting to \"{server}\" — complete in two quick steps:",
    descPinTpl: "Connecting to \"{server}\". Enter the Control PIN configured in your LocalMCP desktop app.",
    fieldKeyLabel: "Connection key",
    fieldPinLabel: "Control PIN",
    placeholderKey: "Paste connection key or full MCP URL",
    placeholderPin: "Enter Control PIN",
    showBtn: "Show",
    hideBtn: "Hide",
    pasteBtn: "Paste",
    submitBtn: "Authorize connection",
    errorKey: "Incorrect connection key. Check the active key in your LocalMCP desktop app and try again.",
    errorPin: "Incorrect Control PIN. Verify your LocalMCP settings and try again.",
    targetLabel: "Target host",
    step1Pre: "Open LocalMCP \"01 Connect\" and click",
    step1Chip: "Copy Connector URL",
    step2Text: "Return here, click Paste below, and authorize",
  },
  ja: {
    pageTitle: "接続の許可 · LocalMCP",
    brand: "LocalMCP · 本地智控",
    headingTpl: "{client} の接続を許可",
    descKeyTpl: "「{server}」へ接続します（2 ステップで完了）：",
    descPinTpl: "「{server}」へ接続します。LocalMCP に設定された制御 PIN を入力してください。",
    fieldKeyLabel: "接続キー",
    fieldPinLabel: "制御 PIN",
    placeholderKey: "接続キーまたは MCP URL を貼り付け",
    placeholderPin: "制御 PIN を入力",
    showBtn: "表示",
    hideBtn: "隠す",
    pasteBtn: "貼付",
    submitBtn: "認証して接続",
    errorKey: "接続キーが一致しません。LocalMCP アプリで現在のキーを確認して再試行してください。",
    errorPin: "制御 PIN が一致しません。設定を確認して再試行してください。",
    targetLabel: "接続先ホスト",
    step1Pre: "LocalMCP の「01 接続」を開き、クリック：",
    step1Chip: "接続URLをコピー",
    step2Text: "下の「貼付」を押して認証を完了",
  },
};

function detectAuthorizeLanguage(req, explicitLang, uiLanguage) {
  const norm = (v) => {
    const s = String(v || "").trim().toLowerCase();
    if (!s || s === "auto") return "";
    if (s.startsWith("zh")) return "zh";
    if (s.startsWith("ja")) return "ja";
    if (s.startsWith("en")) return "en";
    return "";
  };
  const fromQuery = norm(explicitLang);
  if (fromQuery) return { lang: fromQuery, hasExplicit: true };

  const accept = String(req?.headers?.["accept-language"] || "");
  if (accept) {
    const parts = accept.split(",").map((p) => p.split(";")[0].trim());
    for (const part of parts) {
      const hit = norm(part);
      if (hit) return { lang: hit, hasExplicit: false };
    }
  }
  const fromConfig = norm(uiLanguage);
  if (fromConfig) return { lang: fromConfig, hasExplicit: false };
  return { lang: "zh", hasExplicit: false };
}

function renderAuthorizeHtml({
  lang = "zh",
  hasExplicitLang = false,
  usePin = false,
  hasError = false,
  clientName = "MCP Client",
  serverName = "LocalMCP",
  hostDisplay = "",
  hiddenFields = {},
}) {
  const t = OAUTH_I18N[lang] || OAUTH_I18N.zh;
  const heading = t.headingTpl.replace("{client}", clientName);
  const desc = (usePin ? t.descPinTpl : t.descKeyTpl).replace("{server}", serverName);
  const fieldLabel = usePin ? t.fieldPinLabel : t.fieldKeyLabel;
  const placeholder = usePin ? t.placeholderPin : t.placeholderKey;
  const errText = usePin ? t.errorPin : t.errorKey;

  const hiddenInputs = Object.entries(hiddenFields)
    .map(([k, v]) => `<input type="hidden" name="${htmlEscape(k)}" value="${htmlEscape(v)}" />`)
    .join("\n      ");

  const i18nPayload = JSON.stringify({
    zh: OAUTH_I18N.zh,
    en: OAUTH_I18N.en,
    ja: OAUTH_I18N.ja,
  }).replaceAll("</", "<\\/");

  const metaPayload = JSON.stringify({
    lang,
    hasExplicitLang,
    usePin,
    hasError,
    clientName,
    serverName,
  }).replaceAll("</", "<\\/");

  return `<!doctype html>
<html lang="${htmlEscape(lang)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${htmlEscape(t.pageTitle)}</title>
  <style>
    :root {
      --bg: #f5f4f1;
      --surface: #ffffff;
      --fg: #161513;
      --muted-fg: #666159;
      --muted-bg: #eeece6;
      --border: rgba(22, 21, 19, 0.13);
      --input-border: rgba(22, 21, 19, 0.24);
      --accent: #e0ac42;
      --accent-ink: #16130d;
      --primary-bg: #161513;
      --primary-fg: #f8f7f4;
      --err: #d13838;
      --err-bg: rgba(209, 56, 56, 0.07);
      --grid-line: rgba(22, 21, 19, 0.028);
      --shadow: 0 10px 28px -14px rgba(22, 21, 19, 0.12);
      --font-sans: "Segoe UI Variable", "Segoe UI", "PingFang SC", "Hiragino Sans", "Microsoft YaHei UI", system-ui, sans-serif;
      --font-mono: "Cascadia Mono", "SFMono-Regular", "Consolas", monospace;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #111110;
        --surface: #191815;
        --fg: #f2efe9;
        --muted-fg: #9e988e;
        --muted-bg: #23211d;
        --border: rgba(242, 239, 233, 0.11);
        --input-border: rgba(242, 239, 233, 0.18);
        --accent: #dfb053;
        --accent-ink: #16130d;
        --primary-bg: #dfb053;
        --primary-fg: #16130d;
        --err: #e55353;
        --err-bg: rgba(229, 83, 83, 0.12);
        --grid-line: rgba(242, 239, 233, 0.022);
        --shadow: 0 14px 34px -14px rgba(0, 0, 0, 0.72);
      }
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      min-height: 100%;
      font-family: var(--font-sans);
      background-color: var(--bg);
      background-image:
        linear-gradient(to right, var(--grid-line) 1px, transparent 1px),
        linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px);
      background-size: 24px 24px;
      color: var(--fg);
      -webkit-font-smoothing: antialiased;
    }
    .wrap {
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }
    .sheet {
      width: 100%;
      max-width: 440px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-top: 2px solid var(--accent);
      border-radius: 3px;
      box-shadow: var(--shadow);
      overflow: hidden;
    }
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 20px;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--fg);
    }
    .brand-mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      border-radius: 2px;
      background: var(--accent);
      color: var(--accent-ink);
      font-family: var(--font-mono);
      font-size: 13px;
      font-weight: 700;
      line-height: 1;
    }
    .lang-seg {
      display: inline-flex;
      border: 1px solid var(--border);
      border-radius: 2px;
      overflow: hidden;
      background: var(--muted-bg);
    }
    .lang-opt {
      appearance: none;
      border: 0;
      background: transparent;
      color: var(--muted-fg);
      font-family: var(--font-sans);
      font-size: 13px;
      line-height: 1;
      padding: 5px 9px;
      cursor: pointer;
      transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .lang-opt + .lang-opt {
      border-left: 1px solid var(--border);
    }
    .lang-opt[aria-checked="true"] {
      background: var(--surface);
      color: var(--fg);
      font-weight: 600;
    }
    .body {
      padding: 22px 20px 20px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 20px;
      font-weight: 600;
      letter-spacing: -0.02em;
      line-height: 1.3;
      color: var(--fg);
    }
    .desc {
      margin: 0 0 16px;
      font-size: 14px;
      line-height: 1.55;
      color: var(--muted-fg);
    }
    .host-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 0 16px;
      margin-bottom: 16px;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
    }
    .host-label {
      color: var(--muted-fg);
      flex-shrink: 0;
    }
    .host-val {
      font-family: var(--font-mono);
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    label.field-label {
      display: block;
      margin-bottom: 7px;
      font-size: 14px;
      font-weight: 600;
      color: var(--fg);
    }
    .input-row {
      display: flex;
      align-items: stretch;
      gap: 8px;
    }
    .input-group {
      position: relative;
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
    }
    input.key-input {
      width: 100%;
      height: 38px;
      padding: 0 38px 0 11px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-mono);
      font-size: 14px;
      outline: none;
      transition: border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    input.key-input::placeholder {
      font-family: var(--font-sans);
      color: var(--muted-fg);
      opacity: 0.78;
    }
    input.key-input:focus {
      border-color: var(--accent);
    }
    input.key-input[aria-invalid="true"] {
      border-color: var(--err);
    }
    .eye-btn {
      position: absolute;
      right: 4px;
      width: 30px;
      height: 30px;
      padding: 0;
      border: 0;
      border-radius: 2px;
      background: transparent;
      color: var(--muted-fg);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: color 120ms ease, background-color 120ms ease;
    }
    .eye-btn:hover {
      color: var(--fg);
      background: var(--muted-bg);
    }
    .paste-btn {
      height: 38px;
      padding: 0 12px;
      border: 1px solid var(--input-border);
      border-radius: 2px;
      background: var(--surface);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 13.5px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease, transform 80ms ease;
    }
    .paste-btn:hover {
      border-color: var(--accent);
      background: var(--muted-bg);
    }
    .paste-btn:active {
      transform: translateY(1px);
    }
    .paste-btn svg,
    .eye-btn svg {
      width: 15px;
      height: 15px;
      flex-shrink: 0;
    }
    .err-box {
      margin-top: 10px;
      padding: 9px 11px;
      border-left: 2px solid var(--err);
      background: var(--err-bg);
      color: var(--err);
      font-size: 13px;
      line-height: 1.45;
    }
    .submit-btn {
      margin-top: 18px;
      width: 100%;
      height: 38px;
      border: 1px solid rgba(22, 21, 19, 0.14);
      border-radius: 2px;
      background: var(--primary-bg);
      color: var(--primary-fg);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .submit-btn:hover {
      opacity: 0.92;
    }
    .step-list {
      margin: 0 0 16px;
      padding: 10px 0 10px 12px;
      border-left: 2px solid var(--accent);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .step-item {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 13px;
      line-height: 1.5;
      color: var(--muted-fg);
    }
    .step-num {
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 700;
      color: var(--fg);
      opacity: 0.72;
    }
    .step-chip {
      display: inline-flex;
      align-items: center;
      padding: 1px 8px;
      border-radius: 2px;
      background: var(--accent);
      color: var(--accent-ink);
      font-size: 12.5px;
      font-weight: 700;
      line-height: 1.5;
      animation: step-chip-pulse 3.2s ease-in-out infinite;
    }
    @keyframes step-chip-pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(224, 172, 66, 0); }
      50% { box-shadow: 0 0 0 3px rgba(224, 172, 66, 0.28); }
    }
    @media (prefers-reduced-motion: reduce) {
      .step-chip { animation: none; }
    }
  </style>
</head>
<body>
  <main class="wrap">
    <section class="sheet">
      <header class="topbar">
        <span class="brand">
          <span class="brand-mark">&gt;_</span>
          <span id="js-brand">${htmlEscape(t.brand)}</span>
        </span>
        <div class="lang-seg" role="radiogroup" aria-label="Language">
          <button type="button" class="lang-opt" role="radio" data-lang="zh" aria-checked="${lang === "zh" ? "true" : "false"}">中文</button>
          <button type="button" class="lang-opt" role="radio" data-lang="en" aria-checked="${lang === "en" ? "true" : "false"}">EN</button>
          <button type="button" class="lang-opt" role="radio" data-lang="ja" aria-checked="${lang === "ja" ? "true" : "false"}">日本語</button>
        </div>
      </header>
      <div class="body">
        <h1 id="js-heading">${htmlEscape(heading)}</h1>
        <p class="desc" id="js-desc">${htmlEscape(desc)}</p>
        ${!usePin ? `<div class="step-list">
          <div class="step-item">
            <span class="step-num">01</span>
            <span id="js-step1-pre">${htmlEscape(t.step1Pre)}</span>
            <span class="step-chip" id="js-step1-chip">${htmlEscape(t.step1Chip)}</span>
          </div>
          <div class="step-item">
            <span class="step-num">02</span>
            <span id="js-step2-text">${htmlEscape(t.step2Text)}</span>
          </div>
        </div>` : ""}
        ${hostDisplay ? `<div class="host-row"><span class="host-label" id="js-host-label">${htmlEscape(t.targetLabel)}</span><span class="host-val">${htmlEscape(hostDisplay)}</span></div>` : ""}
        <form method="POST" action="/oauth/authorize" id="js-auth-form">
      ${hiddenInputs}
          <input type="hidden" name="lang" id="js-lang-input" value="${htmlEscape(lang)}" />
          <label class="field-label" for="js-pin-input" id="js-field-label">${htmlEscape(fieldLabel)}</label>
          <div class="input-row">
            <div class="input-group">
              <input
                id="js-pin-input"
                class="key-input"
                type="password"
                name="pin"
                required
                autofocus
                autocomplete="off"
                spellcheck="false"
                aria-invalid="${hasError ? "true" : "false"}"
                placeholder="${htmlEscape(placeholder)}"
              />
              <button
                type="button"
                class="eye-btn"
                id="js-reveal-btn"
                aria-label="${htmlEscape(t.showBtn)}"
                title="${htmlEscape(t.showBtn)}"
              >
                <svg id="js-eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/>
                  <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/>
                  <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/>
                  <line x1="2" x2="22" y1="2" y2="22"/>
                </svg>
              </button>
            </div>
            <button type="button" class="paste-btn" id="js-paste-btn">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect width="8" height="4" x="8" y="2" rx="1" ry="1"/>
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
              </svg>
              <span id="js-paste-text">${htmlEscape(t.pasteBtn)}</span>
            </button>
          </div>
          ${hasError ? `<div class="err-box" role="alert" id="js-err-box">${htmlEscape(errText)}</div>` : ""}
          <button type="submit" class="submit-btn" id="js-submit-btn">${htmlEscape(t.submitBtn)}</button>
        </form>
      </div>
    </section>
  </main>
  <script>
    (function () {
      var I18N = ${i18nPayload};
      var META = ${metaPayload};
      var input = document.getElementById("js-pin-input");
      var revealBtn = document.getElementById("js-reveal-btn");
      var langInput = document.getElementById("js-lang-input");
      var revealed = false;

      function extractKey(val) {
        var s = String(val || "").trim();
        if (!s) return s;
        if (/^https?:\\/\\//i.test(s) || s.indexOf("secret-key=") !== -1) {
          var m = s.match(/[?&]secret-key=([^&#\\s]+)/i);
          if (m && m[1]) {
            try { return decodeURIComponent(m[1]).trim(); } catch (_) { return m[1].trim(); }
          }
        }
        return s;
      }

      function applyLang(next) {
        if (!I18N[next]) return;
        META.lang = next;
        var d = I18N[next];
        document.documentElement.lang = next;
        document.title = d.pageTitle;
        if (langInput) langInput.value = next;
        var brandEl = document.getElementById("js-brand");
        if (brandEl) brandEl.textContent = d.brand;
        var hEl = document.getElementById("js-heading");
        if (hEl) hEl.textContent = d.headingTpl.replace("{client}", META.clientName);
        var descEl = document.getElementById("js-desc");
        if (descEl) descEl.textContent = (META.usePin ? d.descPinTpl : d.descKeyTpl).replace("{server}", META.serverName);
        var hostLbl = document.getElementById("js-host-label");
        if (hostLbl) hostLbl.textContent = d.targetLabel;
        var fLbl = document.getElementById("js-field-label");
        if (fLbl) fLbl.textContent = META.usePin ? d.fieldPinLabel : d.fieldKeyLabel;
        if (input) input.placeholder = META.usePin ? d.placeholderPin : d.placeholderKey;
        var pasteTxt = document.getElementById("js-paste-text");
        if (pasteTxt) pasteTxt.textContent = d.pasteBtn;
        if (revealBtn) {
          var eyeLbl = revealed ? d.hideBtn : d.showBtn;
          revealBtn.setAttribute("aria-label", eyeLbl);
          revealBtn.setAttribute("title", eyeLbl);
        }
        var errEl = document.getElementById("js-err-box");
        if (errEl) errEl.textContent = META.usePin ? d.errorPin : d.errorKey;
        var subEl = document.getElementById("js-submit-btn");
        if (subEl) subEl.textContent = d.submitBtn;
        var s1Pre = document.getElementById("js-step1-pre");
        if (s1Pre) s1Pre.textContent = d.step1Pre;
        var s1Chip = document.getElementById("js-step1-chip");
        if (s1Chip) s1Chip.textContent = d.step1Chip;
        var s2Txt = document.getElementById("js-step2-text");
        if (s2Txt) s2Txt.textContent = d.step2Text;
        var btns = document.querySelectorAll(".lang-opt");
        for (var i = 0; i < btns.length; i++) {
          btns[i].setAttribute("aria-checked", btns[i].getAttribute("data-lang") === next ? "true" : "false");
        }
      }

      var btns = document.querySelectorAll(".lang-opt");
      for (var i = 0; i < btns.length; i++) {
        btns[i].addEventListener("click", function () {
          applyLang(this.getAttribute("data-lang"));
        });
      }

      if (!META.hasExplicitLang && typeof navigator !== "undefined" && navigator.language) {
        var nav = String(navigator.language).toLowerCase();
        var detected = nav.indexOf("zh") === 0 ? "zh" : nav.indexOf("ja") === 0 ? "ja" : nav.indexOf("en") === 0 ? "en" : "";
        if (detected && detected !== META.lang) applyLang(detected);
      }

      var EYE_ON_SVG = '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>';
      var EYE_OFF_SVG = '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>';
      if (revealBtn && input) {
        revealBtn.addEventListener("click", function () {
          revealed = !revealed;
          input.type = revealed ? "text" : "password";
          var d = I18N[META.lang] || I18N.zh;
          var eyeLbl = revealed ? d.hideBtn : d.showBtn;
          revealBtn.setAttribute("aria-label", eyeLbl);
          revealBtn.setAttribute("title", eyeLbl);
          var eyeIcon = document.getElementById("js-eye-icon");
          if (eyeIcon) eyeIcon.innerHTML = revealed ? EYE_ON_SVG : EYE_OFF_SVG;
          input.focus();
        });
      }

      var pasteBtn = document.getElementById("js-paste-btn");
      function looksLikeSecret(raw) {
        var s = String(raw || "").trim();
        if (!s) return false;
        if (s.indexOf("secret-key=") !== -1) return true;
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
      }
      function readFromClipboard(autoMode) {
        if (!input || !navigator.clipboard || !navigator.clipboard.readText) {
          if (!autoMode && input) input.focus();
          return;
        }
        navigator.clipboard.readText().then(function (txt) {
          var raw = String(txt || "").trim();
          if (!raw) return;
          if (autoMode && !looksLikeSecret(raw)) return;
          var clean = extractKey(raw);
          if (clean) {
            input.value = clean;
            input.focus();
          }
        }).catch(function () {
          if (!autoMode && input) input.focus();
        });
      }
      if (pasteBtn) {
        pasteBtn.addEventListener("click", function () {
          readFromClipboard(false);
        });
      }
      if (input && !input.value && navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: "clipboard-read" }).then(function (st) {
          if (st && st.state === "granted" && !input.value) {
            readFromClipboard(true);
          }
        }).catch(function () {});
      }

      if (input) {
        input.addEventListener("paste", function () {
          setTimeout(function () {
            var clean = extractKey(input.value);
            if (clean && clean !== input.value) input.value = clean;
          }, 0);
        });
      }
      var form = document.getElementById("js-auth-form");
      if (form && input) {
        form.addEventListener("submit", function () {
          var clean = extractKey(input.value);
          if (clean) input.value = clean;
        });
      }
    })();
  </script>
</body>
</html>`;
}

export function createAuthService({ config }) {
  const oauthClients = new Map();
  const oauthCodes = new Map();
  const oauthTokens = new Map();
  const mcpSessions = new Map();
  const MAX_MCP_SESSIONS = 512;
  const MCP_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

  function getAuthFingerprint() {
    const sk = String(config?.state?.secretKey || "");
    const pin = String(config?.state?.controlPin || "");
    return createHash("sha256").update(`localmcp-auth-fp:${sk}\0${pin}`).digest("hex");
  }

  config?.onSecretRotated?.(() => {
    oauthCodes.clear();
    oauthTokens.clear();
    mcpSessions.clear();
    const sessionsPath = getSessionsStorePath();
    if (sessionsPath) {
      try { fs.rmSync(sessionsPath, { force: true }); } catch {}
    }
  });

  function getClientsStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "oauth-clients.json") : "";
  }

  function loadPersistedClients() {
    const storePath = getClientsStorePath();
    if (!storePath || !fs.existsSync(storePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (Array.isArray(parsed?.clients)) {
        for (const item of parsed.clients) {
          if (item?.clientId && Array.isArray(item.redirectUris)) {
            oauthClients.set(String(item.clientId), {
              clientId: String(item.clientId),
              clientName: String(item.clientName || "MCP Client"),
              redirectUris: item.redirectUris.map(String),
            });
          }
        }
      }
    } catch {}
  }

  function savePersistedClients() {
    const storePath = getClientsStorePath();
    if (!storePath) return;
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const all = Array.from(oauthClients.values()).slice(-64);
      const tmp = `${storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ clients: all }, null, 2) + "\n", "utf8");
      fs.renameSync(tmp, storePath);
    } catch {}
  }

  function getSessionsStorePath() {
    const dir = config?.state?.artifactDir;
    return dir ? path.join(dir, "mcp-sessions.json") : "";
  }

  function loadPersistedMcpSessions() {
    const storePath = getSessionsStorePath();
    if (!storePath || !fs.existsSync(storePath)) return;
    const now = Date.now();
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (parsed?.authFingerprint && parsed.authFingerprint !== getAuthFingerprint()) {
        return;
      }
      if (Array.isArray(parsed?.sessions)) {
        for (const item of parsed.sessions) {
          if (item?.sessionId && Number(item.expiresAt) > now) {
            mcpSessions.set(String(item.sessionId), {
              sessionId: String(item.sessionId),
              clientName: String(item.clientName || "").slice(0, 80),
              clientVersion: String(item.clientVersion || "").slice(0, 40),
              clientSessionId: String(item.clientSessionId || "").slice(0, 120),
              createdAt: Number(item.createdAt) || now,
              lastSeenAt: Number(item.lastSeenAt) || now,
              expiresAt: Number(item.expiresAt),
            });
          }
        }
      }
    } catch {}
  }

  function savePersistedMcpSessions() {
    const storePath = getSessionsStorePath();
    if (!storePath) return;
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const all = Array.from(mcpSessions.values()).slice(-MAX_MCP_SESSIONS);
      const tmp = `${storePath}.${randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ authFingerprint: getAuthFingerprint(), sessions: all }, null, 2) + "\n",
        "utf8"
      );
      fs.renameSync(tmp, storePath);
    } catch {}
  }

  loadPersistedClients();
  loadPersistedMcpSessions();

  function getTokenSigningKey(kind = "access") {
    const base = String(config?.state?.secretKey || "");
    if (!base) return "";
    const pin = String(config?.state?.controlPin || "");
    return createHash("sha256").update(`localmcp-oauth-${kind}:${base}\0${pin}`).digest();
  }

  function signStatelessOAuthToken(kind, { clientId, scope, expiresAt }) {
    const key = getTokenSigningKey(kind);
    if (!key) return randomToken(32);
    const payload = Buffer.from(
      JSON.stringify({
        k: kind === "refresh" ? "rt" : "at",
        c: String(clientId || ""),
        s: String(scope || "local.read local.control"),
        e: Number(expiresAt),
        n: randomBytes(8).toString("base64url"),
      }),
      "utf8"
    ).toString("base64url");
    const sig = createHmac("sha256", key).update(payload).digest("base64url");
    return `lmcp_${kind === "refresh" ? "rt" : "at"}_${payload}.${sig}`;
  }

  function verifyStatelessOAuthToken(token, expectedKind = "access") {
    const prefix = expectedKind === "refresh" ? "lmcp_rt_" : "lmcp_at_";
    const expectedTag = expectedKind === "refresh" ? "rt" : "at";
    if (typeof token !== "string" || !token.startsWith(prefix)) return null;
    const key = getTokenSigningKey(expectedKind);
    if (!key) return null;
    const body = token.slice(prefix.length);
    const dotIdx = body.indexOf(".");
    if (dotIdx <= 0) return null;
    const payloadB64 = body.slice(0, dotIdx);
    const providedSig = body.slice(dotIdx + 1);
    const expectedSig = createHmac("sha256", key).update(payloadB64).digest("base64url");
    if (!safeEqual(providedSig, expectedSig)) return null;
    try {
      const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      if (decoded?.k !== expectedTag) return null;
      const expiresAt = Number(decoded?.e || 0);
      if (!expiresAt || expiresAt <= Date.now()) return null;
      return {
        clientId: String(decoded.c || ""),
        scope: String(decoded.s || ""),
        expiresAt,
      };
    } catch {
      return null;
    }
  }

  function isDirectLoopback(req) {
    if (
      req.headers["x-forwarded-for"] ||
      req.headers["x-forwarded-host"] ||
      req.headers["x-forwarded-proto"] ||
      req.headers["cf-connecting-ip"] ||
      req.headers["x-real-ip"] ||
      req.headers["forwarded"]
    ) {
      return false;
    }
    const addr = String(req.socket?.remoteAddress || "");
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  }

  function getLoopbackHosts() {
    const port = Number(config?.state?.port);
    if (!Number.isInteger(port) || port <= 0) return [];
    return ["127.0.0.1", "localhost", "[::1]"].map((host) => (port === 80 ? host : `${host}:${port}`));
  }

  function isLoopbackHostHeader(req) {
    const host = String(req.headers.host || "").trim().toLowerCase();
    if (!host) return false;
    return getLoopbackHosts().includes(host);
  }

  function hasCrossSiteWebOrigin(req) {
    if (String(req.headers["sec-fetch-site"] || "").trim().toLowerCase() === "cross-site") {
      return true;
    }
    if (req.headers.origin !== undefined) {
      const origin = String(req.headers.origin || "").trim().toLowerCase();
      if (/^https?:\/\//i.test(origin)) {
        const allowed = getLoopbackHosts().map((host) => `http://${host}`);
        if (!allowed.includes(origin)) {
          return true;
        }
      }
    }
    return false;
  }

  function isRawTcpTunnelActive() {
    return (
      config.state.connectionMode !== "local" &&
      String(config.state.tunnelMode || "").trim().toLowerCase() === "frp_custom" &&
      String(config.state.frpProxyType || "").trim().toLowerCase() === "tcp"
    );
  }

  function isTrustedDirectLoopback(req) {
    return (
      isDirectLoopback(req) &&
      isLoopbackHostHeader(req) &&
      !hasCrossSiteWebOrigin(req) &&
      !isRawTcpTunnelActive()
    );
  }

  function extractSecretKey(req, url) {
    const headerKey = req.headers["x-secret-key"];
    if (typeof headerKey === "string" && headerKey.trim()) {
      return headerKey.trim();
    }
    return String(url.searchParams.get("secret-key") || "").trim();
  }

  function extractBearerToken(req) {
    const header = req.headers.authorization;
    if (typeof header !== "string") return "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : "";
  }

  function hasValidSecretKey(req, url) {
    if (!config.state.secretKey) return false;
    const provided = extractSecretKey(req, url);
    if (provided && safeEqual(provided, config.state.secretKey)) return true;
    const bearer = extractBearerToken(req);
    return Boolean(bearer && safeEqual(bearer, config.state.secretKey));
  }

  function pruneExpiredMcpSessions(now = Date.now()) {
    for (const [sid, entry] of mcpSessions) {
      if (!entry || entry.expiresAt <= now) {
        mcpSessions.delete(sid);
      }
    }
    while (mcpSessions.size >= MAX_MCP_SESSIONS) {
      const oldestKey = mcpSessions.keys().next().value;
      if (!oldestKey) break;
      mcpSessions.delete(oldestKey);
    }
  }

  function lookupMcpSession(sessionId) {
    const sid = String(sessionId || "").trim();
    if (!sid) return null;
    const entry = mcpSessions.get(sid);
    if (!entry) return null;
    const now = Date.now();
    if (entry.expiresAt <= now) {
      mcpSessions.delete(sid);
      return null;
    }
    mcpSessions.delete(sid);
    entry.lastSeenAt = now;
    entry.expiresAt = now + MCP_SESSION_TTL_MS;
    mcpSessions.set(sid, entry);
    return entry;
  }

  function registerMcpSession(clientInfo = {}, { req } = {}) {
    const now = Date.now();
    const existingSid = String(req?.headers?.["mcp-session-id"] || "").trim();
    const sid = existingSid && lookupMcpSession(existingSid) ? existingSid : `lmcp_sid_${randomToken(16)}`;
    if (!mcpSessions.has(sid)) {
      pruneExpiredMcpSessions(now);
    } else {
      mcpSessions.delete(sid);
    }
    const clientName = String(clientInfo?.name || "").trim().slice(0, 80);
    const clientVersion = String(clientInfo?.version || "").trim().slice(0, 40);
    const clientSessionId = String(clientInfo?.sessionId || "").trim().slice(0, 120);
    mcpSessions.set(sid, {
      sessionId: sid,
      clientName,
      clientVersion,
      clientSessionId,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + MCP_SESSION_TTL_MS,
    });
    savePersistedMcpSessions();
    return sid;
  }

  function resolveCaller(req, url, baseAuth = { kind: "anonymous" }) {
    const headers = req?.headers || {};
    const params = url?.searchParams;
    const mcpSessionId = String(headers["mcp-session-id"] || "").trim();
    const sessionEntry = lookupMcpSession(mcpSessionId);
    const headerCaller = String(headers["x-localmcp-caller"] || "").trim().slice(0, 160);
    const queryClient = String(params?.get("client") || params?.get("agent") || "").trim().slice(0, 80);
    const querySession = String(params?.get("session") || "").trim().slice(0, 120);
    const oauthClientId = baseAuth?.kind === "oauth" ? String(baseAuth.clientId || "").trim() : "";
    const oauthClientName = oauthClientId ? String(oauthClients.get(oauthClientId)?.clientName || oauthClientId) : "";
    const userAgent = String(headers["user-agent"] || "").trim();
    const compactUa = userAgent ? userAgent.split(/\s+/)[0].slice(0, 60) : "";
    const channel = baseAuth?.kind === "oauth" ? "oauth" : isDirectLoopback(req || { headers: {} }) ? "loopback" : "tunnel";

    let headerClient = headerCaller;
    let headerSession = "";
    const colonIdx = headerCaller.indexOf(":");
    if (colonIdx > 0 && colonIdx < headerCaller.length - 1 && !headerCaller.includes("://")) {
      headerClient = headerCaller.slice(0, colonIdx).trim();
      headerSession = headerCaller.slice(colonIdx + 1).trim();
    }

    const clientName =
      headerClient ||
      queryClient ||
      sessionEntry?.clientName ||
      oauthClientName ||
      compactUa ||
      (channel === "loopback" ? "local-client" : "remote-client");

    const sessionId = querySession || headerSession || sessionEntry?.clientSessionId || mcpSessionId || "";

    let id = "";
    if (headerCaller) {
      id = headerCaller;
    } else if (queryClient) {
      id = querySession ? `${queryClient}:${querySession}` : queryClient;
    } else if (sessionEntry?.clientName) {
      id = sessionEntry.clientSessionId
        ? `${sessionEntry.clientName}:${sessionEntry.clientSessionId}`
        : `${sessionEntry.clientName}:${mcpSessionId.slice(0, 18)}`;
    } else if (oauthClientName) {
      id = oauthClientId && oauthClientName !== oauthClientId ? `${oauthClientName}:${oauthClientId}` : oauthClientName;
    } else if (compactUa) {
      id = `${compactUa}@${channel}`;
    } else {
      id = `${baseAuth?.kind || "anonymous"}@${channel}`;
    }

    const explicit = Boolean(headerCaller || queryClient || querySession || sessionEntry?.clientName || oauthClientId);
    return {
      id,
      clientName,
      ...(sessionId ? { sessionId } : {}),
      ...(mcpSessionId ? { mcpSessionId } : {}),
      ...(sessionEntry?.clientVersion ? { clientVersion: sessionEntry.clientVersion } : {}),
      channel,
      explicit,
    };
  }

  function authenticateRequest(req, url) {
    let baseAuth = { kind: "anonymous", scope: "" };
    if (hasValidSecretKey(req, url)) {
      baseAuth = { kind: "secret-key", scope: "local.control" };
    } else {
      const token = extractBearerToken(req);
      if (token) {
        const stateless = verifyStatelessOAuthToken(token, "access");
        if (stateless) {
          baseAuth = { kind: "oauth", scope: stateless.scope, clientId: stateless.clientId };
        } else {
          const record = oauthTokens.get(token);
          if (record) {
            if (record.expiresAt <= Date.now() || record.authFingerprint !== getAuthFingerprint()) {
              oauthTokens.delete(token);
            } else {
              baseAuth = { kind: "oauth", scope: record.scope, clientId: record.clientId };
            }
          }
        }
      }
      if (baseAuth.kind === "anonymous" && isTrustedDirectLoopback(req)) {
        baseAuth = { kind: "local", scope: "local.control" };
      }
    }
    return {
      ...baseAuth,
      caller: resolveCaller(req, url, baseAuth),
    };
  }

  function requireReadAuth(authContext) {
    if (
      authContext.kind === "anonymous" ||
      (config.state.quickTunnel && authContext.kind !== "secret-key" && authContext.kind !== "local")
    ) {
      throw new Error("Read authorization required.");
    }
  }

  function requireControlAuth(controlPin, authContext) {
    if (authContext.kind === "secret-key" || authContext.kind === "local") return;
    if (authContext.kind === "oauth" && String(authContext.scope || "").split(/\s+/).includes("local.control")) {
      return;
    }
    if (config.hasConfiguredControlPin() && controlPin && safeEqual(controlPin, config.state.controlPin)) {
      return;
    }
    throw new Error("Control authorization required (valid secret-key, OAuth local.control token, or control_pin).");
  }

  function requireCapability(flagName, enabled, controlPin, authContext) {
    if (!enabled) {
      throw new Error(`${flagName} is disabled in LocalMCP settings.`);
    }
    requireControlAuth(controlPin, authContext);
  }

  function publicOrigin(req) {
    if (config.state.publicMcpUrl) {
      try {
        return new URL(config.state.publicMcpUrl).origin;
      } catch {
        // Fallback to request headers
      }
    }
    const proto = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
    const host = String(req.headers["x-forwarded-host"] || req.headers.host || `127.0.0.1:${config.state.port}`)
      .split(",")[0]
      .trim();
    return `${proto}://${host}`;
  }

  function protectedResourceMetadata(req) {
    const origin = publicOrigin(req);
    return {
      resource: `${origin}${config.state.mcpPath}`,
      authorization_servers: [origin],
      scopes_supported: ["local.read", "local.control"],
      bearer_methods_supported: ["header"],
    };
  }

  function oauthMetadata(req) {
    const origin = publicOrigin(req);
    return {
      issuer: origin,
      authorization_response_iss_parameter_supported: true,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["local.read", "local.control"],
    };
  }

  async function handleRegister(req, res) {
    try {
      const body = JSON.parse((await readRequestBody(req)) || "{}");
      const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
      if (redirectUris.length === 0) {
        sendJson(res, 400, { error: "invalid_client_metadata", error_description: "redirect_uris is required." });
        return;
      }
      if (redirectUris.some(uri => {
        try {
          const url = new URL(uri);
          return url.hash || url.username || url.password || !(url.protocol === "https:" ||
            (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)));
        } catch { return true; }
      })) {
        sendJson(res, 400, { error: "invalid_redirect_uri" });
        return;
      }
      const clientId = `lmcp_${randomToken(12)}`;
      oauthClients.set(clientId, {
        clientId,
        clientName: String(body.client_name || "MCP Client"),
        redirectUris,
      });
      savePersistedClients();
      sendJson(res, 201, {
        client_id: clientId,
        client_name: String(body.client_name || "MCP Client"),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
      });
    } catch (error) {
      sendJson(res, 400, { error: "invalid_request", error_description: error.message });
    }
  }

  async function handleAuthorize(req, res, url) {
    const submitted = req.method === "POST" ? new URLSearchParams(await readRequestBody(req)) : url.searchParams;
    const clientId = String(submitted.get("client_id") || "");
    const redirectUri = String(submitted.get("redirect_uri") || "");
    const state = String(submitted.get("state") || "");
    const codeChallenge = String(submitted.get("code_challenge") || "");
    const codeChallengeMethod = String(submitted.get("code_challenge_method") || "S256");
    const scope = String(submitted.get("scope") || "local.read local.control");
    const approve = req.method === "POST" && submitted.get("approve") === "1";
    const providedPin = extractCredentialFromInput(submitted.get("pin") || "");
    const explicitLang = submitted.get("lang") || url?.searchParams?.get("lang") || "";

    let client = oauthClients.get(clientId);
    if (!client) {
      loadPersistedClients();
      client = oauthClients.get(clientId);
    }
    if (!client || !client.redirectUris.includes(redirectUri)) {
      sendJson(res, 400, { error: "invalid_client", error_description: "Unknown client_id or redirect_uri." });
      return;
    }

    if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || codeChallengeMethod !== "S256") {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }

    const usePin = config.hasConfiguredControlPin();
    const { lang, hasExplicit } = detectAuthorizeLanguage(req, explicitLang, config.state.uiLanguage);
    let hostDisplay = "";
    try {
      hostDisplay = new URL(publicOrigin(req)).host;
    } catch {}
    const hiddenFields = {
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      scope,
      approve: "1",
    };

    if (approve) {
      const approvalKey = usePin ? config.state.controlPin : config.state.secretKey;
      if (!safeEqual(providedPin, approvalKey)) {
        const accept = String(req?.headers?.accept || "");
        if (accept.includes("application/json") && !accept.includes("text/html")) {
          sendJson(res, 403, { error: "access_denied" });
          return;
        }
        const errHtml = renderAuthorizeHtml({
          lang,
          hasExplicitLang: hasExplicit,
          usePin,
          hasError: true,
          clientName: client.clientName,
          serverName: config.state.serverName || "LocalMCP",
          hostDisplay,
          hiddenFields,
        });
        res.writeHead(403, { "content-type": "text/html; charset=utf-8" }).end(errHtml);
        return;
      }
      const code = randomToken(24);
      oauthCodes.set(code, {
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        expiresAt: Date.now() + 5 * 60 * 1000,
        authFingerprint: getAuthFingerprint(),
      });
      const dest = new URL(redirectUri);
      dest.searchParams.set("code", code);
      dest.searchParams.set("iss", publicOrigin(req));
      if (state) dest.searchParams.set("state", state);
      res.writeHead(302, { Location: dest.toString() }).end();
      return;
    }

    const html = renderAuthorizeHtml({
      lang,
      hasExplicitLang: hasExplicit,
      usePin,
      hasError: false,
      clientName: client.clientName,
      serverName: config.state.serverName || "LocalMCP",
      hostDisplay,
      hiddenFields,
    });
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  }

  async function handleToken(req, res) {
    try {
      const raw = await readRequestBody(req);
      const contentType = String(req.headers["content-type"] || "");
      const params = contentType.includes("application/json")
        ? new URLSearchParams(Object.entries(JSON.parse(raw || "{}")))
        : new URLSearchParams(raw);

      const grantType = params.get("grant_type");
      const clientId = String(params.get("client_id") || "");
      const ttl = Math.max(60, Number(config.state.oauthTokenTtlSeconds) || 2592000);
      const refreshTtl = Math.max(ttl, 90 * 86400);

      if (grantType === "refresh_token") {
        const refreshToken = String(params.get("refresh_token") || "");
        const verified = verifyStatelessOAuthToken(refreshToken, "refresh");
        if (!verified || (clientId && verified.clientId && verified.clientId !== clientId)) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "Invalid or expired refresh_token." });
          return;
        }
        const expiresAt = Date.now() + ttl * 1000;
        const nextAccess = signStatelessOAuthToken("access", {
          clientId: verified.clientId,
          scope: verified.scope,
          expiresAt,
        });
        const nextRefresh = signStatelessOAuthToken("refresh", {
          clientId: verified.clientId,
          scope: verified.scope,
          expiresAt: Date.now() + refreshTtl * 1000,
        });
        oauthTokens.set(nextAccess, {
          clientId: verified.clientId,
          scope: verified.scope,
          expiresAt,
          authFingerprint: getAuthFingerprint(),
        });
        sendJson(res, 200, {
          access_token: nextAccess,
          refresh_token: nextRefresh,
          token_type: "Bearer",
          expires_in: ttl,
          scope: verified.scope,
        });
        return;
      }

      if (grantType !== "authorization_code") {
        sendJson(res, 400, { error: "unsupported_grant_type" });
        return;
      }

      const code = String(params.get("code") || "");
      const redirectUri = String(params.get("redirect_uri") || "");
      const codeVerifier = String(params.get("code_verifier") || "");

      const record = oauthCodes.get(code);
      oauthCodes.delete(code);
      if (!record || record.expiresAt <= Date.now() || record.authFingerprint !== getAuthFingerprint()) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Code expired or invalid." });
        return;
      }
      if (record.clientId !== clientId || record.redirectUri !== redirectUri) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Client or redirect_uri mismatch." });
        return;
      }
      if (record.codeChallenge && pkceChallenge(codeVerifier) !== record.codeChallenge) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed." });
        return;
      }

      const expiresAt = Date.now() + ttl * 1000;
      const accessToken = signStatelessOAuthToken("access", {
        clientId,
        scope: record.scope,
        expiresAt,
      });
      const refreshToken = signStatelessOAuthToken("refresh", {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + refreshTtl * 1000,
      });
      oauthTokens.set(accessToken, {
        clientId,
        scope: record.scope,
        expiresAt,
        authFingerprint: getAuthFingerprint(),
      });

      sendJson(res, 200, {
        access_token: accessToken,
        refresh_token: refreshToken,
        token_type: "Bearer",
        expires_in: ttl,
        scope: record.scope,
      });
    } catch (error) {
      sendJson(res, 400, { error: "invalid_request", error_description: error.message });
    }
  }

  return {
    isDirectLoopback,
    isLoopbackHostHeader,
    hasCrossSiteWebOrigin,
    isTrustedDirectLoopback,
    extractSecretKey,
    hasValidSecretKey,
    registerMcpSession,
    lookupMcpSession,
    resolveCaller,
    authenticateRequest,
    requireReadAuth,
    requireControlAuth,
    requireCapability,
    publicOrigin,
    protectedResourceMetadata,
    oauthMetadata,
    handleRegister,
    handleAuthorize,
    handleToken,
  };
}
