#!/usr/bin/env node
import "../src/core/require-node24.js";
import { options, translate, menu, helpText } from "../src/cli/options.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { redirectDaemonLog } from "../src/core/bounded-log.js";
import { configFor, manage, running, start, home } from "../src/cli/runtime.js";
import { installMesh, uninstallMesh } from "../src/core/mesh.js";
import { service } from "../src/cli/service.js";

try {
  if (process.send) redirectDaemonLog(path.join(home, "cli.log"));
  const opts = options(process.argv.slice(2));
  const t = translate(opts.lang);
  if (opts.help) console.log(helpText(t));
  else if (opts.version) console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  else if (opts.command.startsWith("mesh ")) {
    if (opts.command === "mesh install") installMesh();
    else uninstallMesh();
    console.log(t("Done", "已完成", "完了"));
  } else if (opts.command.startsWith("service ")) service(opts.command, t);
  else if (opts.command !== "start") await manage(opts.command, t);
  else {
    let config = process.send ? await new Promise(resolve => process.once("message", resolve)) : configFor(opts, t);
    if (opts.interactive && !process.send) {
      const active = await running();
      config = await menu(config, t, process.stdin, process.stdout, { running: Boolean(active) });
    }
    if (config?.action === "stop") await manage("stop", t);
    else if (config) await start(config, opts.lang, t);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
