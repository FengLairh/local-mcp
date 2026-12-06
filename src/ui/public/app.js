import { UI_COPY } from "/ui/copy.js";

const ICONS = {
  terminal: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>`,
  plus: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
  sun: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"></path></svg>`,
  moon: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>`,
  back: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"></polyline></svg>`,
  stop: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="1"></rect></svg>`,
  shield: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
  close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
};

const state = {
  booting: true,
  authenticated: false,
  authError: "",
  authSubmitting: false,
  theme: localStorage.getItem("lmcp_ui_theme") || "dark",
  serverName: "",
  connectionMode: "tunnel",
  allowedRoots: [],
  capabilities: {},
  engines: [],
  sessions: [],
  engineFilter: "all",
  runningOnly: false,
  selectedId: "",
  mobileDetailOpen: false,
  activeDetail: null,
  expandedToolGroups: new Set(),
  draftBySession: new Map(),
  sending: false,
  stopping: false,
  showCreateModal: false,
  creating: false,
  createEngine: "",
  createCwd: "",
  createPrompt: "",
  showPermsModal: false,
  toasts: [],
};

let sseSource = null;
let refreshInFlight = false;

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function applyTheme(theme) {
  state.theme = theme === "light" ? "light" : "dark";
  localStorage.setItem("lmcp_ui_theme", state.theme);
  document.documentElement.classList.toggle("dark", state.theme === "dark");
}

function pushToast(message, isError = false) {
  const id = `${Date.now()}-${Math.random()}`;
  state.toasts.push({ id, message, isError });
  renderToasts();
  setTimeout(() => {
    state.toasts = state.toasts.filter((t) => t.id !== id);
    renderToasts();
  }, 2400);
}

function formatRelativeTime(iso) {
  if (!iso) return "";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 45) return "刚刚";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const d = new Date(iso);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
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

async function bootstrap() {
  applyTheme(state.theme);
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

async function loadCockpitData({ initial = false } = {}) {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    const params = new URLSearchParams();
    if (state.engineFilter && state.engineFilter !== "all") params.set("engine", state.engineFilter);
    if (state.runningOnly) params.set("running", "1");
    const boot = await apiFetch(`/api/ui/bootstrap?${params.toString()}`);
    if (!boot.ok) return;

    state.serverName = boot.data.serverName || "";
    state.connectionMode = boot.data.connectionMode || "tunnel";
    state.allowedRoots = boot.data.allowedRoots || [];
    state.capabilities = boot.data.capabilities || {};
    state.engines = boot.data.engines || [];
    state.sessions = boot.data.sessions || [];

    if (!state.createCwd && state.allowedRoots.length > 0) {
      state.createCwd = state.allowedRoots[0];
    }
    if (!state.createEngine) {
      const avail = state.engines.find((e) => e.available);
      state.createEngine = avail ? avail.engine : "codex";
    }

    if (initial && !state.selectedId && state.sessions.length > 0 && window.innerWidth >= 860) {
      state.selectedId = state.sessions[0].id;
    }

    if (state.selectedId) {
      const detail = await apiFetch(`/api/ui/sessions?detail=${encodeURIComponent(state.selectedId)}`);
      if (detail.ok && detail.data.session) {
        state.activeDetail = detail.data.session;
      } else if (!state.sessions.some((s) => s.id === state.selectedId)) {
        state.activeDetail = null;
      }
    }
  } finally {
    refreshInFlight = false;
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
    sseSource.onerror = () => {
      // Browser EventSource reconnects automatically
    };
  } catch {}
}

function stopSse() {
  if (sseSource) {
    try { sseSource.close(); } catch {}
    sseSource = null;
  }
}

function isTouchMobile() {
  return window.innerWidth < 860 || ("ontouchstart" in window && navigator.maxTouchPoints > 0);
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
  return state.sessions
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

function renderTimelineMarkup(detail) {
  const items = Array.isArray(detail.timeline) ? detail.timeline : [];
  if (items.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-hint">${esc(detail.preview || statusLabel(detail.status))}</div>
      </div>
    `;
  }
  return `
    <div class="timeline-inner">
      ${items
        .map((item, idx) => {
          if (item.kind === "tool_group") {
            const gKey = `${detail.id}:${idx}`;
            const open = state.expandedToolGroups.has(gKey);
            return `
              <div class="tool-group">
                <button type="button" class="tool-group-toggle" data-action="toggle-tools" data-key="${esc(gKey)}">
                  <span>${esc(UI_COPY.session.foldedToolsPrefix)}${item.count}${esc(UI_COPY.session.foldedToolsSuffix)}</span>
                  <span>${esc(open ? UI_COPY.session.collapseSteps : UI_COPY.session.expandSteps)}</span>
                </button>
                ${
                  open
                    ? `<div class="tool-steps-list">${item.tools
                        .map((t) => `<div>· ${esc(t.name)}</div>`)
                        .join("")}</div>`
                    : ""
                }
              </div>
            `;
          }
          const isUser = item.kind === "user";
          const roleText = isUser ? UI_COPY.session.roleUser : UI_COPY.session.roleAssistant;
          return `
            <article class="turn-block${isUser ? " is-user" : ""}">
              <div class="turn-meta">
                <span class="turn-role">${esc(roleText)}</span>
                <span>${esc(formatRelativeTime(item.time))}</span>
              </div>
              <div class="turn-text">${esc(item.text)}</div>
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderDetailPaneMarkup() {
  const detail = state.activeDetail;
  if (!detail) {
    return `
      <div class="empty-state">
        <div class="empty-hint">${esc(UI_COPY.session.selectHint)}</div>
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
              <span>${esc(UI_COPY.session.queuedBadge)} ${queuedItems.length}：${esc(queuedItems[0].prompt.slice(0, 48))}</span>
              <button type="button" class="btn btn-ghost" data-action="clear-queue">${esc(UI_COPY.session.clearQueue)}</button>
            </div>
          `
          : ""
      }
      <form id="composer-form" class="composer-inner">
        <textarea
          id="composer-input"
          class="field-textarea composer-textarea"
          rows="2"
          placeholder="${esc(placeholder)}"
        >${esc(draft)}</textarea>
        <button type="submit" class="btn btn-gold" ${state.sending ? "disabled" : ""}>${esc(btnText)}</button>
      </form>
    `;
  }

  return `
    <div class="detail-header" id="detail-header-region">
      <button type="button" class="btn mobile-back-btn" data-action="back-list">
        ${ICONS.back}
        <span>${esc(UI_COPY.nav.backToList)}</span>
      </button>
      <div class="detail-heading-wrap">
        <h2 class="detail-title">${esc(detail.title || UI_COPY.session.untitled)}</h2>
        <div class="detail-sub">
          <span>${esc(engineLabel(detail.engine))}</span>
          <span class="status-pill ${stClass}">
            <span class="status-dot"></span>
            <span>${esc(statusLabel(detail.status))}</span>
          </span>
          ${detail.cwd ? `<span class="detail-sub-cwd" title="${esc(detail.cwd)}">${esc(detail.cwd)}</span>` : ""}
        </div>
      </div>
      ${
        detail.canStop && agentsAllowed
          ? `
            <button type="button" class="btn btn-danger" data-action="stop-session" ${state.stopping ? "disabled" : ""}>
              ${ICONS.stop}
              <span>${esc(state.stopping ? UI_COPY.session.stopping : UI_COPY.session.stop)}</span>
            </button>
          `
          : ""
      }
    </div>
    <div class="timeline-scroll" id="timeline-region">
      ${renderTimelineMarkup(detail)}
    </div>
    <div class="composer-wrap" id="composer-region">
      ${composerHtml}
    </div>
  `;
}

function patchLiveRegions() {
  const listEl = document.getElementById("session-list-region");
  const countEl = document.getElementById("session-count-region");
  if (listEl) listEl.innerHTML = renderSessionListMarkup();
  if (countEl) countEl.textContent = `${state.sessions.length} ACTIVE`;

  const timelineEl = document.getElementById("timeline-region");
  const headerEl = document.getElementById("detail-header-region");
  if (timelineEl && state.activeDetail) {
    const nearBottom = timelineEl.scrollHeight - timelineEl.scrollTop - timelineEl.clientHeight < 64;
    timelineEl.innerHTML = renderTimelineMarkup(state.activeDetail);
    if (nearBottom) timelineEl.scrollTop = timelineEl.scrollHeight;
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
    return `
      <div class="modal-backdrop" data-action="close-modals">
        <div class="modal-card" data-stop-prop="1">
          <div class="modal-head hg-hatch">
            <div class="modal-head-left">
              <span class="modal-tag">[ ${esc(UI_COPY.createModal.tag)} ]</span>
              <h3 class="modal-title">${esc(UI_COPY.createModal.title)}</h3>
            </div>
            <button type="button" class="btn btn-ghost" data-action="close-modals" aria-label="${esc(UI_COPY.createModal.cancel)}">${ICONS.close}</button>
          </div>
          <form id="create-session-form">
            <div class="modal-body">
              ${
                launchable.length === 0
                  ? `<div class="auth-error">${esc(UI_COPY.createModal.noEngineAvailable)}</div>`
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
                    <div class="field-group">
                      <label class="field-label" for="create-cwd">${esc(UI_COPY.createModal.cwdLabel)}</label>
                      <select id="create-cwd" class="field-select">
                        ${state.allowedRoots
                          .map(
                            (r) =>
                              `<option value="${esc(r)}" ${r === state.createCwd ? "selected" : ""}>${esc(r)}</option>`
                          )
                          .join("")}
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
            <button type="button" class="btn btn-ghost" data-action="close-modals" aria-label="${esc(UI_COPY.permsModal.close)}">${ICONS.close}</button>
          </div>
          <div class="modal-body">
            <div>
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
            <div style="margin-top: 18px; display: flex; justify-content: space-between; align-items: center; gap: 10px;">
              <button type="button" class="btn btn-ghost" data-action="toggle-theme">
                ${state.theme === "dark" ? ICONS.sun : ICONS.moon}
                <span>${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}</span>
              </button>
              <button type="submit" class="btn btn-gold" ${state.authSubmitting ? "disabled" : ""}>
                ${esc(state.authSubmitting ? UI_COPY.auth.submitting : UI_COPY.auth.submit)}
              </button>
            </div>
          </div>
        </form>
      </div>
    `;
    return;
  }

  const engineTabs = ["all", "antigravity", "codex", "claude", "dsh", "opencode"];
  const modeCode = state.theme === "dark" ? UI_COPY.brand.darkCode : UI_COPY.brand.lightCode;

  root.innerHTML = `
    <div class="cockpit-shell">
      <header class="topbar">
        <div class="brand-group">
          <span class="brand-mark">${ICONS.terminal}</span>
          <span class="brand-title">${esc(UI_COPY.brand.name)} · ${esc(UI_COPY.brand.cockpitTitle)}</span>
          <span class="brand-code">// LocalMCP · ${esc(modeCode)}</span>
          ${state.serverName ? `<span class="server-name">· ${esc(state.serverName)}</span>` : ""}
        </div>
        <div class="topbar-actions">
          ${
            state.capabilities?.agents
              ? `<button type="button" class="btn btn-gold" data-action="open-create">${ICONS.plus}<span>${esc(UI_COPY.nav.newSession)}</span></button>`
              : ""
          }
          <button type="button" class="btn" data-action="open-perms">${ICONS.shield}<span>${esc(UI_COPY.nav.permissions)}</span></button>
          <button type="button" class="btn" data-action="toggle-theme" aria-label="切换主题">
            ${state.theme === "dark" ? ICONS.sun : ICONS.moon}
            <span>${esc(state.theme === "dark" ? UI_COPY.brand.themeLight : UI_COPY.brand.themeDark)}</span>
          </button>
          ${
            state.connectionMode !== "local"
              ? `<button type="button" class="btn btn-ghost" data-action="logout">${esc(UI_COPY.auth.logout)}</button>`
              : ""
          }
        </div>
      </header>

      <div class="cockpit-body${state.mobileDetailOpen ? " mobile-detail-open" : ""}">
        <aside class="session-pane">
          <div class="pane-kicker hg-hatch">
            <span>[ ${esc(UI_COPY.nav.sessionsTag)} ]</span>
            <span id="session-count-region">${state.sessions.length} ACTIVE</span>
          </div>
          <div class="filter-bar">
            <div class="engine-tabs" role="tablist">
              ${engineTabs
                .map(
                  (eng) => `
                    <button
                      type="button"
                      role="tab"
                      class="tab-chip${state.engineFilter === eng ? " is-active" : ""}"
                      data-action="filter-engine"
                      data-engine="${esc(eng)}"
                    >${esc(engineLabel(eng))}</button>
                  `
                )
                .join("")}
            </div>
            <div class="filter-subrow">
              <label class="toggle-filter">
                <input type="checkbox" id="running-only-toggle" ${state.runningOnly ? "checked" : ""} />
                <span>${esc(UI_COPY.nav.runningOnly)}</span>
              </label>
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

  const tl = document.getElementById("timeline-region");
  if (tl) tl.scrollTop = tl.scrollHeight;
  renderToasts();
}

// Event delegation
document.addEventListener("click", async (e) => {
  const stopProp = e.target.closest("[data-stop-prop]");
  const actionEl = e.target.closest("[data-action]");
  if (!actionEl) return;
  if (stopProp && actionEl.dataset.action === "close-modals" && actionEl !== e.target && !actionEl.closest(".modal-head, .modal-foot")) {
    return;
  }

  const action = actionEl.dataset.action;

  if (action === "toggle-theme") {
    applyTheme(state.theme === "dark" ? "light" : "dark");
    render();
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
    await loadCockpitData();
    render();
    return;
  }

  if (action === "select-session") {
    const id = actionEl.dataset.id || "";
    state.selectedId = id;
    state.mobileDetailOpen = true;
    await loadCockpitData();
    render();
    return;
  }

  if (action === "back-list") {
    state.mobileDetailOpen = false;
    render();
    return;
  }

  if (action === "toggle-tools") {
    const key = actionEl.dataset.key || "";
    if (state.expandedToolGroups.has(key)) state.expandedToolGroups.delete(key);
    else state.expandedToolGroups.add(key);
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
      pushToast(res.data?.error || "停止失败", true);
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

  if (action === "open-create") {
    state.showCreateModal = true;
    state.showPermsModal = false;
    render();
    return;
  }

  if (action === "open-perms") {
    state.showPermsModal = true;
    state.showCreateModal = false;
    render();
    return;
  }

  if (action === "close-modals") {
    state.showCreateModal = false;
    state.showPermsModal = false;
    render();
  }
});

document.addEventListener("change", async (e) => {
  if (e.target.id === "running-only-toggle") {
    state.runningOnly = Boolean(e.target.checked);
    await loadCockpitData();
    render();
  } else if (e.target.id === "create-engine") {
    state.createEngine = e.target.value;
  } else if (e.target.id === "create-cwd") {
    state.createCwd = e.target.value;
  }
});

document.addEventListener("input", (e) => {
  if (e.target.id === "composer-input" && state.activeDetail) {
    state.draftBySession.set(state.activeDetail.id, e.target.value);
  } else if (e.target.id === "create-prompt") {
    state.createPrompt = e.target.value;
  }
});

document.addEventListener("keydown", (e) => {
  if (e.target.id === "composer-input" && e.key === "Enter" && !e.shiftKey && !isTouchMobile()) {
    e.preventDefault();
    const form = document.getElementById("composer-form");
    form?.requestSubmit();
  } else if (e.key === "Escape" && (state.showCreateModal || state.showPermsModal)) {
    state.showCreateModal = false;
    state.showPermsModal = false;
    render();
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
    render();
    const res = await apiFetch("/api/ui/sessions/send", {
      method: "POST",
      body: JSON.stringify({ id: sid, prompt }),
    });
    state.sending = false;
    if (res.ok) {
      state.draftBySession.set(sid, "");
      await loadCockpitData();
    } else {
      pushToast(res.data?.error || "发送失败", true);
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
        prompt,
      }),
    });
    state.creating = false;
    if (res.ok) {
      state.showCreateModal = false;
      state.createPrompt = "";
      if (res.data?.sessionKey) {
        state.selectedId = res.data.sessionKey;
        state.mobileDetailOpen = true;
      }
      await loadCockpitData();
    } else {
      pushToast(res.data?.error || "创建失败", true);
    }
    render();
  }
});

void bootstrap();
