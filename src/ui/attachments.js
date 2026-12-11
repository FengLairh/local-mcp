import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { isPathInside } from "../core/config.js";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_ATTACHMENTS_PER_MESSAGE = 12;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

const MIME_EXT_MAP = {
  "image/webp": ".webp",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "application/pdf": ".pdf",
};

const SAFE_INLINE_IMAGE_MIMES = new Set([
  "image/webp",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
]);

export function sanitizeSessionBucket(sessionId) {
  const raw = String(sessionId || "").trim() || "default";
  const slug = raw
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "session";
  const hash = createHash("sha256").update(raw, "utf8").digest("hex").slice(0, 12);
  return `${slug}-${hash}`;
}

export function sanitizeAttachmentFileName(rawName, mimeType = "") {
  const normalized = String(rawName || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  const stripped = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/^\.+/, "");
  const cleanMime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const fallbackExt = MIME_EXT_MAP[cleanMime] || "";
  if (!stripped || /^\.?env(?:\.|$)/i.test(stripped)) {
    return `attachment${fallbackExt || ".bin"}`;
  }
  const parsed = path.posix.parse(stripped);
  const ext = parsed.ext.slice(0, 16) || fallbackExt;
  const stem = (parsed.name || "attachment").slice(0, 64);
  const combined = `${stem}${ext}`;
  return /^\.?env(?:\.|$)/i.test(combined) ? `file_${combined}` : combined;
}

export function classifyAttachmentKind(mimeType = "", fileName = "") {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  const ext = path.extname(String(fileName || "")).toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(ext)) {
    return "image";
  }
  return "file";
}

export function isSafeInlinePreviewMime(mimeType = "") {
  const mime = String(mimeType || "").split(";")[0].trim().toLowerCase();
  return SAFE_INLINE_IMAGE_MIMES.has(mime);
}

export function createAttachmentStore({
  homeDir = os.homedir(),
  attachmentsDir = "",
  maxBytes = MAX_ATTACHMENT_BYTES,
  ttlMs = DEFAULT_TTL_MS,
} = {}) {
  const rootDir = path.resolve(attachmentsDir || path.join(homeDir || os.homedir(), ".local-mcp", "attachments"));
  const registry = new Map();
  let lastPruneAt = 0;

  async function pruneExpiredIfNeeded() {
    const now = Date.now();
    if (now - lastPruneAt < 10 * 60 * 1000) return;
    lastPruneAt = now;
    try {
      if (!existsSync(rootDir)) return;
      const buckets = await readdir(rootDir, { withFileTypes: true });
      for (const b of buckets) {
        if (!b.isDirectory()) continue;
        const bPath = path.join(rootDir, b.name);
        if (!isPathInside(rootDir, bPath)) continue;
        try {
          const entries = await readdir(bPath, { withFileTypes: true });
          let remaining = entries.length;
          for (const ent of entries) {
            const fPath = path.join(bPath, ent.name);
            const st = await stat(fPath).catch(() => null);
            if (st && now - st.mtimeMs > ttlMs) {
              await rm(fPath, { recursive: true, force: true }).catch(() => {});
              remaining -= 1;
            }
          }
          if (remaining <= 0) {
            await rm(bPath, { recursive: true, force: true }).catch(() => {});
          }
        } catch {}
      }
    } catch {}
  }

  async function saveAttachment({ sessionId = "", name = "", mimeType = "application/octet-stream", buffer }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error("Attachment payload is empty.");
    }
    if (buffer.length > maxBytes) {
      const err = new RangeError(`Attachment exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`);
      err.statusCode = 413;
      throw err;
    }

    const bucket = sanitizeSessionBucket(sessionId);
    const cleanMime = String(mimeType || "application/octet-stream").split(";")[0].trim().toLowerCase() || "application/octet-stream";
    const safeName = sanitizeAttachmentFileName(name, cleanMime);
    const id = `att_${randomBytes(8).toString("hex")}`;
    const targetDir = path.resolve(rootDir, bucket);
    const targetPath = path.resolve(targetDir, `${id}-${safeName}`);

    if (!isPathInside(rootDir, targetDir) || !isPathInside(rootDir, targetPath)) {
      const err = new Error("Attachment path escapes sandbox.");
      err.statusCode = 403;
      throw err;
    }

    await mkdir(targetDir, { recursive: true });
    await writeFile(targetPath, buffer);
    void pruneExpiredIfNeeded();

    const kind = classifyAttachmentKind(cleanMime, safeName);
    const record = {
      id,
      sessionId: String(sessionId || ""),
      bucket,
      name: safeName,
      mimeType: cleanMime,
      size: buffer.length,
      kind,
      path: targetPath,
      previewUrl: `/api/ui/attachments/file?id=${encodeURIComponent(id)}`,
      createdAt: Date.now(),
    };
    registry.set(id, record);
    return record;
  }

  async function getAttachment(rawId) {
    const id = String(rawId || "").trim();
    if (!/^att_[a-f0-9]{16}$/.test(id)) return null;
    const cached = registry.get(id);
    if (cached && isPathInside(rootDir, cached.path) && existsSync(cached.path)) {
      return cached;
    }
    if (!existsSync(rootDir)) return null;
    const buckets = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
    const prefix = `${id}-`;
    for (const b of buckets) {
      if (!b.isDirectory()) continue;
      const bPath = path.resolve(rootDir, b.name);
      if (!isPathInside(rootDir, bPath)) continue;
      const files = await readdir(bPath, { withFileTypes: true }).catch(() => []);
      for (const f of files) {
        if (!f.isFile() || !f.name.startsWith(prefix)) continue;
        const full = path.resolve(bPath, f.name);
        if (!isPathInside(rootDir, full)) continue;
        const st = await stat(full).catch(() => null);
        if (!st) continue;
        const name = f.name.slice(prefix.length) || "attachment";
        const kind = classifyAttachmentKind("", name);
        const rec = {
          id,
          sessionId: "",
          bucket: b.name,
          name,
          mimeType: "application/octet-stream",
          size: st.size,
          kind,
          path: full,
          previewUrl: `/api/ui/attachments/file?id=${encodeURIComponent(id)}`,
          createdAt: st.mtimeMs,
        };
        registry.set(id, rec);
        return rec;
      }
    }
    return null;
  }

  async function resolveAttachments(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const resolved = [];
    const seen = new Set();
    for (const item of items.slice(0, MAX_ATTACHMENTS_PER_MESSAGE)) {
      const id = typeof item === "string" ? item.trim() : String(item?.id || "").trim();
      if (!id || seen.has(id)) continue;
      const rec = await getAttachment(id);
      if (!rec) continue;
      seen.add(id);
      resolved.push(rec);
    }
    return resolved;
  }

  return {
    rootDir,
    saveAttachment,
    getAttachment,
    resolveAttachments,
  };
}
