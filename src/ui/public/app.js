import { getUiCopy, resolveUiLocale } from "/ui/copy.js";
import { escHtml as esc, renderDiffLines, renderMarkdown } from "/ui/markdown.js";

let UI_COPY = getUiCopy(localStorage.getItem("lmcp_ui_lang") || "auto");

const ICON_ATTR = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"';

const ICONS = {
  terminal: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>`,
  plus: `<svg width="15" height="15" ${ICON_ATTR}><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
  sun: `<svg width="15" height="15" ${ICON_ATTR}><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`,
  moon: `<svg width="15" height="15" ${ICON_ATTR}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>`,
  back: `<svg width="15" height="15" ${ICON_ATTR}><polyline points="15 18 9 12 15 6"></polyline></svg>`,
  sidebar: `<svg width="15" height="15" ${ICON_ATTR}><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="9" y1="4" x2="9" y2="20"></line></svg>`,
  stop: `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="1"></rect></svg>`,
  shield: `<svg width="15" height="15" ${ICON_ATTR}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
  logout: `<svg width="15" height="15" ${ICON_ATTR}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>`,
  close: `<svg width="15" height="15" ${ICON_ATTR}><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
  search: `<svg width="14" height="14" ${ICON_ATTR}><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`,
  chevronRight: `<svg width="14" height="14" ${ICON_ATTR}><polyline points="9 18 15 12 9 6"></polyline></svg>`,
  arrowDown: `<svg width="14" height="14" ${ICON_ATTR}><line x1="12" y1="5" x2="12" y2="19"></line><polyline points="19 12 12 19 5 12"></polyline></svg>`,
  copy: `<svg width="13" height="13" ${ICON_ATTR}><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>`,
  think: `<svg width="14" height="14" ${ICON_ATTR}><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>`,
  layers: `<svg width="14" height="14" ${ICON_ATTR}><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>`,
  fileRead: `<svg width="14" height="14" ${ICON_ATTR}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`,
  fileEdit: `<svg width="14" height="14" ${ICON_ATTR}><path d="M12 20h9"></path><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>`,
  globe: `<svg width="14" height="14" ${ICON_ATTR}><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>`,
  agent: `<svg width="14" height="14" ${ICON_ATTR}><rect x="4" y="4" width="16" height="16" rx="2"></rect><rect x="9" y="9" width="6" height="6"></rect></svg>`,
  plan: `<svg width="14" height="14" ${ICON_ATTR}><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>`,
  question: `<svg width="14" height="14" ${ICON_ATTR}><circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
  tool: `<svg width="14" height="14" ${ICON_ATTR}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path></svg>`,
};

const mqPhone = window.matchMedia("(max-width: 767px)");
const mqTablet = window.matchMedia("(min-width: 768px) and (max-width: 1079px)");

function isPhoneViewport() {
  return mqPhone.matches;
}

function isTabletViewport() {
  return mqTablet.matches;
}

const STICKY_BOTTOM_THRESHOLD = 52;

const state = {
  booting: true,
  authenticated: false,
  authError: "",
  authSubmitting: false,
  theme: localStorage.getItem("lmcp_ui_theme") || "dark",
  langPref: localStorage.getItem("lmcp_ui_lang") || "",
  serverLanguage: "auto",
  serverName: "",
  connectionMode: "tunnel",
  allowedRoots: [],
  capabilities: {},
  engines: [],
  projects: [],
  sessions: [],
  engineFilter: "all",
  projectFilter: "all",
  runningOnly: false,
  searchQuery: "",
  selectedId: "",
  mobileDetailOpen: false,
  tabletDrawerOpen: false,
  pcSidebarCollapsed: false,
  activeDetail: null,
  stickyBottom: true,
  userToggledGroups: new Map(), // gKey -> boolean
  expandedStepDetails: new Set(), // stepKey
  draftBySession: new Map(),
  sending: false,
  stopping: false,
  showCreateModal: false,
  creating: false,
  createEngine: "",
  createCwd: "",
  createPrompt: "",
  showProjectModal: false,
  creatingProject: false,
  projectNameInput: "",
  projectParentDir: "",
  projectGitInit: true,
  showPermsModal: false,
  toasts: [],
};

let sseSource = null;
let loadSeq = 0;
let detailAbort = null;

function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  localStorage.setItem("lmcp_ui_theme", state.theme);
  document.documentElement.classList.toggle("dark", state.theme === "dark");
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", state.theme === "dark" ? "#151412" : "#ffffff");
  }
}

function activeLangPref() {
  return state.langPref || state.serverLanguage || "auto";
}

function syncLanguage() {
  const pref = activeLangPref();
  const code = resolveUiLocale(pref);
  UI_COPY = getUiCopy(pref);
  document.documentElement.lang = code === "zh" ? "zh-CN" : code;
  document.title = `${UI_COPY.brand.name} · ${UI_COPY.brand.cockpitTitle}`;
}

function renderLangSegmented() {
  const cur = activeLangPref();
  const items = [
    ["auto", UI_COPY.lang.auto],
    ["zh", UI_COPY.lang.zh],
    ["en", "EN"],
    ["ja", UI_COPY.lang.ja],
  ];
  return `
    <div class="lang-seg" role="group" aria-label="${esc(UI_COPY.lang.label)}">
      ${items
        .map(
          ([id, label]) =>
            `<button type="button" class="lang-seg-btn${cur === id ? " is-active" : ""}" data-action="set-lang" data-lang="${id}">${esc(label)}</button>`
        )
        .join("")}
    </div>
  `;
}

function pushToast(message, isError = false) {
  const id = `${Date.now()}-${Math.random()}`;
  state.toasts.push({ id, message, isError });
  renderToasts();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 2200);
}

async function copyPlainText(text) {
  const str = String(text || "");
  if (!str) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    return true;
  } catch {
    return false;
  }
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 45) return UI_COPY.time.justNow;
  const min = Math.floor(sec / 60);
  if (min < 60) return UI_COPY.time.minutesAgo.replace("{n}", String(min));
  const hr = Math.floor(min / 60);
  if (hr < 24) return UI_COPY.time.hoursAgo.replace("{n}", String(hr));
  const d = new Date(iso);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms < 1000) return "";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}

function shortPath(p) {
  const str = String(p || "").trim();
  if (!str) return "";
  const parts = str.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return str;
  return `.../${parts.slice(-2).join("/")}`;
}

function engineLabel(engine) {
  return UI_COPY.engines[engine] || engine;
}

function statusLabel(status) {
  return UI_COPY.status[status] || UI_COPY.status.ready;
}

function toolVariantIcon(variant) {
  switch (variant) {
    case "read":
      return ICONS.fileRead;
    case "edit":
    case "write":
      return ICONS.fileEdit;
    case "bash":
      return ICONS.terminal;
    case "search":
      return ICONS.search;
    case "web":
      return ICONS.globe;
    case "agent":
      return ICONS.agent;
    case "todo":
      return ICONS.plan;
    case "ask":
      return ICONS.question;
    case "thinking":
      return ICONS.think;
    default:
      return ICONS.tool;
  }
}

function toolVerbLabel(variant) {
  return UI_COPY.session.toolVerbs?.[variant] || UI_COPY.session.toolVerbs?.others || "调用";
}

function toolCategoryLabel(variant) {
  return UI_COPY.session.toolCategories?.[variant] || UI_COPY.session.toolCategories?.others || "工具";
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    credentials: "same-origin",
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && state.authenticated) {
    state.authenticated = false;
    state.authError = UI_COPY.auth.sessionExpired;
    stopSse();
    render();
  }
  return { status: res.status, ok: res.ok, data };
}

function extractHashSecret() {
  const hash = window.location.hash || "";
  if (!hash.startsWith("#")) return "";
  const params = new URLSearchParams(hash.slice(1));
  const key = (params.get("k") || params.get("secret-key") || "").trim();
  if (key) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  return key;
}

/* Mobile VisualViewport & Outer-Scroll Guard (ported from DSH viewport.ts) */
function bindMobileViewportEngine() {
  const vv = window.visualViewport;
  const inputSelector = 'textarea, input:not([type="checkbox"])';
  let rafId = 0;

  const updateViewportVars = () => {
    if (!isPhoneViewport() || (vv && vv.scale !== 1)) {
      document.documentElement.style.removeProperty("--app-vh");
      document.documentElement.style.removeProperty("--app-vtop");
      return;
    }
    if (!document.activeElement?.matches(inputSelector)) {
      document.documentElement.style.removeProperty("--app-vh");
      document.documentElement.style.removeProperty("--app-vtop");
      return;
    }
    document.documentElement.style.setProperty("--app-vh", `${vv?.height ?? window.innerHeight}px`);
    document.documentElement.style.setProperty("--app-vtop", `${vv?.offsetTop ?? 0}px`);
    if (state.stickyBottom) {
      scrollTimelineToBottom();
    }
  };

  const scheduleUpdate = () => {
    updateViewportVars();
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(updateViewportVars);
  };

  vv?.addEventListener("resize", scheduleUpdate);
  vv?.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("resize", scheduleUpdate);
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof Element && e.target.matches(inputSelector)) {
      scheduleUpdate();
    }
  });
  document.addEventListener("focusout", () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(updateViewportVars);
  });

  // Prevent mobile page bounce outside scrollable containers
  document.addEventListener(
    "touchmove",
    (event) => {
      if (!isPhoneViewport() || event.touches.length !== 1) return;
      for (
        let el = event.target instanceof Element ? event.target : null;
        el && el !== document.body;
        el = el.parentElement
      ) {
        const st = getComputedStyle(el);
        const canY = /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight;
        const canX = /(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth;
        if (canY || canX) return;
      }
      event.preventDefault();
    },
    { passive: false }
  );

  // Sync mobile hardware Back / edge-swipe with detail screen
  window.addEventListener("popstate", (ev) => {
    if (isPhoneViewport() && state.mobileDetailOpen && !ev.state?.lmcpDetail) {
      state.mobileDetailOpen = false;
      render();
    }
  });

  mqPhone.addEventListener("change", () => render());
  mqTablet.addEventListener("change", () => {
    state.tabletDrawerOpen = false;
    render();
  });
}

async function bootstrap() {
  applyTheme(state.theme);
  syncLanguage();
  bindMobileViewportEngine();

  const hashKey = extractHashSecret();
  if (hashKey) {
    const loginRes = await apiFetch("/api/ui/login", {
      method: "POST",
      body: JSON.stringify({ key: hashKey }),
    });
    if (!loginRes.ok) {
      state.booting = false;
      state.authenticated = false;
      state.authError = loginRes.data?.error || UI_COPY.auth.invalidKey;
      render();
      return;
    }
  }

  const check = await apiFetch("/api/ui/session-check");
  state.serverName = check.data?.serverName || "";
  state.connectionMode = check.data?.connectionMode || "tunnel";
  if (check.data?.language) {
    state.serverLanguage = check.data.language;
    syncLanguage();
  }
  if (!check.data?.authenticated) {
    state.booting = false;
    state.authenticated = false;
    render();
    return;
  }

  state.authenticated = true;
  await loadCockpitData({ initial: true });
  state.booting = false;
  render();
  startSse();
}

async function loadCockpitData({ initial = false, targetId = state.selectedId } = {}) {
  const seq = ++loadSeq;
  const params = new URLSearchParams();
  if (state.runningOnly) params.set("running", "1");

  const boot = await apiFetch(`/api/ui/bootstrap?${params.toString()}`);
  if (!boot.ok || seq !== loadSeq) return;

  state.serverName = boot.data.serverName || "";
  state.connectionMode = boot.data.connectionMode || "tunnel";
  if (boot.data.language) {
    state.serverLanguage = boot.data.language;
    syncLanguage();
  }
  state.allowedRoots = boot.data.allowedRoots || [];
  state.capabilities = boot.data.capabilities || {};
  state.engines = boot.data.engines || [];
  state.projects = boot.data.projects || [];
  state.sessions = boot.data.sessions || [];

  if (!state.createCwd) {
    const firstAllowedProj = state.projects.find((p) => p.inAllowedRoots);
    if (firstAllowedProj?.path) {
      state.createCwd = firstAllowedProj.path;
    } else if (state.allowedRoots.length > 0) {
      state.createCwd = state.allowedRoots[0];
    }
  }
  if (!state.createEngine) {
    const avail = state.engines.find((e) => e.available);
    state.createEngine = avail ? avail.engine : "codex";
  }

  let effectiveTargetId = targetId;
  if (initial && !effectiveTargetId && !isPhoneViewport()) {
    const visible = getFilteredSessions();
    if (visible.length > 0) {
      effectiveTargetId = visible[0].id;
      state.selectedId = effectiveTargetId;
    } else if (isTabletViewport()) {
      state.tabletDrawerOpen = true;
    }
  }

  if (effectiveTargetId) {
    await fetchSessionDetail(effectiveTargetId, seq);
  }
}

async function fetchSessionDetail(sessionId, parentSeq = loadSeq) {
  if (!sessionId) return;
  if (detailAbort) {
    try { detailAbort.abort(); } catch {}
  }
  const ctl = new AbortController();
  detailAbort = ctl;
  try {
    const detail = await apiFetch(`/api/ui/sessions?detail=${encodeURIComponent(sessionId)}`, {
      signal: ctl.signal,
    });
    if (ctl.signal.aborted || parentSeq !== loadSeq) return;
    if (detail.ok && detail.data.session) {
      state.activeDetail = detail.data.session;
    } else if (!state.sessions.some((s) => s.id === sessionId)) {
      state.activeDetail = null;
    }
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
}

function startSse() {
  stopSse();
  try {
    sseSource = new EventSource("/api/ui/stream", { withCredentials: true });
    sseSource.onmessage = async (ev) => {
      try {
        const msg = JSON.parse(ev.data || "{}");
        if (msg.type === "connected") return;
        await loadCockpitData();
        patchLiveRegions();
      } catch {}
    };
  } catch {}
}

function stopSse() {
  if (sseSource) {
    try { sseSource.close(); } catch {}
    sseSource = null;
  }
}

function getFilteredSessions() {
  const q = state.searchQuery.trim().toLowerCase();
  const pf = String(state.projectFilter || "all").trim();
  return state.sessions.filter((s) => {
    if (state.engineFilter !== "all" && s.engine !== state.engineFilter) return false;
    if (pf !== "all") {
      const sCwd = String(s.cwd || "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
      const pfNorm = pf.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
      const sProj = String(s.projectName || "").toLowerCase();
      if (sCwd !== pfNorm && sProj !== pfNorm) return false;
    }
    if (!q) return true;
    return (
      String(s.title || "").toLowerCase().includes(q) ||
      String(s.cwd || "").toLowerCase().includes(q) ||
      String(s.projectName || "").toLowerCase().includes(q) ||
      String(s.preview || "").toLowerCase().includes(q) ||
      String(s.engine || "").toLowerCase().includes(q)
    );
  });
}

function getEngineCounts() {
  const counts = { all: state.sessions.length };
  for (const s of state.sessions) {
    counts[s.engine] = (counts[s.engine] || 0) + 1;
  }
  return counts;
}

function renderEngineTabsMarkup() {
  const counts = getEngineCounts();
  const preferredOrder = [
    "all",
    "antigravity",
    "codex",
    "claude",
    "dsh",
    "zcode",
    "opencode",
    "workbuddy",
    "gemini",
    "cursor",
    "kimi",
    "qwen-code",
  ];
  const dynamicExtra = Object.keys(counts).filter(
    (eng) => !preferredOrder.includes(eng) && ((counts[eng] || 0) > 0 || state.engineFilter === eng)
  );
  const candidates = [...preferredOrder, ...dynamicExtra];
  const shown = candidates.filter((eng) => eng === "all" || (counts[eng] || 0) > 0 || state.engineFilter === eng);
  const finalTabs = shown.length > 1 ? shown : ["all", "dsh", "codex", "claude", "antigravity"];

  return finalTabs
    .map((eng) => {
      const cnt = counts[eng] || 0;
      return `
        <button
          type="button"
          role="tab"
          class="tab-chip${state.engineFilter === eng ? " is-active" : ""}"
          data-action="filter-engine"
          data-engine="${esc(eng)}"
        >
          <span>${esc(engineLabel(eng))}</span>
          ${cnt > 0 ? `<span class="tab-chip-count">${cnt}</span>` : ""}
        </button>
      `;
    })
    .join("");
}

function renderSessionListMarkup() {
  if (state.sessions.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-title">${esc(UI_COPY.session.emptyTitle)}</div>
        <div class="empty-hint">${esc(UI_COPY.session.emptyHint)}</div>
      </div>
    `;
  }
  const filtered = getFilteredSessions();
  if (filtered.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-title">${esc(UI_COPY.session.noMatchTitle)}</div>
        <div class="empty-hint">${esc(UI_COPY.session.noMatchHint)}</div>
      </div>
    `;
  }
  return filtered
    .map((s) => {
      const selected = s.id === state.selectedId;
      const stClass = `status-${esc(s.status || "ready")}`;
      const queueBadge = s.queuedCount > 0 ? ` · ${UI_COPY.session.queuedBadge} ${s.queuedCount}` : "";
      return `
        <button type="button" class="session-item${selected ? " is-selected" : ""}" data-action="select-session" data-id="${esc(s.id)}">
          <div class="session-item-top">
            <span class="session-engine">${esc(engineLabel(s.engine))}</span>
            <span class="status-pill ${stClass}">
              <span class="status-dot"></span>
              <span>${esc(statusLabel(s.status))}${esc(queueBadge)}</span>
            </span>
          </div>
          <div class="session-title">${esc(s.title || UI_COPY.session.untitled)}</div>
          ${s.preview ? `<div class="session-preview">${esc(s.preview)}</div>` : ""}
          <div class="session-meta-row">
            <span class="session-cwd">${esc(shortPath(s.cwd))}</span>
            <span>${esc(formatRelativeTime(s.updatedAt))}</span>
          </div>
        </button>
      `;
    })
    .join("");
}

function isProcessGroupOpen(gKey, group) {
  if (state.userToggledGroups.has(gKey)) {
    return Boolean(state.userToggledGroups.get(gKey));
  }
  // DSH default rule: active live process or unrecovered error stays open; settled turns fold cleanly.
  return Boolean(group.active || group.unrecoveredError);
}

function buildProcessSummaryHtml(group) {
  if (group.active) {
    const live = group.latestSummary;
    const verb = live?.variant === "thinking" ? UI_COPY.session.thinkingRunning : toolVerbLabel(live?.variant);
    const tail = live?.text && live?.variant !== "thinking" ? ` · ${esc(live.text)}` : "";
    return `<span class="process-live-verb">${esc(UI_COPY.session.processRunning)}</span><span> · ${esc(verb)}${tail}</span>`;
  }

  const totalTools = Number(group.count || 0);
  const cats = Array.isArray(group.categories) ? group.categories : [];
  const catSummary = cats
    .slice(0, 3)
    .map((c) => `${toolCategoryLabel(c.category)} ${c.count}`)
    .join(" · ");

  if (totalTools === 0 && group.thinkingCount > 0) {
    return `<span>${esc(UI_COPY.session.thinkingTitle)}</span>`;
  }

  const statusPrefix = group.unrecoveredError
    ? UI_COPY.session.processFailed
    : `${UI_COPY.session.processCompleted} ${totalTools} ${UI_COPY.session.processStepUnit}`;

  return `<span>${esc(statusPrefix)}${catSummary ? ` · ${esc(catSummary)}` : ""}</span>`;
}

function renderToolStepMarkup(step, stepKey) {
  const hasDetail = Boolean(step.inputPreview || step.outputPreview);
  const open = hasDetail && state.expandedStepDetails.has(stepKey);
  const stateCls =
    step.status === "running"
      ? " state-running"
      : step.status === "error"
      ? ` state-error${step.recovered ? " is-recovered" : ""}`
      : "";
  const dur = formatDurationMs(step.durationMs);

  const badges = [];
  if (step.suffix) {
    badges.push(`<span class="tool-suffix">${esc(step.suffix)}</span>`);
  }
  if (step.diffAdded > 0 || step.diffRemoved > 0) {
    badges.push(
      `<span>${step.diffAdded > 0 ? `<span class="diff-stat-add">+${step.diffAdded}</span>` : ""}${
        step.diffAdded > 0 && step.diffRemoved > 0 ? " " : ""
      }${step.diffRemoved > 0 ? `<span class="diff-stat-del">-${step.diffRemoved}</span>` : ""}</span>`
    );
  }
  if (step.exitCode !== null && step.exitCode !== undefined && step.exitCode !== 0) {
    badges.push(`<span class="exit-badge">${esc(UI_COPY.session.toolExitPrefix)}${step.exitCode}</span>`);
  } else if (dur) {
    badges.push(`<span class="tool-suffix">${esc(dur)}</span>`);
  }
  if (hasDetail) {
    badges.push(`<span class="chevron-glyph">${ICONS.chevronRight}</span>`);
  }

  let detailsHtml = "";
  if (open) {
    const sections = [];
    if (step.inputPreview) {
      const body = step.isDiff ? renderDiffLines(step.inputPreview) : esc(step.inputPreview);
      sections.push(`
        <div class="tool-detail-section">
          <div class="tool-detail-head">
            <span>${esc(step.variant === "bash" ? "SHELL" : step.isDiff ? "DIFF" : UI_COPY.session.toolInputLabel)} · ${esc(step.name)}</span>
            <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${esc(step.inputPreview)}">${esc(UI_COPY.session.copyText)}</button>
          </div>
          <pre class="tool-detail-pre${step.isDiff ? " is-diff" : ""}"><code>${body}</code></pre>
        </div>
      `);
    }
    if (step.outputPreview) {
      sections.push(`
        <div class="tool-detail-section">
          <div class="tool-detail-head">
            <span>${esc(UI_COPY.session.toolOutputLabel)}</span>
            <button type="button" class="md-copy-btn" data-action="copy-raw" data-copy="${esc(step.outputPreview)}">${esc(UI_COPY.session.copyText)}</button>
          </div>
          <pre class="tool-detail-pre"><code>${esc(step.outputPreview)}</code></pre>
        </div>
      `);
    }
    detailsHtml = `<div class="tool-details">${sections.join("")}</div>`;
  }

  return `
    <div class="tool-row-wrap${open ? " is-open" : ""}">
      <button
        type="button"
        class="tool-row${hasDetail ? " is-expandable" : ""}${stateCls}"
        ${hasDetail ? `data-action="toggle-step" data-key="${esc(stepKey)}"` : "disabled"}
      >
        <span class="tool-icon">${toolVariantIcon(step.variant)}</span>
        <span class="tool-verb">${esc(toolVerbLabel(step.variant))}</span>
        <span class="tool-sep" aria-hidden="true"></span>
        <span class="tool-target">${esc(step.summary || step.name)}</span>
        <span class="tool-badges">${badges.join("")}</span>
      </button>
      ${detailsHtml}
    </div>
  `;
}

function renderProcessGroupMarkup(detailId, group, idx) {
  const gKey = `${detailId}:pg:${idx}`;
  // Backward compatibility if legacy tool_group item appears
  const steps = Array.isArray(group.steps)
    ? group.steps
    : (group.tools || []).map((t) => ({
        stepKind: "tool",
        name: t.name || "tool",
        variant: "others",
        summary: t.detail || t.name || "tool",
        status: "ok",
      }));

  const open = isProcessGroupOpen(gKey, group);
  const dur = !group.active ? formatDurationMs(group.durationMs) : "";
  const durLabel = dur ? `${UI_COPY.session.processTookPrefix}${dur}` : "";

  return `
    <section class="process-group${open ? " is-open" : ""}${group.active ? " is-active" : ""}${group.unrecoveredError ? " has-error" : ""}">
      <button type="button" class="process-header" data-action="toggle-process" data-key="${esc(gKey)}">
        <div class="process-header-left">
          <span class="process-icon">${group.active ? `<span class="status-dot" style="background:var(--gold);box-shadow:0 0 0 3px var(--gold-soft)"></span>` : ICONS.layers}</span>
          <span class="process-summary-text">${buildProcessSummaryHtml(group)}</span>
        </div>
        <div class="process-header-right">
          ${durLabel ? `<span>${esc(durLabel)}</span>` : ""}
          <span class="chevron-glyph">${ICONS.chevronRight}</span>
        </div>
      </button>
      ${
        open
          ? `<div class="process-steps">
              ${steps
                .map((st, sIdx) => {
                  const stepKey = `${gKey}:s:${sIdx}`;
                  if (st.stepKind === "thinking") {
                    const tOpen = state.expandedStepDetails.has(stepKey);
                    return `
                      <div class="thinking-wrap${tOpen ? " is-open" : ""}">
                        <button type="button" class="thinking-row" data-action="toggle-step" data-key="${esc(stepKey)}">
                          <span class="tool-icon">${ICONS.think}</span>
                          <span class="tool-verb">${esc(UI_COPY.session.thinkingTitle)}</span>
                          ${st.preview ? `<span class="tool-sep"></span><span class="thinking-preview">${esc(st.preview)}</span>` : ""}
                          <span class="chevron-glyph">${ICONS.chevronRight}</span>
                        </button>
                        ${tOpen ? `<div class="thinking-body">${esc(st.text)}</div>` : ""}
                      </div>
                    `;
                  }
                  return renderToolStepMarkup(st, stepKey);
                })
                .join("")}
            </div>`
          : ""
      }
    </section>
  `;
}

function renderTimelineMarkup(detail) {
  const items = Array.isArray(detail.timeline) ? detail.timeline : [];
  if (items.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-hint">${esc(detail.preview || statusLabel(detail.status))}</div>
      </div>
    `;
  }

  const rowsHtml = items
    .map((item, idx) => {
      if (item.kind === "process_group" || item.kind === "tool_group") {
        return renderProcessGroupMarkup(detail.id, item, idx);
      }
      if (item.kind === "user") {
        const rel = formatRelativeTime(item.time);
        return `
          <article class="turn-user">
            <div class="turn-user-bubble">${esc(item.text)}</div>
            <div class="turn-foot">
              ${rel ? `<span>${esc(rel)}</span>` : ""}
              <button type="button" class="msg-action-btn" data-action="copy-raw" data-copy="${esc(item.text)}">
                ${ICONS.copy}
                <span>${esc(UI_COPY.session.copyText)}</span>
              </button>
            </div>
          </article>
        `;
      }
      const rel = formatRelativeTime(item.time);
      const mdHtml = renderMarkdown(item.text, { copyCodeLabel: UI_COPY.session.copyCode });
      return `
        <article class="turn-assistant${item.isStageReply ? " is-stage" : ""}">
          ${mdHtml}
          ${
            !item.isStageReply
              ? `<div class="turn-foot">
                  ${rel ? `<span>${esc(rel)}</span>` : ""}
                  <button type="button" class="msg-action-btn" data-action="copy-raw" data-copy="${esc(item.text)}">
                    ${ICONS.copy}
                    <span>${esc(UI_COPY.session.copyText)}</span>
                  </button>
                </div>`
              : ""
          }
        </article>
      `;
    })
    .join("");

  const tailRunning =
    detail.status === "running"
      ? `<div class="running-tail"><span class="status-dot" style="background:var(--gold);box-shadow:0 0 0 3px var(--gold-soft)"></span><span>${esc(UI_COPY.status.running)}...</span></div>`
      : "";

  return `<div class="timeline-inner">${rowsHtml}${tailRunning}</div>`;
}

function renderPermissionBannerMarkup(detail) {
  const perm = detail?.pendingPermission;
  if (!perm || !state.capabilities?.agents) return "";
  const opts = Array.isArray(perm.options) ? perm.options : [];
  const locText =
    perm.command ||
    (Array.isArray(perm.locations) && perm.locations.length > 0 ? perm.locations.join(", ") : "");
  const btnHtml = opts
    .map((opt) => {
      const kind = String(opt.kind || "");
      const isAllow = kind.startsWith("allow");
      const isReject = kind.startsWith("reject");
      const cls = isAllow ? "btn btn-gold" : isReject ? "btn btn-danger" : "btn btn-ghost";
      return `<button type="button" class="${cls}" data-action="acp-permission" data-session-id="${esc(detail.id)}" data-task-id="${esc(detail.activeTaskId || "")}" data-request-id="${esc(perm.requestId || "")}" data-option-id="${esc(opt.optionId)}">${esc(opt.name || opt.optionId)}</button>`;
    })
    .join("");
  const cancelBtn = `<button type="button" class="btn btn-ghost" data-action="acp-permission" data-session-id="${esc(detail.id)}" data-task-id="${esc(detail.activeTaskId || "")}" data-request-id="${esc(perm.requestId || "")}" data-cancelled="1">${esc(UI_COPY.session.permissionCancel || "Cancel")}</button>`;

  return `
    <div class="permission-banner">
      <div class="permission-head">
        <span class="permission-tag">${esc(UI_COPY.session.permissionTitle || "Permission Request")}</span>
        ${perm.kind ? `<span class="permission-kind">${esc(perm.kind)}</span>` : ""}
      </div>
      <div class="permission-title">${esc(perm.title || "")}</div>
      ${locText ? `<pre class="permission-meta">${esc(locText)}</pre>` : ""}
      <div class="permission-actions">${btnHtml}${cancelBtn}</div>
    </div>
  `;
}

function renderDetailPaneMarkup() {
  const detail = state.activeDetail;
  if (!detail) {
    return `
      <div class="detail-header" id="detail-header-region">
        <div class="detail-header-left">
          <button type="button" class="btn tablet-drawer-btn" data-action="toggle-tablet-drawer">
            ${ICONS.sidebar}
            <span>${esc(UI_COPY.nav.toggleSidebar)}</span>
          </button>
          ${
            state.pcSidebarCollapsed
              ? `<button type="button" class="btn pc-collapse-btn" data-action="toggle-pc-sidebar" title="${esc(UI_COPY.nav.expandSidebar)}">${ICONS.sidebar}</button>`
              : ""
          }
        </div>
      </div>
      <div class="empty-state">
        <div class="empty-hint">${esc(UI_COPY.session.selectHint)}</div>
        ${
          state.capabilities?.agents
            ? `<button type="button" class="btn btn-gold" style="margin-top:8px" data-action="open-create">${ICONS.plus}<span>${esc(UI_COPY.nav.newSession)}</span></button>`
            : ""
        }
      </div>
    `;
  }

  const stClass = `status-${esc(detail.status || "ready")}`;
  const isRunning = detail.status === "running";
  const willQueue = isRunning && detail.engine !== "antigravity";
  const draft = state.draftBySession.get(detail.id) || "";
  const agentsAllowed = Boolean(state.capabilities?.agents);
  const queuedItems = detail.queuedItems || [];

  let composerHtml = "";
  if (!agentsAllowed) {
    composerHtml = `<div class="readonly-bar">${esc(UI_COPY.session.agentsDisabledHint)}</div>`;
  } else if (!detail.canReply) {
    composerHtml = `<div class="readonly-bar">${esc(UI_COPY.session.readOnlyHint)}</div>`;
  } else {
    const placeholder = willQueue ? UI_COPY.session.queuePlaceholder : UI_COPY.session.inputPlaceholder;
    const btnText = state.sending
      ? UI_COPY.session.sending
      : willQueue
      ? UI_COPY.session.queueSend
      : UI_COPY.session.send;
    composerHtml = `
      ${
        queuedItems.length > 0
          ? `
            <div class="queue-banner">
              <span class="queue-banner-text">${esc(UI_COPY.session.queuedBadge)} ${queuedItems.length}: ${esc(queuedItems[0].prompt.slice(0, 56))}</span>
              <button type="button" class="btn btn-ghost" data-action="clear-queue">${esc(UI_COPY.session.clearQueue)}</button>
            </div>
          `
          : ""
      }
      <form id="composer-form" class="composer-card">
        <textarea
          id="composer-input"
          class="composer-textarea"
          rows="1"
          placeholder="${esc(placeholder)}"
        >${esc(draft)}</textarea>
        <button type="submit" class="btn btn-gold composer-send-btn" ${state.sending ? "disabled" : ""}>${esc(btnText)}</button>
      </form>
    `;
  }

  const permissionHtml = renderPermissionBannerMarkup(detail);

  return `
    <div class="detail-header" id="detail-header-region">
      <div class="detail-header-left">
        <button type="button" class="btn mobile-back-btn" data-action="back-list" aria-label="${esc(UI_COPY.nav.backToList)}">
          ${ICONS.back}
        </button>
        <button type="button" class="btn tablet-drawer-btn" data-action="toggle-tablet-drawer">
          ${ICONS.sidebar}
          <span>${esc(UI_COPY.nav.toggleSidebar)}</span>
        </button>
        ${
          state.pcSidebarCollapsed
            ? `<button type="button" class="btn btn-icon pc-collapse-btn" data-action="toggle-pc-sidebar" title="${esc(UI_COPY.nav.expandSidebar)}">${ICONS.sidebar}</button>`
            : ""
        }
        <div class="detail-heading-wrap">
          <h2 class="detail-title">${esc(detail.title || UI_COPY.session.untitled)}</h2>
          <div class="detail-sub">
            <span>${esc(engineLabel(detail.engine))}</span>
            <span class="status-pill ${stClass}">
              <span class="status-dot"></span>
              <span>${esc(statusLabel(detail.status))}</span>
            </span>
            ${detail.cwd ? `<span class="detail-sub-cwd" title="${esc(detail.cwd)}">${esc(shortPath(detail.cwd))}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="detail-header-actions">
        ${
          detail.canStop && agentsAllowed
            ? `
              <button type="button" class="btn btn-danger" data-action="stop-session" ${state.stopping ? "disabled" : ""}>
                ${ICONS.stop}
                <span>${esc(state.stopping ? UI_COPY.session.stopping : UI_COPY.session.stopShort)}</span>
              </button>
            `
            : ""
        }
        ${
          agentsAllowed
            ? `<button type="button" class="btn btn-icon mobile-only-btn" data-action="open-create" aria-label="${esc(UI_COPY.nav.newSession)}">${ICONS.plus}</button>`
            : ""
        }
      </div>
    </div>
    <div class="timeline-scroll" id="timeline-region">
      ${renderTimelineMarkup(detail)}
    </div>
    <button type="button" id="scroll-bottom-pill" class="scroll-bottom-btn" data-action="scroll-bottom" ${state.stickyBottom ? "hidden" : ""}>
      ${ICONS.arrowDown}
      <span>${esc(UI_COPY.nav.scrollToBottom)}</span>
    </button>
    <div id="permission-region">${permissionHtml}</div>
    <div class="composer-wrap" id="composer-region">
      ${composerHtml}
    </div>
  `;
}

function autoResizeComposer(el) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 148)}px`;
}

function scrollTimelineToBottom() {
  const tl = document.getElementById("timeline-region");
  if (!tl) return;
  tl.scrollTop = tl.scrollHeight;
  state.stickyBottom = true;
  const pill = document.getElementById("scroll-bottom-pill");
  if (pill) pill.hidden = true;
}

function bindTimelineScrollTracker() {
  const tl = document.getElementById("timeline-region");
  if (!tl || tl.dataset.scrollBound === "1") return;
  tl.dataset.scrollBound = "1";
  let lastTop = tl.scrollTop;
  tl.addEventListener(
    "scroll",
    () => {
      const dist = tl.scrollHeight - tl.scrollTop - tl.clientHeight;
      if (dist < STICKY_BOTTOM_THRESHOLD) {
        state.stickyBottom = true;
      } else if (tl.scrollTop < lastTop) {
        state.stickyBottom = false;
      }
      lastTop = tl.scrollTop;
      const pill = document.getElementById("scroll-bottom-pill");
      if (pill) pill.hidden = state.stickyBottom || dist < 120;
    },
    { passive: true }
  );
}

function patchLiveRegions() {
  const listEl = document.getElementById("session-list-region");
  const countEl = document.getElementById("session-count-region");
  const tabsEl = document.getElementById("engine-tabs-region");
  if (listEl) listEl.innerHTML = renderSessionListMarkup();
  if (countEl) countEl.textContent = `${getFilteredSessions().length}/${state.sessions.length}`;
  if (tabsEl) tabsEl.innerHTML = renderEngineTabsMarkup();

  const timelineEl = document.getElementById("timeline-region");
  const headerEl = document.getElementById("detail-header-region");
  if (timelineEl && state.activeDetail) {
    const prevTop = timelineEl.scrollTop;
    const wasSticky = state.stickyBottom;
    timelineEl.innerHTML = renderTimelineMarkup(state.activeDetail);
    if (wasSticky) {
      timelineEl.scrollTop = timelineEl.scrollHeight;
    } else {
      timelineEl.scrollTop = prevTop;
    }
  }
  const permEl = document.getElementById("permission-region");
  if (permEl && state.activeDetail) {
    permEl.innerHTML = renderPermissionBannerMarkup(state.activeDetail);
  }
  if (headerEl && state.activeDetail) {
    const tmp = document.createElement("div");
    tmp.innerHTML = renderDetailPaneMarkup();
    const nextHeader = tmp.querySelector("#detail-header-region");
    if (nextHeader) headerEl.innerHTML = nextHeader.innerHTML;
  }
}

function renderModalsMarkup() {
  if (state.showCreateModal) {
    const launchable = state.engines.filter((e) => e.available);
    const engineHints = state.engines.filter((e) => e.issue && e.nextStep);
    const issueLabels = UI_COPY.createModal.issueLabels || {};
    const hintsHtml = engineHints.length
      ? `
        <div class="field-group" style="margin-top:12px;">
          <label class="field-label">${esc(UI_COPY.createModal.engineHintsTitle || "Engine Setup Hints")}</label>
          <div style="display:flex;flex-direction:column;gap:6px;max-height:140px;overflow:auto;">
            ${engineHints
              .map(
                (e) => `
                  <div style="padding:8px 10px;border:1px solid var(--border);border-radius:6px;font-size:12px;line-height:1.45;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:2px;">
                      <strong>${esc(engineLabel(e.engine))}</strong>
                      <span class="status-pill">${esc(issueLabels[e.issue] || e.issue)}</span>
                    </div>
                    <div style="opacity:0.85;word-break:break-word;">${esc(e.nextStep)}</div>
                  </div>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card" data-stop-prop="1">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(UI_COPY.createModal.tag)} ]</span>
              <h3 class="modal-title">${esc(UI_COPY.createModal.title)}</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-icon" data-action="close-modals" aria-label="${esc(UI_COPY.createModal.cancel)}">${ICONS.close}</button>
          </div>
          <form id="create-session-form">
            <div class="modal-body">
              ${
                launchable.length === 0
                  ? `<div class="auth-error">${esc(UI_COPY.createModal.noEngineAvailable)}</div>${hintsHtml}`
                  : `
                    <div class="field-group">
                      <label class="field-label" for="create-engine">${esc(UI_COPY.createModal.engineLabel)}</label>
                      <select id="create-engine" class="field-select">
                        ${launchable
                          .map(
                            (e) =>
                              `<option value="${esc(e.engine)}" ${
                                e.engine === state.createEngine ? "selected" : ""
                              }>${esc(engineLabel(e.engine))}</option>`
                          )
                          .join("")}
                      </select>
                    </div>
                    ${hintsHtml}
                    <div class="field-group">
                      <div class="field-label-row">
                        <label class="field-label" for="create-cwd">${esc(UI_COPY.createModal.cwdLabel)}</label>
                        <button type="button" class="btn btn-ghost btn-compact" data-action="open-project-modal">${esc(UI_COPY.createModal.newProjectBtn || "+ New Project")}</button>
                      </div>
                      <select id="create-cwd" class="field-select">
                        ${(() => {
                          const opts = [];
                          const seenPaths = new Set();
                          for (const p of state.projects || []) {
                            if (!p?.path || seenPaths.has(p.path)) continue;
                            seenPaths.add(p.path);
                            opts.push({ value: p.path, label: `${p.name} · ${shortPath(p.path)}` });
                          }
                          for (const r of state.allowedRoots || []) {
                            if (!r || seenPaths.has(r)) continue;
                            seenPaths.add(r);
                            opts.push({ value: r, label: r });
                          }
                          return opts
                            .map(
                              (opt) =>
                                `<option value="${esc(opt.value)}" ${opt.value === state.createCwd ? "selected" : ""}>${esc(opt.label)}</option>`
                            )
                            .join("");
                        })()}
                      </select>
                    </div>
                    <div class="field-group">
                      <label class="field-label" for="create-prompt">${esc(UI_COPY.createModal.promptLabel)}</label>
                      <textarea
                        id="create-prompt"
                        class="field-textarea"
                        rows="4"
                        required
                        placeholder="${esc(UI_COPY.createModal.promptPlaceholder)}"
                      >${esc(state.createPrompt)}</textarea>
                    </div>
                  `
              }
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(UI_COPY.createModal.cancel)}</button>
              <button type="submit" class="btn btn-gold" ${
                launchable.length === 0 || state.creating ? "disabled" : ""
              }>${esc(state.creating ? UI_COPY.createModal.creating : UI_COPY.createModal.submit)}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (state.showProjectModal) {
    const pm = UI_COPY.projectModal || {};
    const parentCandidates = (state.allowedRoots || []).filter((r) => {
      const clean = String(r || "").replace(/[\\/]+$/, "");
      return clean && !/^[a-zA-Z]:$/.test(clean) && clean !== "/";
    });
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card" data-stop-prop="1">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(pm.tag || "NEW // PROJECT")} ]</span>
              <h3 class="modal-title">${esc(pm.title || "Create Project")}</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-icon" data-action="close-modals" aria-label="${esc(pm.cancel || "Cancel")}">${ICONS.close}</button>
          </div>
          <form id="create-project-form">
            <div class="modal-body">
              <div class="field-group">
                <label class="field-label" for="project-name-input">${esc(pm.nameLabel || "Project Name or Path")}</label>
                <input
                  id="project-name-input"
                  type="text"
                  class="field-input"
                  required
                  value="${esc(state.projectNameInput)}"
                  placeholder="${esc(pm.namePlaceholder || "my-new-app")}"
                />
              </div>
              ${
                parentCandidates.length > 0
                  ? `<div class="field-group">
                      <label class="field-label" for="project-parent-select">${esc(pm.parentLabel || "Parent Directory")}</label>
                      <select id="project-parent-select" class="field-select">
                        <option value="">${esc(pm.autoParentOpt || "Auto-select")}</option>
                        ${parentCandidates
                          .map(
                            (r) =>
                              `<option value="${esc(r)}" ${r === state.projectParentDir ? "selected" : ""}>${esc(r)}</option>`
                          )
                          .join("")}
                      </select>
                    </div>`
                  : ""
              }
              <label class="toggle-filter">
                <input type="checkbox" id="project-git-init" ${state.projectGitInit ? "checked" : ""} />
                <span>${esc(pm.gitInitLabel || "git init")}</span>
              </label>
              <div class="field-hint">${esc(pm.syncHint || "")}</div>
            </div>
            <div class="modal-foot">
              <button type="button" class="btn" data-action="close-modals">${esc(pm.cancel || "Cancel")}</button>
              <button type="submit" class="btn btn-gold" ${state.creatingProject ? "disabled" : ""}>${esc(
      state.creatingProject ? pm.creating || "Creating..." : pm.submit || "Create & Sync"
    )}</button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  if (state.showPermsModal) {
    const caps = state.capabilities || {};
    const rows = [
      [UI_COPY.permsModal.writes, caps.writes],
      [UI_COPY.permsModal.shell, caps.shell],
      [UI_COPY.permsModal.screenshot, caps.screenshot],
      [UI_COPY.permsModal.open, caps.open],
      [UI_COPY.permsModal.gui, caps.gui],
      [UI_COPY.permsModal.agents, caps.agents],
    ];
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card" data-stop-prop="1">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(UI_COPY.permsModal.tag)} ]</span>
              <h3 class="modal-title">${esc(UI_COPY.permsModal.title)}</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-icon" data-action="close-modals" aria-label="${esc(UI_COPY.permsModal.close)}">${ICONS.close}</button>
          </div>
          <div class="modal-body">
            <div>
              <div class="perm-row">
                <span>${esc(UI_COPY.lang.label)}</span>
                ${renderLangSegmented()}
              </div>
              ${rows
                .map(
                  ([label, on]) => `
                    <div class="perm-row">
                      <span>${esc(label)}</span>
                      <span class="perm-state ${on ? "is-on" : "is-off"}">${esc(
                    on ? UI_COPY.permsModal.enabled : UI_COPY.permsModal.disabled
                  )}</span>
                    </div>
                  `
                )
                .join("")}
            </div>
          </div>
          <div class="modal-foot">
            <button type="button" class="btn" data-action="close-modals">${esc(UI_COPY.permsModal.close)}</button>
          </div>
        </div>
      </div>
    `;
  }

  return "";
}

function renderToasts() {
  let stack = document.getElementById("toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "toast-stack";
    stack.className = "toast-stack";
    document.body.appendChild(stack);
  }
  stack.innerHTML = state.toasts
    .map((t) => `<div class="toast-item${t.isError ? " is-error" : ""}">${esc(t.message)}</div>`)
    .join("");
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;

  if (state.booting) {
    root.innerHTML = `<div class="auth-screen"><div class="empty-hint">${esc(UI_COPY.connection.connecting)}</div></div>`;
    return;
  }

  if (!state.authenticated) {
    const modeCode = state.theme === "dark" ? UI_COPY.brand.darkCode : UI_COPY.brand.lightCode;
    root.innerHTML = `
      <div class="auth-screen hg-stage">
        <form id="login-form" class="auth-panel">
          <div class="auth-panel-head hg-hatch">
            <span>[ ${esc(UI_COPY.auth.tag)} ]</span>
            <span>// ${esc(modeCode)}</span>
          </div>
          <div class="auth-panel-body">
            <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px;">
              <span class="brand-mark">${ICONS.terminal}</span>
              <span class="brand-title">${esc(UI_COPY.brand.name)} · ${esc(UI_COPY.brand.cockpitTitle)}</span>
            </div>
            <h1 class="auth-title">${esc(UI_COPY.auth.title)}</h1>
            <p class="auth-hint">${esc(UI_COPY.auth.hint)}</p>
            <input
              id="login-key-input"
              type="password"
              class="field-input"
              autocomplete="current-password"
              placeholder="${esc(UI_COPY.auth.placeholder)}"
              required
            />
            ${state.authError ? `<div class="auth-error">${esc(state.authError)}</div>` : ""}
            <div style="margin-top: 14px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
              ${renderLangSegmented()}
              <button type="button" class="btn btn-ghost" data-action="toggle-theme">
                ${state.theme === "dark" ? ICONS.sun : ICONS.moon}
                <span>${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}</span>
              </button>
            </div>
            <div style="margin-top: 14px; display: flex; justify-content: flex-end;">
              <button type="submit" class="btn btn-gold" style="width: 100%;" ${state.authSubmitting ? "disabled" : ""}>
                ${esc(state.authSubmitting ? UI_COPY.auth.submitting : UI_COPY.auth.submit)}
              </button>
            </div>
          </div>
        </form>
      </div>
    `;
    return;
  }

  const modeCode = state.theme === "dark" ? UI_COPY.brand.darkCode : UI_COPY.brand.lightCode;
  const filteredCount = getFilteredSessions().length;
  const bodyClasses = [
    "cockpit-body",
    state.mobileDetailOpen ? "mobile-detail-open" : "",
    state.tabletDrawerOpen ? "tablet-drawer-open" : "",
    state.pcSidebarCollapsed ? "pc-sidebar-collapsed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  root.innerHTML = `
    <div class="cockpit-shell${state.mobileDetailOpen ? " is-mobile-detail" : ""}">
      <header class="topbar">
        <div class="brand-group">
          <button
            type="button"
            class="btn btn-ghost btn-icon pc-collapse-btn"
            data-action="toggle-pc-sidebar"
            title="${esc(state.pcSidebarCollapsed ? UI_COPY.nav.expandSidebar : UI_COPY.nav.collapseSidebar)}"
          >${ICONS.sidebar}</button>
          <span class="brand-mark">${ICONS.terminal}</span>
          <span class="brand-title">${esc(UI_COPY.brand.name)} · ${esc(UI_COPY.brand.cockpitTitle)}</span>
          <span class="brand-code">// LocalMCP · ${esc(modeCode)}</span>
          ${state.serverName ? `<span class="server-name">· ${esc(state.serverName)}</span>` : ""}
        </div>
        <div class="topbar-actions">
          ${
            state.capabilities?.agents
              ? `<button type="button" class="btn btn-gold" data-action="open-create">
                  ${ICONS.plus}
                  <span class="btn-label-desktop">${esc(UI_COPY.nav.newSession)}</span>
                  <span class="mobile-only-btn">${esc(UI_COPY.nav.newSessionShort)}</span>
                </button>`
              : ""
          }
          <button type="button" class="btn btn-icon-mobile" data-action="open-perms" title="${esc(UI_COPY.nav.permissions)}" aria-label="${esc(UI_COPY.nav.permissions)}">
            ${ICONS.shield}
            <span class="btn-label-desktop">${esc(UI_COPY.nav.permissions)}</span>
          </button>
          <button type="button" class="btn btn-icon-mobile" data-action="toggle-theme" title="${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}" aria-label="${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}">
            ${state.theme === "dark" ? ICONS.sun : ICONS.moon}
            <span class="btn-label-desktop">${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}</span>
          </button>
          ${
            state.connectionMode !== "local"
              ? `<button type="button" class="btn btn-ghost btn-icon-mobile" data-action="logout" title="${esc(UI_COPY.auth.logout)}" aria-label="${esc(UI_COPY.auth.logout)}">
                  ${ICONS.logout}
                  <span class="btn-label-desktop">${esc(UI_COPY.auth.logout)}</span>
                </button>`
              : ""
          }
        </div>
      </header>

      <div class="${bodyClasses}">
        <div class="drawer-backdrop" data-action="close-tablet-drawer"></div>
        <aside class="session-pane">
          <div class="pane-kicker hg-hatch">
            <span>[ ${esc(UI_COPY.nav.sessionsTag)} ]</span>
            <span id="session-count-region">${filteredCount}/${state.sessions.length}</span>
          </div>
          <div class="filter-bar">
            <div class="search-box">
              <span class="search-icon">${ICONS.search}</span>
              <input
                type="search"
                id="session-search-input"
                class="search-input"
                value="${esc(state.searchQuery)}"
                placeholder="${esc(UI_COPY.nav.searchPlaceholder)}"
                autocomplete="off"
              />
              <button
                type="button"
                id="session-search-clear"
                class="search-clear"
                data-action="clear-search"
                aria-label="${esc(UI_COPY.nav.clearSearch)}"
                ${state.searchQuery ? "" : "hidden"}
              >${ICONS.close}</button>
            </div>
            <div class="engine-tabs" id="engine-tabs-region" role="tablist">
              ${renderEngineTabsMarkup()}
            </div>
            <div class="filter-subrow">
              <label class="toggle-filter">
                <input type="checkbox" id="running-only-toggle" ${state.runningOnly ? "checked" : ""} />
                <span>${esc(UI_COPY.nav.runningOnly)}</span>
              </label>
              <div class="project-filter-group">
                ${
                  (state.projects || []).length > 0
                    ? `<select id="project-filter-select" class="project-filter-select" aria-label="${esc(UI_COPY.session.projectFilterLabel || "Project")}">
                        <option value="all">${esc(UI_COPY.session.allProjects || "All Projects")}</option>
                        ${(state.projects || [])
                          .map(
                            (p) =>
                              `<option value="${esc(p.path)}" ${
                                state.projectFilter === p.path ? "selected" : ""
                              }>${esc(p.name)}${p.sessionCount ? ` (${p.sessionCount})` : ""}</option>`
                          )
                          .join("")}
                      </select>`
                    : ""
                }
                ${
                  state.capabilities?.agents
                    ? `<button type="button" class="btn btn-ghost btn-icon project-add-btn" data-action="open-project-modal" title="${esc(
                        UI_COPY.projectModal?.title || "Create Project"
                      )}" aria-label="${esc(UI_COPY.projectModal?.button || "New Project")}">${ICONS.plus}</button>`
                    : ""
                }
              </div>
            </div>
          </div>
          <div class="session-list" id="session-list-region">
            ${renderSessionListMarkup()}
          </div>
        </aside>

        <main class="detail-pane hg-stage" id="detail-pane-region">
          ${renderDetailPaneMarkup()}
        </main>
      </div>
    </div>
    ${renderModalsMarkup()}
  `;

  bindTimelineScrollTracker();
  if (state.stickyBottom) {
    scrollTimelineToBottom();
  }
  const composerEl = document.getElementById("composer-input");
  if (composerEl) autoResizeComposer(composerEl);
  renderToasts();
}

// Event delegation
document.addEventListener("click", async (e) => {
  const stopProp = e.target.closest("[data-stop-prop]");
  const actionEl = e.target.closest("[data-action]");
  if (!actionEl) return;
  if (
    stopProp &&
    actionEl.dataset.action === "close-modals" &&
    actionEl !== e.target &&
    !actionEl.closest(".modal-head, .modal-foot")
  ) {
    return;
  }

  const action = actionEl.dataset.action;

  if (action === "toggle-theme") {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    render();
    return;
  }

  if (action === "set-lang") {
    const next = actionEl.dataset.lang || "auto";
    state.langPref = next;
    localStorage.setItem("lmcp_ui_lang", next);
    syncLanguage();
    render();
    return;
  }

  if (action === "toggle-pc-sidebar") {
    state.pcSidebarCollapsed = !state.pcSidebarCollapsed;
    render();
    return;
  }

  if (action === "toggle-tablet-drawer") {
    state.tabletDrawerOpen = !state.tabletDrawerOpen;
    render();
    return;
  }

  if (action === "close-tablet-drawer") {
    state.tabletDrawerOpen = false;
    render();
    return;
  }

  if (action === "clear-search") {
    state.searchQuery = "";
    render();
    return;
  }

  if (action === "scroll-bottom") {
    scrollTimelineToBottom();
    return;
  }

  if (action === "copy-raw") {
    const raw = actionEl.dataset.copy || "";
    const ok = await copyPlainText(raw);
    if (ok) pushToast(UI_COPY.session.copiedText);
    return;
  }

  if (action === "logout") {
    await apiFetch("/api/ui/logout", { method: "POST" });
    stopSse();
    state.authenticated = false;
    state.activeDetail = null;
    render();
    return;
  }

  if (action === "filter-engine") {
    state.engineFilter = actionEl.dataset.engine || "all";
    patchLiveRegions();
    render();
    return;
  }

  if (action === "select-session") {
    const id = actionEl.dataset.id || "";
    if (!id) return;
    state.selectedId = id;
    state.stickyBottom = true;
    state.tabletDrawerOpen = false;
    if (isPhoneViewport() && !state.mobileDetailOpen) {
      state.mobileDetailOpen = true;
      try {
        window.history.pushState({ lmcpDetail: id }, "");
      } catch {}
    } else {
      state.mobileDetailOpen = true;
    }
    const summaryMatch = state.sessions.find((s) => s.id === id);
    if (summaryMatch && (!state.activeDetail || state.activeDetail.id !== id)) {
      state.activeDetail = { ...summaryMatch, timeline: [] };
      render();
    }
    await fetchSessionDetail(id);
    render();
    return;
  }

  if (action === "back-list") {
    state.mobileDetailOpen = false;
    if (window.history.state?.lmcpDetail) {
      try { window.history.back(); } catch {}
    }
    render();
    return;
  }

  if (action === "toggle-process") {
    const key = actionEl.dataset.key || "";
    const wrap = actionEl.closest(".process-group");
    const currentlyOpen = wrap ? wrap.classList.contains("is-open") : false;
    state.userToggledGroups.set(key, !currentlyOpen);
    patchLiveRegions();
    return;
  }

  if (action === "toggle-step") {
    const key = actionEl.dataset.key || "";
    if (state.expandedStepDetails.has(key)) state.expandedStepDetails.delete(key);
    else state.expandedStepDetails.add(key);
    patchLiveRegions();
    return;
  }

  if (action === "stop-session" && state.activeDetail) {
    state.stopping = true;
    render();
    const res = await apiFetch("/api/ui/sessions/stop", {
      method: "POST",
      body: JSON.stringify({ id: state.activeDetail.id }),
    });
    state.stopping = false;
    if (res.ok) {
      pushToast(UI_COPY.session.stoppedToast);
      await loadCockpitData();
    } else {
      pushToast(res.data?.error || UI_COPY.session.stopFailed, true);
    }
    render();
    return;
  }

  if (action === "clear-queue" && state.activeDetail) {
    await apiFetch("/api/ui/sessions/clear-queue", {
      method: "POST",
      body: JSON.stringify({ id: state.activeDetail.id }),
    });
    await loadCockpitData();
    render();
    return;
  }

  if (action === "acp-permission") {
    const res = await apiFetch("/api/ui/sessions/permission", {
      method: "POST",
      body: JSON.stringify({
        id: btn.dataset.sessionId || state.activeDetail?.id || "",
        taskId: btn.dataset.taskId || "",
        requestId: btn.dataset.requestId || "",
        optionId: btn.dataset.optionId || "",
        cancelled: btn.dataset.cancelled === "1",
      }),
    });
    if (!res.ok) {
      pushToast(res.data?.error || UI_COPY.session.permissionFailed || "Permission failed", true);
    }
    await loadCockpitData();
    render();
    return;
  }

  if (action === "open-create") {
    state.showCreateModal = true;
    state.showProjectModal = false;
    state.showPermsModal = false;
    state.tabletDrawerOpen = false;
    render();
    return;
  }

  if (action === "open-project-modal") {
    state.showProjectModal = true;
    state.showCreateModal = false;
    state.showPermsModal = false;
    state.tabletDrawerOpen = false;
    render();
    return;
  }

  if (action === "open-perms") {
    state.showPermsModal = true;
    state.showCreateModal = false;
    state.showProjectModal = false;
    render();
    return;
  }

  if (action === "close-modals") {
    state.showCreateModal = false;
    state.showProjectModal = false;
    state.showPermsModal = false;
    render();
  }
});

document.addEventListener("change", async (e) => {
  if (e.target.id === "running-only-toggle") {
    state.runningOnly = Boolean(e.target.checked);
    await loadCockpitData();
    render();
  } else if (e.target.id === "project-filter-select") {
    state.projectFilter = e.target.value || "all";
    render();
  } else if (e.target.id === "create-engine") {
    state.createEngine = e.target.value;
  } else if (e.target.id === "create-cwd") {
    state.createCwd = e.target.value;
  } else if (e.target.id === "project-parent-select") {
    state.projectParentDir = e.target.value;
  } else if (e.target.id === "project-git-init") {
    state.projectGitInit = Boolean(e.target.checked);
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "composer-input" && state.activeDetail) {
    state.draftBySession.set(state.activeDetail.id, e.target.value);
    autoResizeComposer(e.target);
  } else if (e.target.id === "create-prompt") {
    state.createPrompt = e.target.value;
  } else if (e.target.id === "project-name-input") {
    state.projectNameInput = e.target.value;
  } else if (e.target.id === "session-search-input") {
    state.searchQuery = e.target.value;
    const clearBtn = document.getElementById("session-search-clear");
    if (clearBtn) clearBtn.hidden = !state.searchQuery;
    const listEl = document.getElementById("session-list-region");
    const countEl = document.getElementById("session-count-region");
    if (listEl) listEl.innerHTML = renderSessionListMarkup();
    if (countEl) countEl.textContent = `${getFilteredSessions().length}/${state.sessions.length}`;
  }
});

// Prevent Safari full-page jump when tapping composer on Phone
document.addEventListener("mousedown", (e) => {
  if (
    isPhoneViewport() &&
    e.button === 0 &&
    e.target instanceof HTMLTextAreaElement &&
    e.target.id === "composer-input" &&
    document.activeElement !== e.target
  ) {
    e.preventDefault();
    e.target.focus({ preventScroll: true });
  }
});

document.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (
    e.target.id === "composer-input" &&
    e.key === "Enter" &&
    !e.shiftKey &&
    !isPhoneViewport() &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  ) {
    e.preventDefault();
    const form = document.getElementById("composer-form");
    form?.requestSubmit();
  } else if (e.key === "Escape") {
    if (state.showCreateModal || state.showProjectModal || state.showPermsModal) {
      state.showCreateModal = false;
      state.showProjectModal = false;
      state.showPermsModal = false;
      render();
    } else if (state.tabletDrawerOpen) {
      state.tabletDrawerOpen = false;
      render();
    }
  }
});

document.addEventListener("submit", async (e) => {
  if (e.target.id === "login-form") {
    e.preventDefault();
    const input = document.getElementById("login-key-input");
    const key = String(input?.value || "").trim();
    if (!key) return;
    state.authSubmitting = true;
    state.authError = "";
    render();
    const res = await apiFetch("/api/ui/login", {
      method: "POST",
      body: JSON.stringify({ key }),
    });
    state.authSubmitting = false;
    if (!res.ok) {
      state.authError = res.data?.error || UI_COPY.auth.invalidKey;
      render();
      return;
    }
    state.authenticated = true;
    await loadCockpitData({ initial: true });
    render();
    startSse();
    return;
  }

  if (e.target.id === "composer-form" && state.activeDetail) {
    e.preventDefault();
    const sid = state.activeDetail.id;
    const prompt = String(state.draftBySession.get(sid) || "").trim();
    if (!prompt || state.sending) return;
    state.sending = true;
    state.stickyBottom = true;
    render();
    const res = await apiFetch("/api/ui/sessions/send", {
      method: "POST",
      body: JSON.stringify({ id: sid, prompt }),
    });
    state.sending = false;
    if (res.ok) {
      state.draftBySession.set(sid, "");
      await loadCockpitData({ targetId: sid });
    } else {
      pushToast(res.data?.error || UI_COPY.session.sendFailed, true);
    }
    render();
    return;
  }

  if (e.target.id === "create-project-form") {
    e.preventDefault();
    const projectVal = String(state.projectNameInput || "").trim();
    if (!projectVal || state.creatingProject) return;
    state.creatingProject = true;
    render();
    const res = await apiFetch("/api/ui/projects/create", {
      method: "POST",
      body: JSON.stringify({
        project: projectVal,
        parent_dir: state.projectParentDir || "",
        git_init: Boolean(state.projectGitInit),
      }),
    });
    state.creatingProject = false;
    if (res.ok) {
      const createdPath = res.data?.project?.path || "";
      const createdName = res.data?.project?.name || projectVal;
      const syncedCount = Array.isArray(res.data?.registeredEngines) ? res.data.registeredEngines.length : 0;
      state.showProjectModal = false;
      state.projectNameInput = "";
      if (createdPath) {
        state.projectFilter = createdPath;
        state.createCwd = createdPath;
      }
      const pm = UI_COPY.projectModal || {};
      const msg = String(pm.createdToast || "Project ready: {name} ({n} tools synced)")
        .replace(/\{name\}/g, createdName)
        .replace(/\{n\}/g, String(syncedCount));
      pushToast(msg);
      await loadCockpitData({ targetId: state.selectedId });
    } else {
      pushToast(res.data?.error || UI_COPY.projectModal?.createFailed || "Failed to create project", true);
    }
    render();
    return;
  }

  if (e.target.id === "create-session-form") {
    e.preventDefault();
    const prompt = String(state.createPrompt || "").trim();
    if (!prompt || state.creating) return;
    state.creating = true;
    render();
    const res = await apiFetch("/api/ui/sessions/create", {
      method: "POST",
      body: JSON.stringify({
        engine: state.createEngine,
        cwd: state.createCwd,
        newSession: true,
        prompt,
      }),
    });
    state.creating = false;
    if (res.ok) {
      state.showCreateModal = false;
      state.createPrompt = "";
      if (res.data?.sessionKey) {
        state.selectedId = res.data.sessionKey;
        state.stickyBottom = true;
        state.mobileDetailOpen = true;
        state.tabletDrawerOpen = false;
      }
      await loadCockpitData({ targetId: state.selectedId });
    } else {
      pushToast(res.data?.error || UI_COPY.session.createFailed, true);
    }
    render();
  }
});

void bootstrap();
