import path from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";

const flags = ["resume", "daemon", "foreground", "full-control", "read-only", "help"];
export const translate = lang => (en, zh) => lang === "zh" ? zh : en;
export function options(args, env = process.env) {
  const schema = Object.fromEntries(flags.map(key => [key, { type: "boolean" }]));
  for (const key of ["port", "lang", "root", "tunnel"]) schema[key] = { type: "string" };
  const { values, positionals } = parseArgs({ args, options: schema, allowPositionals: true });
  const lang = values.lang ?? (/^zh(?:[_@.-]|$)/i.test(env.LC_ALL || env.LANG || "") ? "zh" : "en");
  const t = translate(lang);
  if (!["en", "zh"].includes(lang)) throw Error("--lang zh|en");
  if (values.daemon && values.foreground || values["read-only"] && values["full-control"])
    throw Error(t("Conflicting options", "参数冲突"));
  if (values.tunnel && values.tunnel !== "local") throw Error(t("Supported endpoint: local", "支持的端点: local"));
  const command = positionals.join(" ") || "start";
  if (!["start", "status", "url", "stop", "mesh install", "mesh uninstall", "service install", "service uninstall"].includes(command))
    throw Error(t("Unknown command", "未知命令"));
  const overrides = {};
  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!/^\d+$/.test(values.port) || port < 1 || port > 65535) throw Error("--port 1..65535");
    overrides.port = port;
  }
  if (values.root !== undefined) {
    if (!values.root.trim()) throw Error("--root <path>");
    overrides.root = path.resolve(values.root);
  }
  if (values.daemon || values.foreground) overrides.daemon = !!values.daemon;
  if (values["read-only"] || values["full-control"]) overrides.mode = values["read-only"] ? "read" : "full";
  return { command, lang, overrides, resume: values.resume, help: values.help,
    interactive: !positionals.length && Object.keys(values).every(key => key === "lang") };
}

export async function menu(config, t) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  async function choice(items) {
    console.log(items.map((item, i) => (i + 1) + ") " + item).join("\n"));
    while (true) {
      const input = (await rl.question("[1] > ")).trim() || "1";
      if (/^\d+$/.test(input) && Number(input) >= 1 && Number(input) <= items.length) return Number(input);
    }
  }
  try {
    if (await choice([t("Local full control", "本机全权限 MCP"), t("Custom MCP", "自定义 MCP")]) === 1)
      return { ...config, mode: "full", root: path.parse(process.cwd()).root };
    const mode = ["read", "write", "full"][await choice([t("Read only", "只读"), t("Read and write", "文件读写"), t("Full control", "完全控制")]) - 1];
    const scope = await choice([t("Current directory", "当前目录"), t("Entire disk", "全盘"), t("Enter a directory", "手动指定目录")]);
    let root = process.cwd();
    if (scope === 2) root = path.parse(root).root;
    if (scope === 3) root = path.resolve(await rl.question(t("Directory > ", "目录 > ")));
    const daemon = await choice([t("Background", "后台常驻"), t("Foreground", "前台运行")]) === 1;
    return { ...config, mode, root, daemon };
  } finally { rl.close(); }
}
