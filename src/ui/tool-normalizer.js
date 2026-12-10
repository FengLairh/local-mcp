import path from "node:path";

const DETAIL_PRIORITY_KEYS = [
  "file_path",
  "path",
  "TargetFile",
  "AbsolutePath",
  "command",
  "cmd",
  "script",
  "CommandLine",
  "pattern",
  "query",
  "url",
  "target",
  "agent_id",
  "to_agent",
  "name",
  "title",
  "description",
  "question",
  "reason",
  "prompt",
  "message",
];

function defaultSanitize(s) {
  return String(s || "");
}

export function extractShortToolName(rawName) {
  const raw = String(rawName || "tool").trim();
  if (!raw) return "tool";
  if (raw.includes("__")) return raw.split("__").pop() || raw;
  if (raw.includes(":")) return raw.split(":").pop() || raw;
  if (raw.includes(".") && !raw.includes("/") && !raw.includes("\\")) {
    return raw.split(".").pop() || raw;
  }
  return raw;
}

export function classifyToolVariant(rawName) {
  const short = extractShortToolName(rawName);
  const n = short.toLowerCase();
  const c = n.replace(/[-_\s/]/g, "");

  if (
    c === "read" ||
    c === "readfile" ||
    c === "readimage" ||
    c === "imageview" ||
    c === "viewfile" ||
    c === "viewfileoutline" ||
    c === "viewcodeitem" ||
    c === "listdirectory" ||
    c === "listdir" ||
    c === "listprojects" ||
    c === "listsessions" ||
    c === "readsession" ||
    c === "quickoutline" ||
    c === "fastquickoutline" ||
    c === "readslices" ||
    c === "fastreadslices" ||
    c === "computerstatus" ||
    c === "getgoal" ||
    c === "schedulelist" ||
    c === "scheduleview" ||
    c === "joblist" ||
    c === "joboutput" ||
    c === "terminalread" ||
    c === "terminallist" ||
    n.endsWith("_inspect") ||
    c.endsWith("inspect") ||
    c.endsWith("inspectlist") ||
    c.endsWith("inspectquery")
  ) {
    return "read";
  }

  if (
    c === "edit" ||
    c === "editfile" ||
    c === "applypatch" ||
    c === "filechange" ||
    c === "replacefilecontent" ||
    c === "multireplacefilecontent" ||
    c === "multiedit" ||
    c === "notebookedit" ||
    c === "deletefile" ||
    c === "movefile" ||
    c === "applyedits" ||
    c === "fastapplyedits"
  ) {
    return "edit";
  }

  if (c === "write" || c === "writefile" || c === "writetofile" || c === "transferfile") {
    return "write";
  }

  if (
    c === "bash" ||
    c === "pwsh" ||
    c === "powershell" ||
    c === "cmd" ||
    c === "sh" ||
    c === "zsh" ||
    c === "shell" ||
    c === "shellcommand" ||
    c === "runshell" ||
    c === "runpowershell" ||
    c === "runcommand" ||
    c === "exec" ||
    c === "execcommand" ||
    c === "executecommand" ||
    c === "localshellcall" ||
    c === "commandexecution" ||
    c === "writestdin" ||
    c === "sendcommandinput" ||
    c === "commandstatus" ||
    c === "runinterminal" ||
    c === "terminalopen" ||
    c === "terminalwrite" ||
    c === "terminalclose" ||
    c === "codediagnostics" ||
    c === "runcode" ||
    c === "cuaruncode" ||
    c === "bashtool" ||
    c === "commandrun" ||
    c === "slashcommand" ||
    c === "runchecks" ||
    c === "fastrunchecks"
  ) {
    return "bash";
  }

  if (
    c === "grep" ||
    c === "glob" ||
    c === "searchfiles" ||
    c === "findbyname" ||
    c === "grepsearch" ||
    c === "batchsearch" ||
    c === "fastbatchsearch" ||
    c === "cachesearch"
  ) {
    return "search";
  }

  if (
    c === "websearch" ||
    c === "websearchcall" ||
    c === "webfetch" ||
    c === "searchweb" ||
    c === "readurlcontent" ||
    c === "multisearch" ||
    c === "platformsearch" ||
    c === "advancedsearch" ||
    c === "domainsearch" ||
    c === "videosearch" ||
    c === "research" ||
    c === "weather" ||
    c === "search" ||
    c === "browse"
  ) {
    return "web";
  }

  if (
    c === "subagent" ||
    c === "subagentfork" ||
    c === "subagentactivity" ||
    c === "collabagenttoolcall" ||
    n.startsWith("agent_") ||
    c === "sendmessage" ||
    c === "listagents" ||
    c === "waitagent" ||
    c === "spawnteammate" ||
    c === "workflow" ||
    c === "invokesubagent" ||
    c === "task" ||
    c === "swarm" ||
    c === "sleep"
  ) {
    return "agent";
  }

  if (
    c === "todowrite" ||
    c === "updateplan" ||
    c === "updatesteps" ||
    c === "creategoal" ||
    c === "updategoal" ||
    c === "plan"
  ) {
    return "todo";
  }

  if (
    c === "askuserquestion" ||
    c === "askquestion" ||
    c === "askuser" ||
    c === "requestuserinput" ||
    c === "userinput" ||
    c === "question" ||
    c === "approvalasked" ||
    c === "approval" ||
    c === "clarify" ||
    c === "confirm"
  ) {
    return "ask";
  }

  return "others";
}

export function parseArgsSafe(rawArgs) {
  if (!rawArgs) return { obj: null, rawText: "" };
  if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    try {
      return { obj: rawArgs, rawText: JSON.stringify(rawArgs, null, 2) };
    } catch {
      return { obj: rawArgs, rawText: "" };
    }
  }
  const str = String(rawArgs).trim();
  if (!str) return { obj: null, rawText: "" };
  if (str.startsWith("{")) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { obj: parsed, rawText: str };
      }
    } catch {}
  }
  return { obj: null, rawText: str };
}

export function formatCompactPath(filePath, cwd = "") {
  const raw = String(filePath || "").trim().replace(/^\\\\\?\\/, "");
  if (!raw) return "";
  const normRaw = raw.replace(/\\/g, "/");
  const normCwd = String(cwd || "")
    .trim()
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  if (normCwd && normRaw.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
    return normRaw.slice(normCwd.length + 1);
  }
  const parts = normRaw.split("/").filter(Boolean);
  if (parts.length <= 3) return normRaw;
  return `.../${parts.slice(-3).join("/")}`;
}

export function extractPatchMeta(patchText, cwd = "") {
  const lines = String(patchText || "").replace(/\r\n/g, "\n").split("\n");
  const files = [];
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    const m1 = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/);
    const m2 = !m1 ? line.match(/^\+\+\+\s+(?:b\/)?(.+)$/) : null;
    const target = (m1?.[1] || m2?.[1] || "").trim();
    if (target && target !== "/dev/null") {
      const cleanTarget = formatCompactPath(target, cwd);
      if (cleanTarget && !files.includes(cleanTarget)) files.push(cleanTarget);
    }
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return {
    files,
    added,
    removed,
    preview: lines.slice(0, 48).join("\n").slice(0, 1600),
  };
}

export function buildEditDiffPreview(oldStr, newStr) {
  const oldLines = String(oldStr || "").replace(/\r\n/g, "\n").split("\n");
  const newLines = String(newStr || "").replace(/\r\n/g, "\n").split("\n");
  const removed = oldStr ? oldLines.length : 0;
  const added = newStr ? newLines.length : 0;
  const previewLines = [];
  for (const l of oldLines.slice(0, 18)) previewLines.push(`-${l}`);
  if (oldLines.length > 18) previewLines.push(`... (-${oldLines.length - 18} lines)`);
  for (const l of newLines.slice(0, 22)) previewLines.push(`+${l}`);
  if (newLines.length > 22) previewLines.push(`... (+${newLines.length - 22} lines)`);
  return {
    added,
    removed,
    preview: previewLines.join("\n").slice(0, 1600),
  };
}

export function extractExitCode(outputText, metaDetail = "") {
  const combined = `${metaDetail || ""}\n${outputText || ""}`;
  const m =
    combined.match(/\[exit code:\s*(-?\d+)\]/i) ||
    combined.match(/\bexit code:\s*(-?\d+)\b/i) ||
    combined.match(/Process exited with code\s+(-?\d+)/i) ||
    combined.match(/"exit_?code"\s*:\s*(-?\d+)/i);
  if (!m) return null;
  const code = Number(m[1]);
  return Number.isFinite(code) ? code : null;
}

export function unwrapStructuredToolOutput(rawOutput) {
  if (rawOutput === null || rawOutput === undefined) {
    return { text: "", exitCode: null, durationMs: 0 };
  }
  if (typeof rawOutput === "object" && !Array.isArray(rawOutput)) {
    const outText =
      typeof rawOutput.output === "string"
        ? rawOutput.output
        : typeof rawOutput.stdout === "string"
        ? [rawOutput.stdout, rawOutput.stderr].filter(Boolean).join("\n")
        : JSON.stringify(rawOutput);
    const meta = rawOutput.metadata || rawOutput;
    const rawCode = meta.exit_code ?? meta.exitCode;
    const exitCode = rawCode !== undefined && rawCode !== null && Number.isFinite(Number(rawCode)) ? Number(rawCode) : null;
    const durSec = Number(meta.duration_seconds ?? meta.durationSeconds);
    const durMs = Number(meta.duration_ms ?? meta.durationMs);
    const durationMs = Number.isFinite(durMs) && durMs > 0 ? Math.round(durMs) : Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec * 1000) : 0;
    return { text: outText, exitCode, durationMs };
  }

  const str = String(rawOutput);
  const trimmed = str.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && ("output" in parsed || "stdout" in parsed || "metadata" in parsed)) {
        return unwrapStructuredToolOutput(parsed);
      }
    } catch {}
  }

  return { text: str, exitCode: null, durationMs: 0 };
}

export function cleanToolOutput(rawOutput, sanitize = defaultSanitize) {
  const unwrapped = unwrapStructuredToolOutput(rawOutput);
  let txt = String(unwrapped.text || "");
  if (!txt) return "";
  const contentMatch = txt.match(/<content>\n?([\s\S]*?)(?:\n?\(End of file[^\n]*\))?\s*<\/content>/i);
  if (contentMatch) txt = contentMatch[1];
  txt = sanitize(txt).trim();
  if (txt.length <= 1600) return txt;
  return `${txt.slice(0, 900)}\n...\n${txt.slice(-600)}`;
}

function summarizeInlineExecScript(code) {
  const text = String(code || "").trim();
  if (!text) return "";
  const mcpMatch = text.match(/tools\.([a-zA-Z0-9_.-]+)\s*\(/);
  if (mcpMatch) {
    const fnName = extractShortToolName(mcpMatch[1]);
    const cmdHint = text.match(/(?:script|command|cmd|action)\s*:\s*['"]([^'"]{2,90})['"]/);
    if (cmdHint) return `${fnName}: ${cmdHint[1]}`;
    return `exec -> ${fnName}()`;
  }
  const firstMeaningful = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("//") && !l.startsWith("#"));
  return (firstMeaningful || text).replace(/\s+/g, " ").slice(0, 140);
}

function formatAskStep(obj, rawText) {
  let summary = "";
  let suffix = "";
  const lines = [];

  if (Array.isArray(obj?.questions) && obj.questions.length > 0) {
    const first = obj.questions[0];
    const header = first?.header ? `[${first.header}] ` : "";
    summary = `${header}${String(first?.question || first?.prompt || "").trim()}`.slice(0, 130);
    if (obj.questions.length > 1) suffix = `${obj.questions.length} Q`;
    for (let i = 0; i < obj.questions.length; i += 1) {
      const q = obj.questions[i];
      if (!q) continue;
      const prefix = obj.questions.length > 1 ? `${i + 1}. ` : "";
      const hdr = q.header ? `[${q.header}] ` : "";
      lines.push(`${prefix}${hdr}${q.question || q.prompt || ""}`.trim());
      if (Array.isArray(q.options)) {
        for (const opt of q.options) {
          if (typeof opt === "string") {
            lines.push(`  - ${opt}`);
          } else if (opt?.label) {
            lines.push(`  - ${opt.label}${opt.description ? `: ${opt.description}` : ""}`);
          }
        }
      }
    }
  } else if (obj?.question || obj?.prompt || obj?.reason) {
    const label = obj.toolName ? `${obj.toolName}: ` : "";
    const main = String(obj.question || obj.prompt || obj.reason).trim();
    summary = `${label}${main}`.slice(0, 130);
    lines.push(`${label}${main}`);
    if (Array.isArray(obj.options)) {
      for (const opt of obj.options) {
        if (typeof opt === "string") lines.push(`  - ${opt}`);
        else if (opt?.label) lines.push(`  - ${opt.label}${opt.description ? `: ${opt.description}` : ""}`);
      }
    }
  } else if (rawText) {
    summary = rawText.replace(/\s+/g, " ").slice(0, 130);
  }

  return {
    summary,
    suffix,
    inputPreview: lines.join("\n").slice(0, 1400),
  };
}

function formatTodoStep(obj) {
  const list = Array.isArray(obj?.todos)
    ? obj.todos.map((t) => ({ text: t?.content || t?.title || t?.step || "", status: t?.status || "pending" }))
    : Array.isArray(obj?.plan)
    ? obj.plan.map((t) => ({ text: t?.step || t?.content || t?.title || "", status: t?.status || "pending" }))
    : Array.isArray(obj?.steps)
    ? obj.steps.map((t) => ({ text: t?.title || t?.content || t?.step || "", status: t?.status || "pending" }))
    : [];

  if (!list.length) return null;
  const done = list.filter((t) => t.status === "completed" || t.status === "done").length;
  const active = list.find((t) => t.status === "in_progress");
  const summary = active?.text ? String(active.text).slice(0, 110) : `${done}/${list.length}`;
  const suffix = active?.text ? `${done}/${list.length}` : "";
  const inputPreview = list
    .map((t) => {
      const mark = t.status === "completed" || t.status === "done" ? "x" : t.status === "in_progress" ? "/" : " ";
      return `[${mark}] ${t.text}`;
    })
    .join("\n")
    .slice(0, 1200);
  return { summary, suffix, inputPreview };
}

export function normalizeToolStep(raw, cwd = "", { sanitize = defaultSanitize } = {}) {
  const rawName = String(raw.name || "tool").trim();
  const shortName = extractShortToolName(rawName);
  const variant = classifyToolVariant(shortName);
  const { obj, rawText } = parseArgsSafe(raw.arguments ?? raw.detail ?? "");

  let summary = "";
  let suffix = "";
  let diffAdded = 0;
  let diffRemoved = 0;
  let inputPreview = "";
  let isDiff = false;

  if (variant === "read") {
    const p = obj?.file_path || obj?.path || obj?.AbsolutePath || obj?.DirectoryPath || obj?.Path || "";
    summary = formatCompactPath(p, cwd);
    const start = obj?.offset ?? obj?.startLine ?? obj?.StartLine;
    const limit = obj?.limit ?? obj?.maxLines;
    const end = obj?.endLine ?? obj?.EndLine ?? (start && limit ? Number(start) + Number(limit) - 1 : null);
    if (start && end) suffix = `L${start}-${end}`;
    else if (start) suffix = `L${start}+`;
  } else if (variant === "edit") {
    const patchStr = obj?.patch || (!obj && rawText.includes("*** Begin Patch") ? rawText : "");
    if (patchStr) {
      const pm = extractPatchMeta(patchStr, cwd);
      summary = pm.files.slice(0, 2).join(", ") + (pm.files.length > 2 ? ` +${pm.files.length - 2}` : "");
      diffAdded = pm.added;
      diffRemoved = pm.removed;
      inputPreview = pm.preview;
      isDiff = true;
    } else if (Array.isArray(obj?.changes) && obj.changes.length > 0) {
      const files = obj.changes.map((ch) => formatCompactPath(ch?.path || "", cwd)).filter(Boolean);
      summary = files.slice(0, 2).join(", ") + (files.length > 2 ? ` +${files.length - 2}` : "");
      const combinedDiff = obj.changes
        .map((ch) => {
          const hdr = ch?.path ? `*** Update File: ${formatCompactPath(ch.path, cwd)}\n` : "";
          return `${hdr}${ch?.diff || ""}`;
        })
        .join("\n");
      if (combinedDiff.trim()) {
        const pm = extractPatchMeta(combinedDiff, cwd);
        diffAdded = pm.added;
        diffRemoved = pm.removed;
        inputPreview = pm.preview;
        isDiff = true;
      }
    } else {
      const p = obj?.file_path || obj?.path || obj?.TargetFile || obj?.Path || "";
      summary = formatCompactPath(p, cwd);
      const oldS = obj?.old_string ?? obj?.TargetContent ?? obj?.Target ?? "";
      const newS = obj?.new_string ?? obj?.ReplacementContent ?? obj?.Replacement ?? obj?.content ?? "";
      if (oldS || newS) {
        const dm = buildEditDiffPreview(oldS, newS);
        diffAdded = dm.added;
        diffRemoved = dm.removed;
        inputPreview = dm.preview;
        isDiff = true;
      } else if (Array.isArray(obj?.edits) && obj.edits.length > 0) {
        const first = obj.edits[0];
        if (!summary && first?.path) summary = formatCompactPath(first.path, cwd);
        suffix = `${obj.edits.length} edits`;
        const dm = buildEditDiffPreview(first.old_string || first.Target || "", first.new_string || first.Replacement || "");
        diffAdded = dm.added;
        diffRemoved = dm.removed;
        inputPreview = dm.preview;
        isDiff = true;
      }
    }
  } else if (variant === "write") {
    const p = obj?.file_path || obj?.path || obj?.TargetFile || obj?.Path || "";
    summary = formatCompactPath(p, cwd);
    if (typeof obj?.content === "string" || typeof obj?.Content === "string") {
      const body = obj.content ?? obj.Content;
      diffAdded = body.split(/\r?\n/).length;
      inputPreview = body.slice(0, 1200);
    }
  } else if (variant === "bash") {
    const shortLower = shortName.toLowerCase();
    if (shortLower === "write_stdin" || shortLower === "send_command_input") {
      const chars = String(obj?.chars ?? obj?.Input ?? "").trim();
      summary = chars ? `stdin: ${chars.replace(/\s+/g, " ").slice(0, 110)}` : `stdin #${obj?.session_id ?? ""}`.trim();
      if (chars) inputPreview = chars.slice(0, 1200);
    } else if (shortLower === "exec" && !obj && rawText) {
      summary = summarizeInlineExecScript(rawText);
      inputPreview = rawText.slice(0, 1200);
    } else if (shortLower === "command_run" || shortLower === "slash_command") {
      const cmdName = String(obj?.name || "").trim();
      const cmdArgs = String(obj?.args || "").trim();
      const joined = `/${cmdName}${cmdArgs ? ` ${cmdArgs}` : ""}`.trim();
      summary = joined.slice(0, 140);
      inputPreview = joined;
    } else {
      const rawCmd =
        obj?.command ??
        obj?.cmd ??
        obj?.script ??
        obj?.CommandLine ??
        obj?.input ??
        (Array.isArray(obj?.commands) ? obj.commands.map((c) => c?.command || c).join(" && ") : "") ??
        (!obj ? rawText : "");
      const cmdStr = Array.isArray(rawCmd) ? rawCmd.join(" ") : String(rawCmd || "").trim();
      const desc = String(obj?.description || obj?.intent || obj?.toolSummary || "").trim();
      summary = (desc || cmdStr.replace(/\s+/g, " ")).slice(0, 140);
      if (cmdStr) inputPreview = `$ ${cmdStr.slice(0, 1200)}`;
    }
  } else if (variant === "search") {
    const pat = obj?.pattern || obj?.query || obj?.Pattern || obj?.Query || "";
    const target = formatCompactPath(obj?.path || obj?.SearchPath || obj?.SearchDirectory || "", cwd);
    summary = String(pat || target || obj?.toolSummary || "").slice(0, 120);
    if (pat && target) suffix = target;
  } else if (variant === "web") {
    if (Array.isArray(obj?.queries) && obj.queries.length > 0) {
      summary = obj.queries.join(", ").slice(0, 130);
    } else if (obj?.query || obj?.question) {
      summary = String(obj.query || obj.question).slice(0, 130);
    } else if (obj?.url) {
      summary = String(obj.url).replace(/^https?:\/\//i, "").slice(0, 120);
    }
  } else if (variant === "todo") {
    const formatted = formatTodoStep(obj);
    if (formatted) {
      summary = formatted.summary;
      suffix = formatted.suffix;
      inputPreview = formatted.inputPreview;
    }
  } else if (variant === "ask") {
    const formatted = formatAskStep(obj, rawText);
    summary = formatted.summary;
    suffix = formatted.suffix;
    inputPreview = formatted.inputPreview;
  } else if (variant === "agent" && shortName.toLowerCase() === "sleep") {
    const ms = Number(obj?.durationMs ?? obj?.ms ?? 0);
    summary = ms > 0 ? `wait ${Math.round(ms / 1000)}s` : "wait";
  }

  if (!summary && obj) {
    for (const k of DETAIL_PRIORITY_KEYS) {
      const val = obj[k];
      if (typeof val === "string" && val.trim()) {
        summary = val.replace(/\s+/g, " ").trim().slice(0, 130);
        break;
      } else if (Array.isArray(val) && val.length > 0 && typeof val[0] === "string") {
        summary = val.join(", ").slice(0, 130);
        break;
      }
    }
  }
  if (!summary) {
    summary = (!obj && rawText ? rawText.replace(/\s+/g, " ").slice(0, 120) : "") || shortName;
  }

  if (!inputPreview && rawText) {
    if (obj) {
      try {
        inputPreview = sanitize(JSON.stringify(obj, null, 2)).slice(0, 1200);
      } catch {
        inputPreview = sanitize(rawText).slice(0, 1200);
      }
    } else {
      inputPreview = sanitize(rawText).slice(0, 1200);
    }
  } else if (inputPreview) {
    inputPreview = sanitize(inputPreview);
  }

  const unwrapped = unwrapStructuredToolOutput(raw.output || "");
  const outputPreview = cleanToolOutput(unwrapped.text, sanitize);
  const exitCode =
    raw.exitCode !== undefined && raw.exitCode !== null
      ? Number(raw.exitCode)
      : unwrapped.exitCode !== null
      ? unwrapped.exitCode
      : extractExitCode(unwrapped.text, raw.metaDetail || "");

  const durationMs =
    Number.isFinite(raw.durationMs) && raw.durationMs > 0
      ? Math.round(raw.durationMs)
      : unwrapped.durationMs > 0
      ? unwrapped.durationMs
      : 0;

  let status = raw.status || "ok";
  if (raw.isError || (exitCode !== null && exitCode !== 0)) {
    status = "error";
  }

  return {
    stepKind: "tool",
    id: String(raw.id || ""),
    name: shortName,
    variant,
    summary: sanitize(summary),
    suffix: sanitize(suffix),
    diffAdded,
    diffRemoved,
    exitCode,
    durationMs,
    status,
    isDiff,
    inputPreview,
    outputPreview,
    time: raw.time || "",
  };
}

function extractTextFromContentParts(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (!part) return "";
        if (typeof part === "string") return part;
        if (typeof part.text === "string") return part.text;
        if (typeof part.content === "string") return part.content;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (typeof content.text === "string") return content.text;
  return "";
}

export function convertCodexHistoryItems(rows, cwd = "", { sanitize = defaultSanitize, stripInjectedXml = (s) => s } = {}) {
  const rawItems = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    let item = null;
    try {
      item = typeof row.item_json === "string" ? JSON.parse(row.item_json) : row.item_json || row;
    } catch {
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const type = String(item.type || row.item_type || "");
    const tsMs = Number(row.created_at_ms || item.createdAtMs || 0);
    const time = tsMs > 0 ? new Date(tsMs).toISOString() : "";

    if (type === "userMessage") {
      const txt = stripInjectedXml(extractTextFromContentParts(item.content || item.text));
      if (txt) rawItems.push({ kind: "user", text: txt, time });
    } else if (type === "agentMessage") {
      const txt = stripInjectedXml(String(item.text || extractTextFromContentParts(item.content) || ""));
      if (txt) {
        rawItems.push({
          kind: "assistant",
          text: txt,
          isStageReply: item.phase === "commentary",
          time,
        });
      }
    } else if (type === "reasoning") {
      const parts = [];
      if (Array.isArray(item.summary)) {
        for (const s of item.summary) {
          if (typeof s === "string" && s.trim()) parts.push(s.trim());
          else if (typeof s?.text === "string" && s.text.trim()) parts.push(s.text.trim());
        }
      }
      if (Array.isArray(item.content)) {
        for (const c of item.content) {
          if (typeof c === "string" && c.trim()) parts.push(c.trim());
          else if (typeof c?.text === "string" && c.text.trim()) parts.push(c.text.trim());
        }
      }
      if (parts.length > 0) {
        rawItems.push({ kind: "thinking", text: parts.join("\n"), time });
      }
    } else if (type === "commandExecution") {
      const exitCode = item.exitCode ?? item.exit_code ?? null;
      const durMs =
        Number(item.durationMs || 0) ||
        (Number(row.completed_at_ms) > Number(row.started_at_ms) ? Number(row.completed_at_ms) - Number(row.started_at_ms) : 0);
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: "command_execution",
          arguments: { command: item.command || item.cmd || "", cwd: item.cwd || cwd },
          output: item.aggregatedOutput || item.output || item.stdout || "",
          exitCode: exitCode !== null && exitCode !== undefined ? Number(exitCode) : null,
          durationMs: durMs,
          status: item.status === "failed" || item.status === "declined" ? "error" : "ok",
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "fileChange") {
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: "file_change",
          arguments: { changes: Array.isArray(item.changes) ? item.changes : [] },
          status: item.status === "failed" ? "error" : "ok",
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "mcpToolCall") {
      const toolLabel = item.tool || item.name || "mcp_tool";
      const out =
        typeof item.result === "string"
          ? item.result
          : item.result?.content
          ? extractTextFromContentParts(item.result.content)
          : item.error
          ? typeof item.error === "string"
            ? item.error
            : JSON.stringify(item.error)
          : "";
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: toolLabel,
          arguments: item.arguments || {},
          output: out,
          isError: item.status === "failed" || Boolean(item.error),
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "webSearch") {
      const queries = Array.isArray(item.action?.queries) ? item.action.queries : item.query ? [item.query] : [];
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: "web_search",
          arguments: { queries, query: item.query || "" },
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "imageView") {
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: "image_view",
          arguments: { path: item.path || "" },
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "sleep") {
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: "sleep",
          arguments: { durationMs: item.durationMs || 0 },
          durationMs: Number(item.durationMs || 0),
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    } else if (type === "subAgentActivity" || type === "collabAgentToolCall") {
      const step = normalizeToolStep(
        {
          id: item.id || "",
          name: type,
          arguments: {
            tool: item.tool || item.kind || "",
            path: item.agentPath || "",
            prompt: item.prompt || "",
          },
          status: item.status === "failed" ? "error" : "ok",
          time,
        },
        cwd,
        { sanitize }
      );
      rawItems.push({ kind: "tool", ...step });
    }
  }
  return rawItems;
}

export function convertDshExtraEvent(obj, { cwd = "", toolMap = null, sanitize = defaultSanitize } = {}) {
  if (!obj || typeof obj !== "object") return null;
  const t = obj.time ? new Date(obj.time).toISOString() : "";

  if (obj.type === "command/run" && obj.data) {
    const callId = String(obj.data.commandId || `cmd-${obj.seq || Date.now()}`);
    const step = normalizeToolStep(
      {
        id: callId,
        name: "command_run",
        arguments: { name: obj.data.name || "", args: obj.data.args || "" },
        time: t,
      },
      cwd,
      { sanitize }
    );
    if (toolMap) toolMap.set(callId, step);
    return { kind: "tool", ...step };
  }

  if (obj.type === "command/done" && obj.data && toolMap) {
    const callId = String(obj.data.commandId || "");
    const target = callId ? toolMap.get(callId) : null;
    if (target) {
      const out = obj.data.output || obj.data.message || obj.data.error || "";
      if (out) target.outputPreview = cleanToolOutput(out, sanitize);
      if (obj.data.ok === false || obj.data.error) target.status = "error";
    }
    return null;
  }

  if (obj.type === "approval/asked" && obj.data) {
    const callId = String(obj.data.id || obj.data.callId || `appr-${obj.seq || Date.now()}`);
    const step = normalizeToolStep(
      {
        id: callId,
        name: "approval_asked",
        arguments: {
          toolName: obj.data.toolName || "",
          reason: obj.data.reason || "Approval requested",
        },
        time: t,
      },
      cwd,
      { sanitize }
    );
    if (toolMap) toolMap.set(callId, step);
    return { kind: "tool", ...step };
  }

  if (obj.type === "approval/decided" && obj.data && toolMap) {
    const callId = String(obj.data.id || obj.data.callId || "");
    const target = callId ? toolMap.get(callId) : null;
    if (target) {
      const decision = String(obj.data.decision || obj.data.outcome || obj.data.approved || "").trim();
      if (decision) target.outputPreview = sanitize(decision);
      if (/deny|reject|cancel|false/i.test(decision)) target.status = "error";
    }
    return null;
  }

  if (obj.type === "todo/write" && Array.isArray(obj.data?.todos)) {
    const step = normalizeToolStep(
      {
        id: `todo-${obj.seq || Date.now()}`,
        name: "todo_write",
        arguments: { todos: obj.data.todos },
        time: t,
      },
      cwd,
      { sanitize }
    );
    return { kind: "tool", ...step };
  }

  return null;
}

export function buildPathDisplayLabel(dirPath) {
  const clean = String(dirPath || "").trim().replace(/^\\\\\?\\/, "");
  if (!clean) return "";
  return path.basename(clean) || clean;
}
