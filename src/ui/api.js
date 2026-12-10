import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sendJson } from "../core/protocol.js";
import { getUiCopy } from "./copy.js";
import { renderQrSvg } from "./qr.js";
import { createSessionController } from "./sessions.js";

const UI_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(UI_DIR, "public");
const COOKIE_NAME = "lmcp_ui_sess";
const COOKIE_TTL_SECONDS = 7 * 24 * 3600;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;

function safeEqualStr(a, b) {
  const left = Buffer.from(String(a ?? ""), "utf8");
  const right = Buffer.from(String(b ?? ""), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function parseCookies(header) {
  const out = {};
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

async function readJsonBody(req, maxBytes = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new RangeError("Request payload too large.");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

function clientIp(req) {
  const fwd = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || String(req.socket?.remoteAddress || "unknown");
}

function isSecureRequest(req, config) {
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "https") return true;
  if (String(config.state.publicMcpUrl || "").startsWith("https://")) return true;
  return false;
}

const SECURITY_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-cache",
};

export function createUiRouter({ config, auth, audit, agentHub, homeDir }) {
  const bootSalt = randomBytes(24).toString("hex");
  const loginFailures = new Map();
  const sseClients = new Map();
  const sessionCtl = createSessionController({ config, agentHub, homeDir });
  const copyModuleSource = readFileSync(path.join(UI_DIR, "copy.js"));

  function revokeStaleSseClients() {
    if (sseClients.size === 0) return;
    if (config.state.connectionMode === "local") return;
    const activeSecret = String(config.state.secretKey || "");
    for (const [clientRes, meta] of sseClients.entries()) {
      if (meta.secretKey !== activeSecret) {
        sseClients.delete(clientRes);
        try {
          clientRes.write(`data: ${JSON.stringify({ type: "auth_revoked", time: new Date().toISOString() })}\n\n`);
        } catch {}
        try {
          clientRes.end();
        } catch {}
      }
    }
  }

  config?.onSecretRotated?.(() => revokeStaleSseClients());

  function requestCopy(req) {
    const acceptLang = String(req.headers["accept-language"] || "").split(",")[0].trim();
    return getUiCopy(config.state.uiLanguage || "auto", acceptLang);
  }

  function signSessionToken(expiresAtMs) {
    const payload = String(expiresAtMs);
    const sig = createHmac("sha256", `${bootSalt}:${config.state.secretKey}`)
      .update(payload)
      .digest("base64url");
    return `${payload}.${sig}`;
  }

  function verifySessionCookie(req) {
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[COOKIE_NAME];
    if (!raw || !raw.includes(".")) return false;
    const [expStr, sig] = raw.split(".", 2);
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp <= Date.now()) return false;
    const expected = createHmac("sha256", `${bootSalt}:${config.state.secretKey}`)
      .update(expStr)
      .digest("base64url");
    return safeEqualStr(sig, expected);
  }

  function isUiAuthenticated(req, url) {
    if (config.state.connectionMode === "local" && auth.isDirectLoopback(req)) return true;
    if (auth.hasValidSecretKey(req, url)) return true;
    return verifySessionCookie(req);
  }

  function checkSameOriginPost(req) {
    if (req.method === "GET" || req.method === "HEAD") return true;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const fwdHost = String(req.headers["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
      const reqHost = String(req.headers.host || "").trim().toLowerCase();
      if (originHost && (originHost === fwdHost || originHost === reqHost)) return true;
      if (config.state.publicMcpUrl && new URL(config.state.publicMcpUrl).origin === origin) return true;
    } catch {}
    return false;
  }

  function broadcastSse(event) {
    revokeStaleSseClients();
    if (sseClients.size === 0) return;
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const [res] of sseClients) {
      try { res.write(data); } catch { sseClients.delete(res); }
    }
  }

  sessionCtl.events.on("change", (ev) => broadcastSse(ev));

  // Periodic lightweight pulse so live sessions update timeline/status on connected phones
  const pulseTimer = setInterval(() => {
    if (sseClients.size === 0) return;
    broadcastSse({ type: "pulse", time: new Date().toISOString() });
  }, 3500);
  pulseTimer.unref?.();

  function serveStaticAsset(res, relFile, contentType) {
    try {
      const content = readFileSync(path.join(PUBLIC_DIR, relFile));
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": contentType,
        "Content-Security-Policy":
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'",
      });
      res.end(content);
    } catch {
      res.writeHead(404, SECURITY_HEADERS).end("Not Found");
    }
  }

  async function handle(req, res, url) {
    const pathname = url.pathname;

    // 1. Static Web Cockpit shell (/ui & /ui/*)
    if (req.method === "GET" || req.method === "HEAD") {
      if (pathname === "/ui" || pathname === "/ui/") {
        serveStaticAsset(res, "index.html", "text/html; charset=utf-8");
        return true;
      }
      if (pathname === "/ui/styles.css") {
        serveStaticAsset(res, "styles.css", "text/css; charset=utf-8");
        return true;
      }
      if (pathname === "/ui/app.js") {
        serveStaticAsset(res, "app.js", "application/javascript; charset=utf-8");
        return true;
      }
      if (pathname === "/ui/markdown.js") {
        serveStaticAsset(res, "markdown.js", "application/javascript; charset=utf-8");
        return true;
      }
      if (pathname === "/ui/copy.js") {
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "Content-Type": "application/javascript; charset=utf-8",
        });
        res.end(copyModuleSource);
        return true;
      }
      if (pathname === "/ui/manifest.json") {
        serveStaticAsset(res, "manifest.json", "application/manifest+json; charset=utf-8");
        return true;
      }
      if (pathname === "/ui/icon.svg") {
        serveStaticAsset(res, "icon.svg", "image/svg+xml; charset=utf-8");
        return true;
      }
    }

    if (!pathname.startsWith("/api/ui/")) return false;

    if (!checkSameOriginPost(req)) {
      sendJson(res, 403, { ok: false, error: "Invalid origin" }, SECURITY_HEADERS);
      return true;
    }

    // 2. Auth endpoints
    if (req.method === "POST" && pathname === "/api/ui/login") {
      const copy = requestCopy(req);
      const ip = clientIp(req);
      const now = Date.now();
      const bucket = loginFailures.get(ip);
      if (bucket && bucket.resetAt > now && bucket.count >= LOGIN_MAX_FAILURES) {
        sendJson(res, 429, { ok: false, error: copy.auth.rateLimited }, SECURITY_HEADERS);
        return true;
      }

      let body;
      try {
        body = await readJsonBody(req, 8192);
      } catch {
        sendJson(res, 400, { ok: false, error: "Invalid request payload" }, SECURITY_HEADERS);
        return true;
      }

      const providedKey = String(body.key || "").trim();
      const valid =
        (config.state.connectionMode === "local" && auth.isDirectLoopback(req)) ||
        (Boolean(providedKey) && Boolean(config.state.secretKey) && safeEqualStr(providedKey, config.state.secretKey));

      if (!valid) {
        const nextCount = bucket && bucket.resetAt > now ? bucket.count + 1 : 1;
        loginFailures.set(ip, { count: nextCount, resetAt: now + LOGIN_WINDOW_MS });
        sendJson(res, 401, { ok: false, error: copy.auth.invalidKey }, SECURITY_HEADERS);
        return true;
      }

      loginFailures.delete(ip);
      const token = signSessionToken(now + COOKIE_TTL_SECONDS * 1000);
      const secureAttr = isSecureRequest(req, config) ? "; Secure" : "";
      const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${COOKIE_TTL_SECONDS}; SameSite=Strict${secureAttr}`;
      sendJson(res, 200, { ok: true }, { ...SECURITY_HEADERS, "Set-Cookie": cookie });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/logout") {
      const cookie = `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict`;
      sendJson(res, 200, { ok: true }, { ...SECURITY_HEADERS, "Set-Cookie": cookie });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/session-check") {
      sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: isUiAuthenticated(req, url),
          connectionMode: config.state.connectionMode,
          serverName: config.state.serverName,
          language: config.state.uiLanguage || "auto",
        },
        SECURITY_HEADERS
      );
      return true;
    }

    // All endpoints below require authenticated UI session
    if (!isUiAuthenticated(req, url)) {
      sendJson(res, 401, { ok: false, error: requestCopy(req).auth.sessionExpired }, SECURITY_HEADERS);
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/bootstrap") {
      const listing = sessionCtl.listSessions({
        engineFilter: url.searchParams.get("engine") || "",
        runningOnly: url.searchParams.get("running") === "1",
        projectFilter: url.searchParams.get("project") || "",
      });
      sendJson(
        res,
        200,
        {
          ok: true,
          serverName: config.state.serverName,
          version: config.state.version,
          connectionMode: config.state.connectionMode,
          language: config.state.uiLanguage || "auto",
          isLoopback: auth.isDirectLoopback(req),
          allowedRoots: config.state.allowedRoots,
          capabilities: config.getCapabilities(),
          engines: listing.engines,
          projects: listing.projects || [],
          sessions: listing.sessions,
        },
        SECURITY_HEADERS
      );
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/sessions") {
      const detailId = String(url.searchParams.get("detail") || "").trim();
      if (detailId) {
        const detail = sessionCtl.getSessionDetail(detailId);
        sendJson(res, 200, { ok: true, ...detail }, SECURITY_HEADERS);
        return true;
      }
      const listing = sessionCtl.listSessions({
        engineFilter: url.searchParams.get("engine") || "",
        runningOnly: url.searchParams.get("running") === "1",
        projectFilter: url.searchParams.get("project") || "",
      });
      sendJson(res, 200, { ok: true, ...listing }, SECURITY_HEADERS);
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/projects") {
      const listing = sessionCtl.listSessions({
        engineFilter: url.searchParams.get("engine") || "",
      });
      const projects = listing.projects || [];
      sendJson(res, 200, { ok: true, count: projects.length, projects }, SECURITY_HEADERS);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/projects/create") {
      try {
        const body = await readJsonBody(req);
        const result = await sessionCtl.createProject({
          project: body.project || body.name || "",
          name: body.name || "",
          path: body.path || "",
          parent_dir: body.parent_dir || body.parentDir || "",
          git_init: body.git_init !== undefined ? Boolean(body.git_init) : body.gitInit !== false,
          engines: Array.isArray(body.engines) ? body.engines : undefined,
        });
        await audit.record({ tool: "ui_project_create", project: result.project?.name || "", ok: true, authKind: "ui-session" });
        sendJson(res, 200, result, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "创建失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/sessions/create") {
      try {
        const body = await readJsonBody(req);
        const created = await sessionCtl.createNewSession({
          engine: body.engine,
          project: body.project,
          cwd: body.cwd,
          createProject: Boolean(body.createProject ?? body.create_project),
          gitInit: body.gitInit !== false && body.git_init !== false,
          newSession: body.newSession,
          prompt: body.prompt,
        });
        await audit.record({ tool: "ui_session_create", engine: body.engine || "auto", ok: true, authKind: "ui-session" });
        sendJson(res, 200, created, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "创建失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/sessions/send") {
      try {
        const body = await readJsonBody(req);
        const result = await sessionCtl.sendToSession({
          id: String(body.id || ""),
          prompt: String(body.prompt || ""),
          forceQueue: Boolean(body.queue),
        });
        await audit.record({ tool: "ui_session_send", ok: true, queued: Boolean(result.queued), authKind: "ui-session" });
        sendJson(res, 200, result, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "发送失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/sessions/stop") {
      try {
        const body = await readJsonBody(req);
        const result = await sessionCtl.stopSession({ id: String(body.id || "") });
        await audit.record({ tool: "ui_session_stop", ok: true, authKind: "ui-session" });
        sendJson(res, 200, result, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "停止失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/sessions/permission") {
      try {
        const body = await readJsonBody(req);
        const result = await sessionCtl.respondToPermission({
          id: String(body.id || ""),
          taskId: String(body.taskId || ""),
          requestId: String(body.requestId || ""),
          optionId: String(body.optionId || ""),
          allow: typeof body.allow === "boolean" ? body.allow : undefined,
          cancelled: Boolean(body.cancelled),
        });
        await audit.record({ tool: "ui_session_permission", ok: true, authKind: "ui-session" });
        sendJson(res, 200, result, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "审批失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/ui/sessions/clear-queue") {
      try {
        const body = await readJsonBody(req);
        const result = sessionCtl.clearQueue(String(body.id || ""));
        sendJson(res, 200, result, SECURITY_HEADERS);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message || "清空失败" }, SECURITY_HEADERS);
      }
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/qr") {
      const origin = auth.publicOrigin(req);
      const isLocal = config.state.connectionMode === "local";
      const uiUrl = isLocal
        ? `${origin}/ui`
        : `${origin}/ui#k=${encodeURIComponent(config.state.secretKey)}`;
      const svg = renderQrSvg(uiUrl, { size: 220 });
      sendJson(res, 200, { ok: true, url: uiUrl, isLocal, svg }, SECURITY_HEADERS);
      return true;
    }

    if (req.method === "GET" && pathname === "/api/ui/stream") {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "Content-Type": "text/event-stream",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ type: "connected", time: new Date().toISOString() })}\n\n`);
      sseClients.set(res, {
        secretKey: String(config.state.secretKey || ""),
        connectionMode: config.state.connectionMode,
      });
      req.on("close", () => sseClients.delete(res));
      return true;
    }

    sendJson(res, 404, { ok: false, error: "Not Found" }, SECURITY_HEADERS);
    return true;
  }

  function close() {
    clearInterval(pulseTimer);
    sessionCtl.close();
    for (const [res] of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
  }

  return { handle, close, sessionCtl };
}
