import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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

export function createAuthService({ config }) {
  const oauthClients = new Map();
  const oauthCodes = new Map();
  const oauthTokens = new Map();

  function isDirectLoopback(req) {
    if (
      req.headers["x-forwarded-for"] ||
      req.headers["cf-connecting-ip"] ||
      req.headers["x-real-ip"] ||
      req.headers["forwarded"]
    ) {
      return false;
    }
    const addr = String(req.socket?.remoteAddress || "");
    return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
  }

  function extractSecretKey(req, url) {
    const headerKey = req.headers["x-secret-key"];
    if (typeof headerKey === "string" && headerKey.trim()) {
      return headerKey.trim();
    }
    return String(url.searchParams.get("secret-key") || "").trim();
  }

  function hasValidSecretKey(req, url) {
    const provided = extractSecretKey(req, url);
    if (!provided || !config.state.secretKey) return false;
    return safeEqual(provided, config.state.secretKey);
  }

  function extractBearerToken(req) {
    const header = req.headers.authorization;
    if (typeof header !== "string") return "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : "";
  }

  function authenticateRequest(req, url) {
    if (config.state.connectionMode === "local" && isDirectLoopback(req)) return { kind: "local", scope: "local.control" };
    if (hasValidSecretKey(req, url)) {
      return { kind: "secret-key", scope: "local.control" };
    }
    const token = extractBearerToken(req);
    if (token) {
      const record = oauthTokens.get(token);
      if (record && record.expiresAt > Date.now()) {
        return { kind: "oauth", scope: record.scope, clientId: record.clientId };
      }
    }
    return { kind: "anonymous", scope: "" };
  }

  function requireReadAuth(authContext) {
    if (authContext.kind === "anonymous" || (config.state.quickTunnel && authContext.kind !== "secret-key")) {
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
      grant_types_supported: ["authorization_code"],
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
    const providedPin = String(submitted.get("pin") || "");

    const client = oauthClients.get(clientId);
    if (!client || !client.redirectUris.includes(redirectUri)) {
      sendJson(res, 400, { error: "invalid_client", error_description: "Unknown client_id or redirect_uri." });
      return;
    }

    if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || codeChallengeMethod !== "S256") {
      sendJson(res, 400, { error: "invalid_request" });
      return;
    }
    if (approve) {
      const approvalKey = config.hasConfiguredControlPin() ? config.state.controlPin : config.state.secretKey;
      if (!safeEqual(providedPin, approvalKey)) {
        sendJson(res, 403, { error: "access_denied" });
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
      });
      const dest = new URL(redirectUri);
      dest.searchParams.set("code", code);
      dest.searchParams.set("iss", publicOrigin(req));
      if (state) dest.searchParams.set("state", state);
      res.writeHead(302, { Location: dest.toString() }).end();
      return;
    }

    const pinInput = `<label>Local approval credential: <input type="password" name="pin" required /></label><br/>`;

    const html = `<!doctype html><html><head><meta charset="utf-8"><title>LocalMCP Authorization</title></head>
<body style="font-family:system-ui,sans-serif;max-width:460px;margin:48px auto;padding:24px;">
<h2>Authorize ${htmlEscape(client.clientName)}</h2>
<p>Grant access to <strong>${htmlEscape(config.state.serverName)}</strong> (${htmlEscape(scope)}).</p>
<form method="POST" action="/oauth/authorize">
<input type="hidden" name="client_id" value="${htmlEscape(clientId)}" />
<input type="hidden" name="redirect_uri" value="${htmlEscape(redirectUri)}" />
<input type="hidden" name="state" value="${htmlEscape(state)}" />
<input type="hidden" name="code_challenge" value="${htmlEscape(codeChallenge)}" />
<input type="hidden" name="code_challenge_method" value="${htmlEscape(codeChallengeMethod)}" />
<input type="hidden" name="scope" value="${htmlEscape(scope)}" />
<input type="hidden" name="approve" value="1" />
${pinInput}
<button type="submit" style="margin-top:12px;padding:8px 16px;">Approve</button>
</form></body></html>`;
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
      const code = String(params.get("code") || "");
      const clientId = String(params.get("client_id") || "");
      const redirectUri = String(params.get("redirect_uri") || "");
      const codeVerifier = String(params.get("code_verifier") || "");

      if (grantType !== "authorization_code") {
        sendJson(res, 400, { error: "unsupported_grant_type" });
        return;
      }

      const record = oauthCodes.get(code);
      oauthCodes.delete(code);
      if (!record || record.expiresAt <= Date.now()) {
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

      const accessToken = randomToken(32);
      const ttl = Math.max(60, Number(config.state.oauthTokenTtlSeconds) || 86400);
      oauthTokens.set(accessToken, {
        clientId,
        scope: record.scope,
        expiresAt: Date.now() + ttl * 1000,
      });

      sendJson(res, 200, {
        access_token: accessToken,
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
    extractSecretKey,
    hasValidSecretKey,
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
