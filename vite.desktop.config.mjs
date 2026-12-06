import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const rendererSrcDir = path.join(rootDir, "desktop", "renderer-src");

export default defineConfig({
  root: rendererSrcDir,
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": rendererSrcDir,
    },
  },
  build: {
    outDir: path.join(rootDir, "desktop", "renderer-dist"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("framer-motion")) return "vendor-motion";
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("radix-ui") || id.includes("@radix-ui")) return "vendor-radix";
          if (id.includes("react-dom") || id.includes(`${path.sep}react${path.sep}`)) return "vendor-react";
          return undefined;
        },
      },
    },
  },
});
