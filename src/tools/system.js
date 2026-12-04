import { execFile } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { childEnvironment, platformLabel } from "../core/config.js";
import { buildDefaultHints, discoverLocalSkills, loadGuideState } from "../core/context-discovery.js";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta, truncateText } from "../core/protocol.js";

const execFileAsync = promisify(execFile);

export async function runPowerShell(script, { config, timeoutMs, env = {}, sta = false } = {}) {
  if (config.state.platform !== "win32") {
    throw new Error("PowerShell automation is only supported on Windows.");
  }
  const effectiveTimeout = Math.min(Math.max(Number(timeoutMs ?? config.state.commandTimeoutMs) || 15000, 1000), 120000);
  const args = [
    ...(sta ? ["-STA"] : []),
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    script,
  ];
  const result = await execFileAsync("powershell.exe", args, {
    timeout: effectiveTimeout,
    maxBuffer: Math.max(config.state.maxCommandOutputChars * 4, 1024 * 1024),
    env: {
      ...childEnvironment(),
      ...env,
    },
  });
  return {
    exitCode: 0,
    stdout: truncateText(result.stdout ?? "", config.state.maxCommandOutputChars),
    stderr: truncateText(result.stderr ?? "", config.state.maxCommandOutputChars),
  };
}

export function createSystemTools({ config, auth }) {
  return [
    {
      name: "computer_status",
      title: "Computer status",
      description:
        "Return status for this LocalMCP server, including device name, allowed roots, enabled capabilities, GUIDE.md instructions, and discovered local skill directories.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Checking LocalMCP status", "LocalMCP status ready"),
      async handler(_args, { authContext }) {
        auth.requireReadAuth(authContext);
        const guide = loadGuideState(config.state.guideFilePath);
        const localSkills = discoverLocalSkills();
        const hints = [
          ...guide.rules.map((line) => `[用户引导] ${line}`),
          ...buildDefaultHints(config.state.platform),
        ];
        const payload = {
          name: config.state.serverName,
          version: config.state.version,
          platform: config.state.platform,
          platformLabel: platformLabel(config.state.platform),
          arch: process.arch,
          hostname: os.hostname(),
          cwd: config.state.cwd,
          allowedRoots: config.state.allowedRoots,
          capabilities: config.getCapabilities(),
          guide: {
            path: guide.path,
            exists: guide.exists,
            rules: guide.rules,
          },
          localSkills,
          hints,
          uptimeSeconds: Math.round(process.uptime()),
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
    {
      name: "run_command",
      title: "Run command",
      description: "Run a local executable directly without a shell inside LOCAL_CONTROL_ROOTS.",
      inputSchema: {
        type: "object",
        properties: {
          command: {
            type: "array",
            items: { type: "string" },
            minItems: 1,
            description: "Executable and arguments, for example ['git', 'status', '--short'].",
          },
          cwd: { type: "string", description: "Working directory inside LOCAL_CONTROL_ROOTS." },
          timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["command"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Running local command", "Local command finished", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_SHELL", config.state.allowShell, args.control_pin, authContext);
        if (!Array.isArray(args.command) || args.command.length === 0) {
          throw new Error("command must be a non-empty array of strings.");
        }
        const [executable, ...cmdArgs] = args.command.map(String);
        if (!config.state.allowUnsafeShell && !config.state.safeExecutables.has(executable)) {
          throw new Error(`Executable "${executable}" is not in SAFE_EXECUTABLES. Enable ALLOW_UNSAFE_SHELL=1 for trusted sessions.`);
        }
        const workDir = await config.resolveAllowedPath(args.cwd || config.state.allowedRoots[0] || ".", { mustExist: true });
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs ?? config.state.commandTimeoutMs) || 15000, 1000), 120000);

        let result;
        try {
          const out = await execFileAsync(executable, cmdArgs, {
            cwd: workDir,
            timeout: timeoutMs,
            maxBuffer: Math.max(config.state.maxCommandOutputChars * 4, 1024 * 1024),
            env: childEnvironment(),
          });
          result = {
            command: args.command,
            cwd: workDir,
            exitCode: 0,
            stdout: truncateText(out.stdout ?? "", config.state.maxCommandOutputChars),
            stderr: truncateText(out.stderr ?? "", config.state.maxCommandOutputChars),
          };
        } catch (error) {
          if (error && typeof error === "object" && "stdout" in error) {
            result = {
              command: args.command,
              cwd: workDir,
              exitCode: typeof error.code === "number" ? error.code : 1,
              stdout: truncateText(error.stdout ?? "", config.state.maxCommandOutputChars),
              stderr: truncateText(error.stderr ?? String(error.message ?? ""), config.state.maxCommandOutputChars),
            };
          } else {
            throw error;
          }
        }
        return okResult(JSON.stringify(result, null, 2), result);
      },
    },
    {
      name: "take_screenshot",
      title: "Take screenshot",
      description: "Capture the local screen and return it as a PNG MCP image.",
      inputSchema: {
        type: "object",
        properties: {
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Taking screenshot", "Screenshot ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_SCREENSHOT", config.state.allowScreenshot, args.control_pin, authContext);
        await mkdir(config.state.artifactDir, { recursive: true });
        const outFile = path.join(config.state.artifactDir, `screenshot-${Date.now()}.png`);
        try {
          if (config.state.platform === "darwin") {
            await execFileAsync("screencapture", ["-x", outFile], { timeout: 15000 });
          } else if (config.state.platform === "win32") {
            await runPowerShell(
              `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bitmap.Save($env:LOCAL_MCP_SCREENSHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose()
$bitmap.Dispose()
`,
              { config, timeoutMs: 15000, sta: true, env: { LOCAL_MCP_SCREENSHOT_PATH: outFile } }
            );
          } else {
            throw new Error(`Screenshot capture is not supported on ${config.state.platform}.`);
          }
          const bytes = await readFile(outFile);
          return {
            content: [
              { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
              { type: "text", text: `Captured screenshot (${bytes.length} bytes).` },
            ],
            structuredContent: { mimeType: "image/png", bytes: bytes.length },
          };
        } finally {
          await rm(outFile, { force: true }).catch(() => {});
        }
      },
    },
    {
      name: "open_target",
      title: "Open target",
      description: "Open a URL, allowed local file, folder, or application on the local computer.",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", minLength: 1, description: "URL, file/folder path, or application name." },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["target"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Opening local target", "Local target opened", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_OPEN", config.state.allowOpen, args.control_pin, authContext);
        const rawTarget = String(args.target || "").trim();
        if (!rawTarget) throw new Error("target is required.");
        const isUrl = /^https?:\/\//i.test(rawTarget);
        const resolvedTarget = isUrl
          ? rawTarget
          : rawTarget.includes("/") || rawTarget.includes("\\") || rawTarget.startsWith(".") || rawTarget.startsWith("~")
          ? await config.resolveAllowedPath(rawTarget, { mustExist: true })
          : rawTarget;

        if (config.state.platform === "darwin") {
          await execFileAsync("open", [resolvedTarget], { timeout: 10000 });
        } else if (config.state.platform === "win32") {
          await runPowerShell("Start-Process -FilePath $env:LOCAL_MCP_OPEN_TARGET", {
            config,
            timeoutMs: 10000,
            env: { LOCAL_MCP_OPEN_TARGET: resolvedTarget },
          });
        } else {
          await execFileAsync("xdg-open", [resolvedTarget], { timeout: 10000 });
        }
        const payload = { ok: true, target: resolvedTarget };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
    {
      name: "run_applescript",
      title: "Run AppleScript",
      description: "Run an AppleScript snippet on macOS for native GUI automation.",
      inputSchema: {
        type: "object",
        properties: {
          script: { type: "string", minLength: 1 },
          timeoutMs: { type: "integer", minimum: 1000, maximum: 60000 },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["script"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Running AppleScript", "AppleScript finished", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_APPLESCRIPT", config.state.allowAppleScript, args.control_pin, authContext);
        if (config.state.platform !== "darwin") {
          throw new Error("AppleScript automation is only supported on macOS.");
        }
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs ?? config.state.commandTimeoutMs) || 15000, 1000), 60000);
        const lineArgs = String(args.script || "").split("\n").flatMap((line) => ["-e", line]);
        const out = await execFileAsync("osascript", lineArgs, {
          timeout: timeoutMs,
          maxBuffer: Math.max(config.state.maxCommandOutputChars * 4, 1024 * 1024),
        });
        const payload = {
          exitCode: 0,
          stdout: truncateText(out.stdout ?? "", config.state.maxCommandOutputChars),
          stderr: truncateText(out.stderr ?? "", config.state.maxCommandOutputChars),
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
    {
      name: "run_powershell",
      title: "Run PowerShell",
      description: "Run a Windows PowerShell script when ALLOW_SHELL=1 and ALLOW_UNSAFE_SHELL=1.",
      inputSchema: {
        type: "object",
        properties: {
          script: { type: "string", minLength: 1 },
          timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
          control_pin: { type: "string", description: "Optional fallback PIN." },
        },
        required: ["script"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false },
      _meta: toolMeta("Running PowerShell", "PowerShell finished", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability(
          "ALLOW_SHELL + ALLOW_UNSAFE_SHELL",
          config.state.allowShell && config.state.allowUnsafeShell,
          args.control_pin,
          authContext
        );
        try {
          const payload = await runPowerShell(String(args.script || ""), { config, timeoutMs: args.timeoutMs });
          return okResult(JSON.stringify(payload, null, 2), payload);
        } catch (error) {
          if (error && typeof error === "object" && "stdout" in error && "stderr" in error) {
            const payload = {
              exitCode: typeof error.code === "number" ? error.code : 1,
              stdout: truncateText(error.stdout ?? "", config.state.maxCommandOutputChars),
              stderr: truncateText(error.stderr ?? String(error.message ?? ""), config.state.maxCommandOutputChars),
            };
            return okResult(JSON.stringify(payload, null, 2), payload);
          }
          throw error;
        }
      },
    },
  ];
}
