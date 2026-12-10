import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

export const TUNNEL_PROVIDERS = [
  "auto",
  "local",
  "tunnl_gg",
  "localhost_run",
  "cloudflare_quick",
  "cloudflare_auth",
  "frp_custom",
];

function commandExists(cmd) {
  try {
    const res = spawnSync(cmd, ["-V"], { stdio: "ignore", timeout: 3000, windowsHide: true });
    if (!res.error) return true;
  } catch {}
  try {
    const res = spawnSync(cmd, ["--version"], { stdio: "ignore", timeout: 3000, windowsHide: true });
    if (!res.error) return true;
  } catch {}
  return false;
}

export function hasSshBinary() {
  if (process.platform === "win32" && fs.existsSync("C:\\Windows\\System32\\OpenSSH\\ssh.exe")) return true;
  if (process.platform !== "win32" && fs.existsSync("/usr/bin/ssh")) return true;
  return commandExists(process.platform === "win32" ? "ssh.exe" : "ssh");
}

function resolveSshBinary() {
  if (process.platform === "win32" && fs.existsSync("C:\\Windows\\System32\\OpenSSH\\ssh.exe")) {
    return "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  }
  if (process.platform !== "win32" && fs.existsSync("/usr/bin/ssh")) return "/usr/bin/ssh";
  return process.platform === "win32" ? "ssh.exe" : "ssh";
}

const EXPLICIT_TUN_ADAPTER_RE = /(?:^|[^a-z0-9])(mihomo|clash|meta|sing-?box|wintun)(?:$|[^a-z0-9])/i;
const GENERIC_TUN_ADAPTER_RE = /(?:^|[^a-z0-9])(utun\d*|tun\d*)(?:$|[^a-z0-9])/i;

export function hasActiveTunInterface(interfaces = os.networkInterfaces()) {
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (!Array.isArray(entries) || entries.length === 0) continue;
    const nonInternal = entries.filter((item) => item && !item.internal && String(item.address || "").trim());
    if (nonInternal.length === 0) continue;
    if (EXPLICIT_TUN_ADAPTER_RE.test(name)) return true;
    if (GENERIC_TUN_ADAPTER_RE.test(name)) {
      const hasFakeIp = nonInternal.some((item) => {
        const addr = String(item.address || "").trim();
        return addr.startsWith("198.18.") || addr.startsWith("198.19.");
      });
      if (hasFakeIp) return true;
    }
  }
  return false;
}

export function buildCleanTunnelEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
  ]) {
    delete env[key];
  }
  const requiredNoProxy = ["127.0.0.1", "localhost", "::1"];
  const existingRaw = String(env.NO_PROXY || env.no_proxy || "").trim();
  const merged = Array.from(
    new Set([
      ...existingRaw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      ...requiredNoProxy,
    ])
  ).join(",");
  env.NO_PROXY = merged;
  if (Object.prototype.hasOwnProperty.call(env, "no_proxy")) {
    env.no_proxy = merged;
  }
  return env;
}

export function resolveAutoOrder(config = {}, sshAvailable = hasSshBinary(), tunActive = hasActiveTunInterface()) {
  const order = [];
  if (config.cfToken && config.cfHostname) order.push("cloudflare_auth");
  if (config.frpServer && config.frpDomain) order.push("frp_custom");
  if (sshAvailable) order.push("localhost_run");
  order.push("cloudflare_quick");
  if (sshAvailable && !tunActive) order.push("tunnl_gg");
  return order;
}

function resolveFrpcBinary(homeDir) {
  const ext = process.platform === "win32" ? ".exe" : "";
  const candidates = [
    path.join(homeDir, "bin", `frpc${ext}`),
    "/usr/local/bin/frpc",
    "/usr/bin/frpc",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return `frpc${ext}`;
}

async function ensureCloudflared(homeDir) {
  const ext = process.platform === "win32" ? ".exe" : "";
  const localBin = path.join(homeDir, "bin", `cloudflared${ext}`);
  const candidates = [
    localBin,
    "/opt/homebrew/bin/cloudflared",
    "/usr/local/bin/cloudflared",
    "/usr/bin/cloudflared",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  if (commandExists(`cloudflared${ext}`)) return `cloudflared${ext}`;

  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : null;
  if (!arch) throw new Error(`Unsupported architecture for cloudflared: ${process.arch}`);
  let asset = "";
  if (process.platform === "linux") asset = `cloudflared-linux-${arch}`;
  else if (process.platform === "win32") asset = `cloudflared-windows-${arch}.exe`;
  else throw new Error("cloudflared not found; please install cloudflared first");

  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(45000) });
  if (!res.ok) throw new Error(`Failed to download cloudflared (${res.status})`);
  fs.mkdirSync(path.dirname(localBin), { recursive: true, mode: 0o700 });
  const buf = Buffer.from(await res.arrayBuffer());
  const tmp = `${localBin}.tmp`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.renameSync(tmp, localBin);
  if (process.platform !== "win32") fs.chmodSync(localBin, 0o755);
  return localBin;
}

function waitForUrl(child, regex, timeoutMs, providerName) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let lastLine = "";
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      reject(new Error(`${providerName} timed out${lastLine ? `: ${lastLine}` : ""}`));
    }, timeoutMs);

    const onChunk = (buf) => {
      const text = buf.toString("utf8");
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) lastLine = trimmed.slice(0, 160);
        const match = trimmed.match(regex);
        if (match && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0].replace(/\/+$/, ""));
        }
      }
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${providerName} exited (${code ?? "signal"})${lastLine ? `: ${lastLine}` : ""}`));
    });
  });
}

export const LOCALHOST_RUN_URL_RE = /https:\/\/(?!(?:admin|www|docs)\.)[a-z0-9.-]+\.(?:lhr\.life|localhost\.run)\b/i;

async function startSingleProvider(provider, config, port, homeDir) {
  const tunnelEnv = buildCleanTunnelEnv();
  const knownHostsOpt =
    process.platform === "win32" ? "UserKnownHostsFile=NUL" : "UserKnownHostsFile=/dev/null";

  if (provider === "tunnl_gg") {
    const child = spawn(
      resolveSshBinary(),
      [
        "-o", "StrictHostKeyChecking=no",
        "-o", knownHostsOpt,
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=30",
        "-R", `80:127.0.0.1:${port}`,
        "proxy.tunnl.gg",
      ],
      { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const origin = await waitForUrl(child, /https:\/\/[a-z0-9.-]+\.tunnl\.gg/i, 20000, "tunnl_gg");
    return { origin, provider, stop: () => { try { child.kill(); } catch {} } };
  }

  if (provider === "localhost_run") {
    const child = spawn(
      resolveSshBinary(),
      [
        "-p", "2222",
        "-o", "StrictHostKeyChecking=no",
        "-o", knownHostsOpt,
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=30",
        "-R", `80:127.0.0.1:${port}`,
        "nokey@localhost.run",
      ],
      { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const origin = await waitForUrl(
      child,
      LOCALHOST_RUN_URL_RE,
      20000,
      "localhost_run",
    );
    return { origin, provider, stop: () => { try { child.kill(); } catch {} } };
  }

  if (provider === "cloudflare_quick") {
    const bin = await ensureCloudflared(homeDir);
    const child = spawn(
      bin,
      ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"],
      { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    const origin = await waitForUrl(child, /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i, 30000, "cloudflare_quick");
    return { origin, provider, stop: () => { try { child.kill(); } catch {} } };
  }

  if (provider === "cloudflare_auth") {
    if (!config.cfToken || !config.cfHostname) {
      throw new Error("cloudflare_auth requires --cf-token and --cf-hostname");
    }
    const bin = await ensureCloudflared(homeDir);
    const child = spawn(
      bin,
      ["tunnel", "run", "--no-autoupdate", "--token", config.cfToken],
      { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    await waitForUrl(child, /Registered tunnel connection/i, 25000, "cloudflare_auth");
    const host = String(config.cfHostname).replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    return { origin: `https://${host}`, provider, stop: () => { try { child.kill(); } catch {} } };
  }

  if (provider === "frp_custom") {
    if (!config.frpServer || !config.frpDomain) {
      throw new Error("frp_custom requires --frp-server and --frp-domain");
    }
    const bin = resolveFrpcBinary(homeDir);
    const cfgFile = path.join(homeDir, "cli-frpc.toml");
    const serverPort = Number(config.frpPort) || 7000;
    const domain = String(config.frpDomain).replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    const toml = [
      `serverAddr = ${JSON.stringify(String(config.frpServer))}`,
      `serverPort = ${serverPort}`,
      config.frpToken ? `auth.method = "token"\nauth.token = ${JSON.stringify(String(config.frpToken))}` : "",
      "[[proxies]]",
      'name = "localmcp-cli"',
      'type = "http"',
      'localIP = "127.0.0.1"',
      `localPort = ${port}`,
      `customDomains = [${JSON.stringify(domain)}]`,
    ].filter(Boolean).join("\n") + "\n";
    fs.writeFileSync(cfgFile, toml, { mode: 0o600 });
    const child = spawn(bin, ["-c", cfgFile], { env: tunnelEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    await waitForUrl(child, /start proxy success/i, 20000, "frp_custom");
    return { origin: `https://${domain}`, provider, stop: () => { try { child.kill(); } catch {} } };
  }

  throw new Error(`Unsupported tunnel provider: ${provider}`);
}

export async function startTunnel(config, port, homeDir) {
  const provider = config.tunnel || "auto";
  if (provider !== "auto") {
    return startSingleProvider(provider, config, port, homeDir);
  }
  const order = resolveAutoOrder(config);
  let lastError;
  for (const candidate of order) {
    try {
      return await startSingleProvider(candidate, config, port, homeDir);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("All tunnel providers failed");
}
