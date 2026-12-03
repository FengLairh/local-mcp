import { childEnvironment } from "../core/config.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";

const execFileAsync = promisify(execFile);
const MAX_DIAGNOSTICS = 200;

async function execTool(argv, cwd, timeoutMs) {
  try {
    const result = await execFileAsync(argv[0], argv.slice(1), {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: childEnvironment(),
    });
    return { exitCode: 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    if (error && typeof error === "object" && "stdout" in error) {
      return {
        exitCode: typeof error.code === "number" ? error.code : 1,
        stdout: error.stdout ?? "",
        stderr: error.stderr ?? String(error.message ?? ""),
      };
    }
    throw error;
  }
}

function parseTsc(output) {
  const findings = [];
  const rx = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+([^:\s]+):\s+(.*)$/;
  for (const line of String(output || "").split(/\r?\n/)) {
    const m = line.match(rx);
    if (m) {
      findings.push({
        file: m[1],
        line: Number(m[2]),
        column: Number(m[3]),
        severity: m[4],
        code: m[5],
        message: m[6],
        source: "tsc",
      });
    }
  }
  return findings;
}

function parseEslint(text) {
  try {
    return JSON.parse(text).flatMap((entry) =>
      (entry.messages || []).map((msg) => ({
        file: entry.filePath,
        line: msg.line ?? 1,
        column: msg.column ?? 1,
        severity: msg.severity === 2 ? "error" : "warning",
        code: String(msg.ruleId ?? ""),
        message: msg.message,
        source: "eslint",
      }))
    );
  } catch {
    return [];
  }
}

function parseRuff(text) {
  try {
    return JSON.parse(text).map((item) => ({
      file: item.filename ?? "",
      line: item.location?.row ?? item.row ?? 1,
      column: item.location?.column ?? item.column ?? 1,
      severity: String(item.code ?? "").startsWith("E") ? "error" : "warning",
      code: String(item.code ?? ""),
      message: item.message ?? "",
      source: "ruff",
    }));
  } catch {
    return [];
  }
}

export function createDiagnosticsTools({ config, auth }) {
  return [
    {
      name: "code_diagnostics",
      title: "Code diagnostics",
      description:
        "Run local project checkers (tsc, ESLint, ruff) on a project folder and return structured diagnostics: file, line, severity, code, message.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Project folder to inspect. Relative paths resolve from server cwd." },
          timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Checking project code diagnostics", "Code diagnostics ready", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_SHELL", config.state.allowShell, args.control_pin, authContext);
        const projectPath = await config.resolveAllowedPath(args.path || ".", { mustExist: true });
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs ?? 60000) || 60000, 1000), 120000);
        const checks = [];
        const diagnostics = [];

        const runOne = async (name, argv, parser) => {
          try {
            const res = await execTool(argv, projectPath, timeoutMs);
            const parsed = parser(res.stdout);
            checks.push({ name, ran: true, detail: `${parsed.length} finding(s), exit code ${res.exitCode}` });
            for (const item of parsed) {
              if (diagnostics.length >= MAX_DIAGNOSTICS) break;
              diagnostics.push(item);
            }
          } catch (error) {
            checks.push({ name, ran: false, detail: error instanceof Error ? error.message : String(error) });
          }
        };

        const tscBin = path.join(projectPath, "node_modules", "typescript", "bin", "tsc");
        const eslintBin = path.join(projectPath, "node_modules", "eslint", "bin", "eslint.js");
        if (existsSync(path.join(projectPath, "package.json")) && existsSync(tscBin)) {
          await runOne("tsc", [process.execPath, tscBin, "--noEmit", "--pretty", "false"], parseTsc);
        } else {
          checks.push({ name: "tsc", ran: false, detail: "TypeScript not installed in this project." });
        }

        if (existsSync(eslintBin)) {
          await runOne("eslint", [process.execPath, eslintBin, "-f", "json", "."], parseEslint);
        } else {
          checks.push({ name: "eslint", ran: false, detail: "ESLint not installed in this project." });
        }

        const hasRuff =
          existsSync(path.join(projectPath, "ruff.toml")) ||
          existsSync(path.join(projectPath, ".ruff.toml")) ||
          existsSync(path.join(projectPath, "pyproject.toml"));
        if (hasRuff) {
          await runOne("ruff", ["python", "-m", "ruff", "check", "--output-format", "json", "."], parseRuff);
        } else {
          checks.push({ name: "ruff", ran: false, detail: "No ruff.toml or pyproject.toml found." });
        }

        const payload = {
          path: projectPath,
          checks,
          diagnostics,
          truncated: diagnostics.length >= MAX_DIAGNOSTICS,
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
  ];
}
