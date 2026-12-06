import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { childEnvironment } from "../core/config.js";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(MODULE_DIR, "..", "..");

const INSPECT_ACTION_TO_TOOL = {
  list_apps: "list_apps",
  list_windows: "list_windows",
  window_state: "get_window_state",
  desktop_state: "get_desktop_state",
  check_permissions: "check_permissions",
  list_tools: "list_tools",
  describe: "describe",
};

const ALLOWED_ACT_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "set_value",
  "invoke_menu",
  "launch_app",
  "bring_to_front",
  "set_window_frame",
  "run_steps",
  "verify_state",
  "zoom",
  "move_cursor",
  "kill_app",
  "clipboard_read",
  "clipboard_write",
  "browser_prepare",
  "browser_navigate",
  "browser_click",
  "browser_type",
  "browser_select",
  "browser_pointer",
  "browser_dialog",
  "get_browser_state",
  "start_session",
  "end_session",
]);

export function resolveCuaDriverBinary({ binDir = process.env.LOCAL_MCP_BIN_DIR || "" } = {}) {
  const exeName = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const explicit = String(process.env.LOCAL_MCP_CUA_DRIVER_BIN || "").trim();
  const candidates = [
    explicit,
    binDir ? path.join(binDir, exeName) : "",
    process.resourcesPath ? path.join(process.resourcesPath, "bin", exeName) : "",
    path.join(PROJECT_ROOT, "bin", exeName),
    path.join(PROJECT_ROOT, "bin", "cua-cache", "extracted", exeName),
    path.join(os.homedir(), ".local", "bin", exeName),
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, "Programs", "cua-driver", exeName)
      : "",
    process.platform === "darwin" ? "/Applications/CuaDriver.app/Contents/MacOS/cua-driver" : "",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "";
}

class CuaDriverClient {
  constructor() {
    this.child = null;
    this.rl = null;
    this.readyPromise = null;
    this.nextId = 1;
    this.pending = new Map();
    this.binaryPath = "";

    const cleanup = () => this.dispose();
    process.once("exit", cleanup);
  }

  dispose() {
    const child = this.child;
    this.child = null;
    this.readyPromise = null;
    if (this.rl) {
      try { this.rl.close(); } catch {}
      this.rl = null;
    }
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Cua Driver process closed"));
    }
    this.pending.clear();
    if (child && !child.killed) {
      try { child.kill(); } catch {}
    }
  }

  async ensureStarted() {
    if (this.readyPromise && this.child && !this.child.killed) {
      return await this.readyPromise;
    }
    const bin = resolveCuaDriverBinary();
    if (!bin) {
      throw new Error(
        "Cua Driver binary not found. Reinstall the latest LocalMCP desktop package or install cua-driver to PATH."
      );
    }
    this.binaryPath = bin;
    const env = {
      ...childEnvironment(),
      CUA_TELEMETRY_ENABLED: "0",
      CUA_DRIVER_EMBEDDED: "1",
    };

    const child = spawn(bin, ["mcp", "--direct"], {
      cwd: path.dirname(bin),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env,
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout });
    this.rl = rl;
    rl.on("error", () => {});
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (msg.id === undefined || msg.id === null) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
    });

    child.stderr.on("data", () => {});
    child.once("error", () => this.dispose());
    child.once("exit", () => this.dispose());

    this.readyPromise = (async () => {
      await this.request("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "local-mcp", version: "1.0.0" },
      }, 15000);
      this.notify("notifications/initialized");
      return true;
    })();

    try {
      await this.readyPromise;
    } catch (err) {
      this.dispose();
      throw err;
    }
    return true;
  }

  notify(method, params) {
    if (!this.child || !this.child.stdin?.writable) return;
    const payload = params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params };
    this.child.stdin.write(JSON.stringify(payload) + "\n");
  }

  request(method, params, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      if (!this.child || !this.child.stdin?.writable) {
        reject(new Error("Cua Driver stdin is not writable"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Cua Driver call timed out after ${timeoutMs}ms (${method})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async listTools() {
    await this.ensureStarted();
    const res = await this.request("tools/list", {}, 15000);
    return Array.isArray(res?.tools) ? res.tools : [];
  }

  async callTool(name, args = {}, timeoutMs = 45000) {
    await this.ensureStarted();
    return await this.request("tools/call", { name, arguments: args || {} }, timeoutMs);
  }
}

let sharedClient = null;
function getCuaClient() {
  if (!sharedClient) sharedClient = new CuaDriverClient();
  return sharedClient;
}

export function disposeCuaClient() {
  if (sharedClient) {
    sharedClient.dispose();
    sharedClient = null;
  }
}
function forwardMcpResult(rawResult, fallbackStructured = {}) {
  if (!rawResult || typeof rawResult !== "object") {
    return okResult(JSON.stringify(fallbackStructured), fallbackStructured);
  }
  const content = Array.isArray(rawResult.content) && rawResult.content.length > 0
    ? rawResult.content
    : [{ type: "text", text: JSON.stringify(rawResult, null, 2) }];
  const out = { content };
  if (rawResult.structuredContent && typeof rawResult.structuredContent === "object") {
    out.structuredContent = rawResult.structuredContent;
  }
  if (rawResult.isError) {
    out.isError = true;
  }
  return out;
}

export function createDesktopCuaTools({ config, auth }) {
  return [
    {
      name: "desktop_inspect",
      title: "Inspect desktop state",
      description:
        "Inspect running desktop apps, windows, and native accessibility trees in the background without stealing mouse or focus (powered by bundled Cua Driver on Windows and macOS).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          action: {
            type: "string",
            enum: [
              "list_apps",
              "list_windows",
              "window_state",
              "desktop_state",
              "check_permissions",
              "list_tools",
              "describe",
            ],
            description:
              "Inspection action: list_apps, list_windows, window_state (accessibility tree + optional screenshot for pid/window_id), desktop_state, check_permissions, list_tools, or describe.",
          },
          arguments: {
            type: "object",
            description:
              "Optional arguments passed to the underlying Cua Driver tool (e.g. { pid, window_id, tree_format: 'markdown', include_screenshot: false } for window_state, or { tool: 'click' } for describe).",
          },
          control_pin: {
            type: "string",
            description: "Optional fallback PIN when not authenticated by secret-key or OAuth.",
          },
        },
        required: ["action"],
      },
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      _meta: toolMeta("Inspecting desktop accessibility state", "Inspected desktop state", CONTROL_SECURITY_SCHEMES),
      handler: async (args, { authContext }) => {
        const capName = config.state.allowGui ? "ALLOW_GUI" : "ALLOW_SCREENSHOT";
        const capEnabled = Boolean(config.state.allowGui || config.state.allowScreenshot);
        auth.requireCapability(capName, capEnabled, args.control_pin, authContext);
        const client = getCuaClient();
        const action = String(args.action || "");
        const toolArgs = args.arguments && typeof args.arguments === "object" ? args.arguments : {};

        if (action === "list_tools") {
          const tools = await client.listTools();
          const payload = {
            count: tools.length,
            allowedActTools: Array.from(ALLOWED_ACT_TOOLS),
            tools: tools.map((t) => ({ name: t.name, description: String(t.description || "").slice(0, 160) })),
          };
          return okResult(JSON.stringify(payload), payload);
        }

        if (action === "describe") {
          const targetName = String(toolArgs.tool || toolArgs.name || "").trim();
          const tools = await client.listTools();
          const match = tools.find((t) => t.name === targetName);
          if (!match) {
            throw new Error(`Unknown Cua Driver tool: ${targetName}`);
          }
          const payload = {
            name: match.name,
            description: match.description || "",
            inputSchema: match.inputSchema || {},
            allowedInDesktopAct: ALLOWED_ACT_TOOLS.has(match.name),
          };
          return okResult(JSON.stringify(payload), payload);
        }

        const cuaTool = INSPECT_ACTION_TO_TOOL[action];
        if (!cuaTool) {
          throw new Error(`Unsupported desktop_inspect action: ${action}`);
        }
        const raw = await client.callTool(cuaTool, toolArgs);
        return forwardMcpResult(raw, { action, ok: true });
      },
    },
    {
      name: "desktop_act",
      title: "Act on desktop app",
      description:
        "Operate desktop apps in the background without stealing the user's cursor or focus via Cua Driver (click, type_text, press_key, hotkey, scroll, set_value, invoke_menu, launch_app, run_steps, verify_state, etc.) when ALLOW_GUI=1.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          tool: {
            type: "string",
            description:
              "Cua Driver action tool name (e.g. click, double_click, right_click, type_text, press_key, hotkey, scroll, drag, set_value, invoke_menu, launch_app, bring_to_front, run_steps, verify_state, zoom). Use desktop_inspect(action='describe', arguments={tool}) to inspect exact schema.",
          },
          arguments: {
            type: "object",
            description: "Arguments object passed to the Cua Driver action tool.",
          },
          control_pin: {
            type: "string",
            description: "Optional fallback PIN when not authenticated by secret-key or OAuth.",
          },
        },
        required: ["tool"],
      },
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: true },
      _meta: toolMeta("Executing background desktop action", "Executed desktop action", CONTROL_SECURITY_SCHEMES),
      handler: async (args, { authContext }) => {
        auth.requireCapability("ALLOW_GUI", config.state.allowGui, args.control_pin, authContext);
        const toolName = String(args.tool || "").trim();
        if (!ALLOWED_ACT_TOOLS.has(toolName)) {
          throw new Error(
            `Tool "${toolName}" is not allowed in desktop_act. Allowed: ${Array.from(ALLOWED_ACT_TOOLS).join(", ")}`
          );
        }
        const client = getCuaClient();
        const raw = await client.callTool(toolName, args.arguments || {});
        return forwardMcpResult(raw, { tool: toolName, ok: true });
      },
    },
  ];
}
