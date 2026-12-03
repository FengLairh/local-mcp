import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { RuntimeManager } from "../desktop/runtime-manager.cjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import frp from "../desktop/frp-helper.cjs";
import { migrateLegacyUserData } from "../desktop/migration.cjs";
import { createAgentHub } from "../src/agents/hub.js";
import { createToolRegistry } from "../src/tools/registry.js";
import { createRuntimeConfig } from "../src/core/config.js";
import { createAuthService } from "../src/core/auth.js";
import { createAuditLogger } from "../src/core/audit.js";

const root = fileURLToPath(new URL("../", import.meta.url));
async function temporary(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "local-mcp-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("desktop launches backend, authenticates, reloads permissions and serves both protocol eras", async t => {
  const dir = await temporary(t);
  const manager = new RuntimeManager(root, { dataDir: dir });
  manager.nodeBinary = process.execPath;
  manager.settings.allowedRoots = [dir];
  manager.settings.permissions.ALLOW_WRITES = false;
  manager.sessionSecret = randomUUID();
  const port = await manager.pickFreePort();
  manager.writeSessionEnvFile(port, manager.sessionSecret);
  try {
    await manager.spawnBackend(manager.generation, port);
    const origin = "http://127.0.0.1:" + port;
    const headers = { "x-secret-key": manager.sessionSecret, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const post = (body, extra = {}) => fetch(origin + "/mcp", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
    const rpc = async (method, params = {}, modern = false) => {
      const routing = {};
      if (modern) {
        params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
        routing["mcp-protocol-version"] = "2026-07-28";
        routing["mcp-method"] = method;
        if (params.name) routing["mcp-name"] = params.name;
      }
      const res = await post({ jsonrpc: "2.0", id: 1, method, params }, routing);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("mcp-session-id"), null);
      const body = await res.json();
      assert.equal(body.error, undefined);
      return body.result;
    };
    assert.equal((await (await fetch(origin + "/health")).json()).ok, true);
    assert.equal((await fetch(origin + "/mcp")).status, 401);
    assert.equal((await fetch(origin + "/mcp", { headers })).status, 405);
    assert.equal((await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })).protocolVersion, "2025-11-25");
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    assert.ok((await rpc("server/discover", {}, true)).supportedVersions.includes("2026-07-28"));
    const client = new Client({ name: "local-mcp-test", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/mcp"), { requestInit: { headers: { "x-secret-key": manager.sessionSecret } } }));
      assert.equal((await client.listTools()).tools.length, 20);
      assert.equal((await client.callTool({ name: "computer_status", arguments: {} })).structuredContent.platform, process.platform);
    } finally {
      await client.close();
    }
    const tools = (await rpc("tools/list")).tools.map(tool => tool.name);
    assert.equal(tools.length, 20);
    assert.deepEqual((await rpc("tools/list", {}, true)).tools.map(tool => tool.name), tools);
    const invalidRoute = await post({ jsonrpc: "2.0", id: 5, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }, { "mcp-method": "server/discover" });
    assert.equal(invalidRoute.status, 400);
    assert.equal((await invalidRoute.json()).error.code, -32020);
    const unsupported = await post({ jsonrpc: "2.0", id: 6, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } }, { "mcp-method": "tools/list", "mcp-protocol-version": "2099-01-01" });
    assert.equal((await unsupported.json()).error.code, -32022);
    assert.equal((await post({}, { origin: "https://example.invalid" })).status, 403);
    assert.equal((await fetch(origin + "/__local_admin/state", { headers: { ...headers, forwarded: "for=unknown" } })).status, 404);
    const marker = randomUUID();
    const args = { name: "write_file", arguments: { path: "fixture.txt", content: marker, mode: "create" } };
    assert.equal((await rpc("tools/call", args)).isError, true);
    manager.settings.permissions.ALLOW_WRITES = true;
    manager.writeSessionEnvFile(port, manager.sessionSecret);
    assert.equal((await fetch(origin + "/__local_admin/reload", { method: "POST", headers })).status, 200);
    assert.equal((await rpc("tools/call", args, true)).structuredContent.bytesWritten, marker.length);
    assert.equal((await rpc("tools/call", args)).isError, true);
    assert.equal(await readFile(path.join(dir, "fixture.txt"), "utf8"), marker);
    const read = await rpc("tools/call", { name: "read_file", arguments: { path: "fixture.txt", maxBytes: 2 } });
    assert.equal(read.structuredContent.bytesRead, 2);
    for (const file of [manager.sessionEnvPath, manager.guidePath, path.dirname(dir)]) {
      assert.equal((await rpc("tools/call", { name: "read_file", arguments: { path: file } })).isError, true);
    }
    assert.equal((await rpc("tools/call", { name: "computer_status", arguments: { extra: true } })).isError, true);
    const audit = await readFile(path.join(manager.auditDir, "actions.jsonl"), "utf8");
    for (const value of [manager.sessionSecret, marker, manager.sessionEnvPath]) assert.ok(!audit.includes(value));
    assert.ok(audit.includes("write_file"));
  } finally {
    if (manager.backendChild) {
      const exited = once(manager.backendChild, "exit");
      manager.backendChild.kill();
      await exited;
    }
  }
});

test("all five agent tools share persistent task handles and enforce terminal states", async t => {
  const dir = await temporary(t);
  const config = createRuntimeConfig({ cwd: dir, env: { SECRET_KEY: randomUUID() } });
  const options = { baseDir: path.join(dir, "tasks"), defaultCwd: dir, providers: new Map() };
  const registry = () => createToolRegistry({ config, auth: createAuthService({ config }), audit: createAuditLogger({ auditDir: config.state.auditDir }), agentHub: createAgentHub(options) });
  let service = registry();
  async function call(name, args) {
    const result = await service.callTool({ params: { name, arguments: args } }, { kind: "secret-key" });
    assert.ok(!result.isError, result.content[0].text);
    return result.structuredContent;
  }
  await call("agent_register", { agent_id: "worker", delivery_mode: "inbox" });
  assert.ok((await call("agent_list", {})).registered.some(a => a.agentId === "worker"));
  const dispatch = () => call("agent_dispatch", { target: "worker", prompt: "fixture" });
  for (const [action, expected] of [["complete", "completed"], ["fail", "failed"], ["cancel", "cancelled"]]) {
    const job = await dispatch();
    const task_id = job.task?.taskId ?? job.taskId;
    service = registry();
    const result = action => call("agent_result", { task_id, action });
    assert.equal((await result("get")).task.status, "working");
    assert.equal((await result("input_required")).task.status, "input_required");
    assert.equal((await call("agent_notify", { task_id, to_agent: "worker", message: "continue" })).task.status, "working");
    assert.equal((await result(action)).task.status, expected);
    assert.equal((await result("cancel")).task.status, expected);
  }
  assert.ok((await call("agent_notify", { action: "inbox", from_agent: "worker" })).ok);
});

test("FRP configuration round trips with ephemeral credentials", () => {
  const settings = { frpServerAddr: "localhost", frpPublicUrl: "https://example.invalid", frpProxyType: "tcp", frpRemotePort: 9000, frpAuthToken: randomUUID() + ' #"\\\\', frpProtocol: "quic", frpTlsEnable: true };
  assert.ok(frp.isFrpConfigReady(settings));
  const parsed = frp.parseSimpleFrpToml(frp.buildFrpcToml(settings, 8787));
  assert.ok(parsed.authToken === settings.frpAuthToken);
  assert.equal(parsed.protocol, "quic");
  assert.equal(parsed.tlsEnable, true);
  assert.throws(() => frp.buildFrpcToml(settings, 65536));
  assert.equal(frp.isFrpConfigReady({ ...settings, frpRemotePort: -1 }), false);
});

test("CLI provider persists the parsed result of a real child process", async t => {
  const dir = await temporary(t);
  const marker = randomUUID();
  const script = [
    "#!/usr/bin/env node",
    "process.stderr.write(" + JSON.stringify(marker) + ");",
    "console.log(JSON.stringify({ response: 'fixture result', detail: " + JSON.stringify(marker) + " }, null, 2));",
  ].join("\n");
  if (process.platform === "win32") {
    const pkg = path.join(dir, "node_modules", "@google", "gemini-cli");
    await mkdir(pkg, { recursive: true });
    await writeFile(path.join(pkg, "package.json"), JSON.stringify({ bin: { gemini: "index.js" } }));
    await writeFile(path.join(pkg, "index.js"), script);
    await writeFile(path.join(dir, "gemini.cmd"), "exit /b 1");
  } else {
    await writeFile(path.join(dir, "gemini"), script, { mode: 0o700 });
  }
  const previous = process.env.PATH;
  process.env.PATH = dir + path.delimiter + previous;
  t.after(() => { process.env.PATH = previous; });
  const hub = createAgentHub({ baseDir: dir, defaultCwd: dir });
  const job = await hub.dispatchTask({ engine: "gemini", prompt: "fixture" });
  const id = job.task.taskId;
  const deadline = Date.now() + 5000;
  while (hub.store.getTask(id).status === "working" && Date.now() < deadline) await delay(20);
  assert.equal(hub.store.getTask(id).status, "completed");
  assert.equal(hub.store.readTaskOutput(id).text, "fixture result");
});

test("migration restores desktop settings once", async t => {
  const dir = await temporary(t);
  const legacy = path.join(dir, "previous", ".mcp-artifacts");
  await mkdir(legacy, { recursive: true });
  await writeFile(path.join(legacy, "desktop-settings.json"), "{}");
  const options = { appDataDir: dir, targetDataDir: path.join(dir, "local-mcp"), legacyNames: ["previous"] };
  assert.ok(migrateLegacyUserData(options).migrated);
  assert.equal(migrateLegacyUserData(options).reason, "already_initialized");
});

test("canonical paths contain reads and writes across directory links", async t => {
  const dir = await temporary(t);
  const root = path.join(dir, "allowed");
  const outside = path.join(dir, "other");
  await mkdir(root);
  await mkdir(outside);
  await symlink(outside, path.join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  const config = createRuntimeConfig({ cwd: root, env: { SECRET_KEY: randomUUID() } });
  await assert.rejects(config.resolveAllowedPath("link"), /outside/);
  await assert.rejects(config.resolveAllowedPath("link/new", { mustExist: false }), /outside/);
  assert.equal(await config.resolveAllowedPath("new", { mustExist: false }), path.join(await realpath(root), "new"));
});

test("OAuth requires local approval and exchanges a bound S256 code once", async t => {
  const config = createRuntimeConfig({ cwd: await temporary(t), env: { SECRET_KEY: randomUUID() } });
  const auth = createAuthService({ config });
  function request(text, method = "POST") {
    return Object.assign(Readable.from([Buffer.from(text)]), { method, headers: { host: "localhost" } });
  }
  function response() {
    return {
      writeHead(status, headers = {}) { Object.assign(this, { status, headers }); return this; },
      end(body) { this.body = body; },
    };
  }
  const redirect = "http://localhost/callback";
  const registration = response();
  await auth.handleRegister(request(JSON.stringify({ redirect_uris: [redirect] })), registration);
  assert.equal(registration.status, 201);
  const verifier = randomUUID() + randomUUID();
  const fields = new URLSearchParams({
    client_id: JSON.parse(registration.body).client_id, redirect_uri: redirect,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
    scope: "local.read", approve: "1", state: randomUUID(),
  });
  const authorize = async () => {
    const res = response();
    await auth.handleAuthorize(request(fields.toString()), res, new URL("http://localhost/oauth/authorize"));
    return res;
  };
  assert.equal((await authorize()).status, 403);
  fields.set("pin", config.state.secretKey);
  const approved = await authorize();
  assert.equal(approved.status, 302);
  const callback = new URL(approved.headers.Location);
  assert.equal(callback.searchParams.get("state"), fields.get("state"));
  const payload = new URLSearchParams({ client_id: fields.get("client_id"), redirect_uri: redirect,
    code: callback.searchParams.get("code"), grant_type: "authorization_code", code_verifier: verifier });
  const token = response();
  await auth.handleToken(request(payload.toString()), token);
  assert.equal(token.status, 200);
  const ctx = auth.authenticateRequest({ headers: { authorization: "Bearer " + JSON.parse(token.body).access_token } }, callback);
  auth.requireReadAuth(ctx);
  assert.throws(() => auth.requireControlAuth("", ctx));
  const replay = response();
  await auth.handleToken(request(payload.toString()), replay);
  assert.equal(replay.status, 400);
});
