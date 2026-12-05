import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.(?:c|m)?js$/.test(file) ? [file] : [];
  });
}

const files = [...sources("bin"), ...sources("src"), ...sources("scripts"), ...sources("desktop")];
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`Syntax OK: ${files.length} files`);
