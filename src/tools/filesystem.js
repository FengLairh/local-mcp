import { appendFile, mkdir, open, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { CONTROL_SECURITY_SCHEMES, okResult, toolMeta } from "../core/protocol.js";

async function walkDirectory(dirPath, { maxDepth, includeHidden, maxEntries, assertPublicPath }) {
  const entries = [];
  let truncated = false;

  async function visit(currentDir, depth) {
    if (truncated) return;
    const dirents = await readdir(currentDir, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of dirents) {
      if (!includeHidden && dirent.name.startsWith(".")) continue;
      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }
      const fullPath = path.join(currentDir, dirent.name);
      try { assertPublicPath(fullPath); } catch { continue; }
      const relPath = path.relative(dirPath, fullPath).replaceAll("\\", "/");
      const type = dirent.isDirectory() ? "directory" : dirent.isSymbolicLink() ? "symlink" : "file";
      entries.push({ name: dirent.name, path: relPath, type });
      if (dirent.isDirectory() && depth < maxDepth) {
        await visit(fullPath, depth + 1);
      }
    }
  }

  await visit(dirPath, 1);
  return { entries, truncated };
}

export function createFilesystemTools({ config, auth }) {
  return [
    {
      name: "list_directory",
      title: "List directory",
      description: "List files and folders under LOCAL_CONTROL_ROOTS without reading contents or modifying files.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Directory to list. Relative paths resolve from server cwd." },
          depth: { type: "integer", minimum: 1, maximum: 3, description: "Recursive depth from 1 to 3." },
          includeHidden: { type: "boolean", description: "Include dotfiles and dotfolders." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Listing local directory", "Local directory listing ready"),
      async handler(args, { authContext }) {
        auth.requireReadAuth(authContext);
        const dirPath = await config.resolveAllowedPath(args.path || ".", { mustExist: true });
        const depth = Math.min(Math.max(Number(args.depth ?? 1) || 1, 1), 3);
        const includeHidden = Boolean(args.includeHidden);
        const { entries, truncated } = await walkDirectory(dirPath, {
          maxDepth: depth,
          includeHidden,
          assertPublicPath: config.assertPublicPath,
          maxEntries: config.state.maxDirectoryEntries,
        });
        const payload = { root: dirPath, count: entries.length, truncated, entries };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
    {
      name: "read_file",
      title: "Read file",
      description: "Read a UTF-8 or base64 file from LOCAL_CONTROL_ROOTS, bounded by MAX_READ_BYTES.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", minLength: 1 },
          encoding: { type: "string", enum: ["utf8", "base64"] },
          maxBytes: { type: "integer", minimum: 1, maximum: 1048576 },
        },
        required: ["path"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
      _meta: toolMeta("Reading local file", "Local file read"),
      async handler(args, { authContext }) {
        auth.requireReadAuth(authContext);
        if (!args.path || typeof args.path !== "string") {
          throw new Error("path is required.");
        }
        const filePath = await config.resolveAllowedPath(args.path, { mustExist: true });
        const encoding = args.encoding === "base64" ? "base64" : "utf8";
        const limit = Math.min(Math.max(Number(args.maxBytes ?? config.state.maxReadBytes) || config.state.maxReadBytes, 1), config.state.maxReadBytes, 1048576);

        const info = await stat(filePath);
        if (!info.isFile()) {
          throw new Error(`Target "${filePath}" is not a regular file.`);
        }
        const readSize = Math.min(info.size, limit);
        const handle = await open(filePath, "r");
        let buf;
        try {
          buf = Buffer.alloc(readSize);
          const { bytesRead } = await handle.read(buf, 0, readSize, 0);
          buf = buf.subarray(0, bytesRead);
        } finally {
          await handle.close();
        }
        const content = buf.toString(encoding);
        const payload = {
          path: filePath,
          encoding,
          size: info.size,
          bytesRead: buf.length,
          truncated: info.size > buf.length,
          content,
        };
        return okResult(content, payload);
      },
    },
    {
      name: "write_file",
      title: "Write file",
      description: "Create, overwrite, or append to a file under LOCAL_CONTROL_ROOTS.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", minLength: 1 },
          content: { type: "string" },
          mode: { type: "string", enum: ["create", "overwrite", "append"] },
          control_pin: { type: "string", description: "Optional fallback PIN when not authenticated by secret-key or OAuth." },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: false },
      _meta: toolMeta("Writing local file", "Local file write finished", CONTROL_SECURITY_SCHEMES),
      async handler(args, { authContext }) {
        auth.requireCapability("ALLOW_WRITES", config.state.allowWrites, args.control_pin, authContext);
        if (!args.path || typeof args.path !== "string") {
          throw new Error("path is required.");
        }
        const mode = args.mode || "overwrite";
        const filePath = await config.resolveAllowedPath(args.path, { mustExist: false });
        await mkdir(path.dirname(filePath), { recursive: true });
        const content = String(args.content ?? "");
        if (mode === "append") {
          await appendFile(filePath, content, "utf8");
        } else {
          await writeFile(filePath, content, { encoding: "utf8", flag: mode === "create" ? "wx" : "w" });
        }
        const payload = {
          path: filePath,
          mode,
          bytesWritten: Buffer.byteLength(content, "utf8"),
        };
        return okResult(JSON.stringify(payload, null, 2), payload);
      },
    },
  ];
}
