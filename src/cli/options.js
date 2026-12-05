import path from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";

const flags = ["resume", "daemon", "foreground", "full-control", "read-only", "help"];
export const translate = lang => (en, zh) => lang === "zh" ? zh : en;
export function options(args, env = process.env) {
  const schema = Object.fromEntries(flags.map(key => [key, { type: "boolean" }]));
  schema.help.short = "h";
  schema.version = { type: "boolean", short: "v" };
  for (const key of ["port", "lang", "root", "tunnel"]) schema[key] = { type: "string" };
  const { values, positionals } = parseArgs({ args, options: schema, allowPositionals: true });
  const lang = values.lang ?? (/^zh(?:[_@.-]|$)/i.test(env.LC_ALL || env.LANG || "") ? "zh" : "en");
  const t = translate(lang);
  if (!["en", "zh"].includes(lang)) throw Error("--lang zh|en");
  if (values.daemon && values.foreground || values["read-only"] && values["full-control"])
    throw Error(t("Conflicting options", "参数冲突"));
  if (values.tunnel !== undefined && values.tunnel !== "local") throw Error(t("Supported endpoint: local", "支持的端点: local"));
  const command = positionals.join(" ") || "start";
  if (!["start", "status", "url", "stop", "mesh install", "mesh uninstall", "service install", "service uninstall"].includes(command))
    throw Error(t("Unknown command", "未知命令"));
  const overrides = {};
  if (values.tunnel) overrides.tunnel = values.tunnel;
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
  return { command, lang, overrides, resume: values.resume, help: values.help, version: values.version,
    interactive: !positionals.length && Object.keys(values).every(key => key === "lang") };
}

export function helpText(t) {
  return [
    "LocalMCP CLI",
    t("Usage: localmcp [command] [options]", "用法: localmcp [命令] [参数]"),
    "",
    "  start                       " + t("Start MCP", "启动 MCP"),
    "  status | url | stop         " + t("Show status, print URL, or stop", "查看状态、输出地址或停止"),
    "  mesh install | mesh uninstall",
    "  service install | service uninstall",
    "",
    "  --root PATH                 " + t("Working directory", "工作目录"),
    "  --read-only | --full-control",
    "  --tunnel local              " + t("Local endpoint", "本机通道"),
    "  --port N                    " + t("Listening port", "监听端口"),
    "  --daemon | --foreground",
    "  --resume                    " + t("Use saved settings", "使用保存的配置"),
    "  --lang zh|en",
    "  -h, --help                  " + t("Show help", "查看帮助"),
    "  -v, --version               " + t("Show version", "查看版本"),
  ].join("\n");
}

export async function menu(config, t, input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const back = t("Back", "返回上一级");
  const def = t(" (default)", "（默认）");
  const stages = {
    main: ["LocalMCP CLI", [t("Automatic full-control MCP", "自动全权限 MCP") + def, t("Custom MCP", "自定义 MCP")], 1],
    mode: [t("Permissions", "权限"), [t("Read only", "只读"), t("Read and write", "文件读写"), t("Full control", "完全控制") + def], 3],
    root: [t("Directory", "目录"), [t("Entire disk /", "全盘 /") + def, t("Current directory", "当前目录"), t("Specify path", "指定路径")], 1],
    tunnel: [t("Tunnel", "通道"), [t("Local only (no authentication)", "仅本机（免鉴权）") + def], 1],
    run: [t("Run", "运行"), [t("Background", "后台常驻") + def, t("Foreground", "前台运行")], 1],
  };
  const disk = path.parse(process.cwd()).root;
  let stage = "main", mode, root, rootChoice;
  try {
    while (true) {
      if (stage === "path") {
        output.write(t("Path: ", "路径: "));
        const { value, done } = await lines.next();
        if (done) return null;
        if (value.trim() === "0") stage = "root";
        else if (value.trim()) {
          root = path.resolve(value.trim());
          stage = "tunnel";
        }
        continue;
      }
      const [heading, items, fallback] = stages[stage];
      output.write(heading + "\n" + items.map((item, i) => "  " + (i + 1) + ". " + item).join("\n") +
        "\n  0. " + (stage === "main" ? t("Exit", "退出") : back) + "\n" + t("Choose", "选择") + " [" + fallback + "]: ");
      const { value, done } = await lines.next();
      if (done) return null;
      const answer = value.trim() || String(fallback);
      if (!/^\d$/.test(answer) || Number(answer) > items.length) continue;
      const n = Number(answer);
      if (n === 0) {
        if (stage === "main") return null;
        stage = { mode: "main", root: "mode", tunnel: rootChoice === 3 ? "path" : "root", run: "tunnel" }[stage];
      } else if (stage === "main") {
        if (n === 1) return { ...config, mode: "full", root: disk, daemon: true, tunnel: "local" };
        stage = "mode";
      } else if (stage === "mode") {
        mode = ["read", "write", "full"][n - 1];
        stage = "root";
      } else if (stage === "root") {
        rootChoice = n;
        root = n === 1 ? disk : process.cwd();
        stage = n === 3 ? "path" : "tunnel";
      } else if (stage === "tunnel") stage = "run";
      else return { ...config, mode, root, daemon: n === 1, tunnel: "local" };
    }
  } finally { rl.close(); }
}
