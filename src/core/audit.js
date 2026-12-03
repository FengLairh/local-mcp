import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

function auditFields({ time, tool, ok, authKind, durationMs }) {
  return { time, tool, ok, authKind, durationMs };
}

export function createAuditLogger({ auditDir, maxMemoryEvents = 200 }) {
  const actionsFile = path.join(auditDir, "actions.jsonl");
  const memoryEvents = [];
  const sseClients = new Set();

  mkdirSync(auditDir, { recursive: true });
  if (existsSync(actionsFile)) {
    try {
      const lines = readFileSync(actionsFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
      for (const line of lines.slice(-maxMemoryEvents)) {
        try {
          memoryEvents.push(auditFields(JSON.parse(line)));
        } catch {
          // Ignore corrupted lines
        }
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
    pushToMemory(safeEntry);
    try {
      await mkdir(auditDir, { recursive: true });
      await appendFile(actionsFile, `${JSON.stringify(safeEntry)}\n`, "utf8");
    } catch {
      // Keep tool calls resilient if disk logging fails transiently
    }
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
