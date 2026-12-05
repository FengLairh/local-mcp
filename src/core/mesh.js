import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const name = "localmcp-mesh";
const targets = new Set(["claude", "workbuddy", "dsh"]);
const files = {
  "SKILL.md": `---
name: localmcp-mesh
description: Discover local agents, dispatch a requested task and read its receipt through LocalMCP.
---
Set LOCALMCP_URL to the address copied from LocalMCP. Keep any tunnel key private.
Run node mesh.mjs list in this skill directory. Choose a registered target or available engine.
For a user-requested assignment run node mesh.mjs dispatch TARGET "task text".
Use the returned task.taskId with node mesh.mjs result TASK_ID to read the receipt.
A queued task is pending until the recipient reports completion.
`,
  "mesh.mjs": `const [action, target, prompt] = process.argv.slice(2);
const operations = {
  list: ["agent_list", {}],
  dispatch: ["agent_dispatch", { target, prompt }],
  result: ["agent_result", { task_id: target }],
};
if (!Object.hasOwn(operations, action) || (action !== "list" && !target) || (action === "dispatch" && !prompt)) {
  throw Error("Use list, dispatch TARGET PROMPT, or result TASK_ID");
}
const [name, args] = operations[action];
const version = "2026-07-28";
const response = await fetch(process.env.LOCALMCP_URL, {
  method: "POST", redirect: "error",
  headers: { "content-type": "application/json", "mcp-name": name, "mcp-method": "tools/call", "mcp-protocol-version": version },
  body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/call", params: {
    name, arguments: args, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} }
  } }),
});
if (!response.ok) throw Error("LocalMCP HTTP " + response.status);
const data = await response.json();
if (data.error || data.result?.isError) process.exitCode = 1;
console.log(JSON.stringify(data.error || data.result?.structuredContent || data.result, null, 2));
`,
};

const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const primary = (dir, home) => path.resolve(dir || path.join(home, ".agents", "skills"), name);
function owned(dir) {
  return (
    stat(dir)?.isDirectory() &&
    !stat(dir).isSymbolicLink() &&
    Object.entries(files).every(([key, value]) => {
      const file = path.join(dir, key);
      return stat(file)?.isFile() && fs.readFileSync(file, "utf8") === value;
    })
  );
}
function same(a, b) {
  return path.relative(fs.realpathSync(a), fs.realpathSync(b)) === "";
}
export function meshInstalled(dir, home = os.homedir()) {
  return Boolean(owned(primary(dir, home)));
}
export function installMesh(dir, selection = [], home = os.homedir()) {
  const dest = primary(dir, home);
  if (selection.some((id) => !targets.has(id))) throw Error("Unknown mesh target");
  const created = [];
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!stat(dest)) {
      fs.mkdirSync(dest);
      created.push([dest, true]);
      for (const [key, value] of Object.entries(files)) {
        const file = path.join(dest, key);
        fs.writeFileSync(file, value, { flag: "wx" });
        created.push([file, false]);
      }
    } else if (!owned(dest)) throw Error("目录中已有同名技能: " + dest);
    for (const id of new Set(selection)) {
      const parent = path.join(home, "." + id, "skills");
      fs.mkdirSync(parent, { recursive: true });
      if (same(parent, path.dirname(dest))) continue;
      const link = path.join(parent, name);
      if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, dest)) continue;
      fs.symlinkSync(fs.realpathSync(dest), link, process.platform === "win32" ? "junction" : "dir");
      created.push([link, false]);
    }
  } catch (error) {
    for (const [file, directory] of created.reverse()) {
      if (directory) fs.rmdirSync(file);
      else fs.unlinkSync(file);
    }
    throw error;
  }
}
export function uninstallMesh(dir, home = os.homedir()) {
  const dest = primary(dir, home);
  if (!owned(dest) || fs.readdirSync(dest).length !== Object.keys(files).length)
    throw Error("技能目录内容已变化: " + dest);
  for (const id of targets) {
    const link = path.join(home, "." + id, "skills", name);
    if (stat(link)?.isSymbolicLink() && fs.existsSync(link) && same(link, dest)) fs.unlinkSync(link);
  }
  for (const key of Object.keys(files)) fs.unlinkSync(path.join(dest, key));
  fs.rmdirSync(dest);
}
