import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const output = fs.mkdtempSync(path.join(os.tmpdir(), "localmcp-npm-"));
for (const name of ["src", "bin", "README.md", "LICENSE", "NOTICE"]) {
  fs.cpSync(path.join(root, name), path.join(output, name), {
    recursive: true,
    filter: (srcPath) => {
      const rel = path.relative(root, srcPath).replace(/\\/g, "/");
      return rel !== "bin/cua-cache" && !rel.startsWith("bin/cua-cache/");
    },
  });
}
fs.chmodSync(path.join(output, "bin/cli.js"), 0o755);
const { version, license, author, homepage, bugs, repository, engines, dependencies } = pkg;
const bin = { localmcp: "bin/cli.js", "localmcp-cli": "bin/cli.js" };
fs.writeFileSync(path.join(output, "package.json"), JSON.stringify({
  name: "localmcp-cli", version, license, author, homepage, bugs, repository, engines, dependencies, type: "module", bin,
  files: ["bin/", "src/", "README.md", "LICENSE", "NOTICE"]
}, null, 2) + "\n");
console.log(output);
