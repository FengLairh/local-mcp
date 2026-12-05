#!/usr/bin/env node
import { options, translate, menu } from "../src/cli/options.js";
import { configFor, manage, start } from "../src/cli/runtime.js";
import { installMesh, uninstallMesh } from "../src/core/mesh.js";
import { service } from "../src/cli/service.js";

try {
  const opts = options(process.argv.slice(2));
  const t = translate(opts.lang);
  if (opts.help) console.log(t("Local MCP command line", "本机 MCP 命令行") +
    "\nlocalmcp [--root PATH] [--full-control|--read-only] [--tunnel local] [--port N] [--daemon|--foreground] [--resume] [--lang zh|en]" +
    "\nlocalmcp status|url|stop|mesh install|mesh uninstall|service install|service uninstall");
  else if (opts.command.startsWith("mesh ")) {
    if (opts.command === "mesh install") installMesh();
    else uninstallMesh();
    console.log(t("Done", "已完成"));
  } else if (opts.command.startsWith("service ")) service(opts.command, t);
  else if (opts.command !== "start") await manage(opts.command, t);
  else {
    let config = process.send ? await new Promise(resolve => process.once("message", resolve)) : configFor(opts, t);
    if (opts.interactive && process.stdin.isTTY && !process.send) config = await menu(config, t);
    await start(config, opts.lang, t);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
