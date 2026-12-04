import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

function auditFields({ time, tool, ok, authKind, durationMs }) {
  return { time, tool, ok, authKind, durationMs };
}

function formatLegacyBridgeLine(entry) {
  const authLabel =
    entry.authKind === "secret-key"
      ? "密钥鉴权"
      : entry.authKind === "oauth"
      ? "OAuth"
      : entry.authKind || "";
  const parts = [];
  if (entry.ok === false) parts.push("调用失败");
  if (typeof entry.durationMs === "number") parts.push(`${entry.durationMs}ms`);
  if (authLabel) parts.push(authLabel);
  return JSON.stringify({
    ...entry,
    status: entry.ok === false ? "error" : "ok",
    target: parts.join(" · "),
  });
}

export function createAuditLogger({ auditDir, maxMemoryEvents = 200 }) {
  const actionsFile = path.join(auditDir, "actions.jsonl");
  const legacyEventsFile = path.join(auditDir, "events.jsonl");
  const memoryEvents = [];
  const sseClients = new Set();

  mkdirSync(auditDir, { recursive: true });
  if (existsSync(actionsFile)) {
    try {
      const lines = readFileSync(actionsFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
      const parsedTail = [];
      for (const line of lines.slice(-Math.max(maxMemoryEvents, 300))) {
        try {
          parsedTail.push(auditFields(JSON.parse(line)));
        } catch {
          // Ignore corrupted lines
        }
      }
      memoryEvents.push(...parsedTail.slice(-maxMemoryEvents));
      // Bridge for <= v0.0.8 in-memory RuntimeManager during zero-drop in-place hot-updates
      if (!existsSync(legacyEventsFile) && parsedTail.length > 0) {
        writeFileSync(
          legacyEventsFile,
          `${parsedTail.map(formatLegacyBridgeLine).join("\n")}\n`,
          "utf8"
        );
      }
    } catch {
      // Non-fatal startup read error
    }
  }

  function pushToMemory(record) {
    memoryEvents.push(record);
    if (memoryEvents.length > maxMemoryEvents) {
      memoryEvents.splice(0, memoryEvents.length - maxMemoryEvents);
    }
    const payload = `data: ${JSON.stringify(record)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  async function record(entry) {
    const safeEntry = auditFields({
      time: new Date().toISOString(),
      ...entry,
    });
    try {
      await mkdir(auditDir, { recursive: true });
      await appendFile(actionsFile, `${JSON.stringify(safeEntry)}\n`, "utf8");
      await appendFile(legacyEventsFile, `${formatLegacyBridgeLine(safeEntry)}\n`, "utf8");
    } catch {
      // Keep tool calls resilient if disk logging fails transiently
    }
    pushToMemory(safeEntry);
  }

  function addSseClient(res) {
    sseClients.add(res);
  }

  function removeSseClient(res) {
    sseClients.delete(res);
  }

  function recent(limit = 100) {
    return memoryEvents.slice(-Math.max(1, limit));
  }

  return {
    record,
    addSseClient,
    removeSseClient,
    recent,
  };
}
