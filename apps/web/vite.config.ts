import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig } from "vite";
import type { Plugin } from "vite";

import { isPrecached } from "./src/pwa/precache.ts";

// The Rust server owns /api; in development Vite proxies to it.
const SERVER = process.env["DRAWTRAIL_SERVER"] ?? "http://127.0.0.1:4780";

const SERVICE_WORKER = "sw.js";

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * Builds the service worker (`src/sw/sw.ts`) into `dist/sw.js` after the app itself, with the
 * list of the build's files and a version made from their contents written in. One self-contained
 * script at a fixed address, as a service worker has to be. Production builds only: the
 * development server has no worker, so hot reload is never behind a cache.
 */
function serviceWorker(): Plugin {
  let root = "";
  let outDir = "";
  return {
    name: "drawtrail:service-worker",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const files = filesUnder(outDir)
        .filter((path) => relative(outDir, path) !== SERVICE_WORKER)
        .sort();
      const hash = createHash("sha256");
      const precache: string[] = [];
      for (const path of files) {
        const url = `/${relative(outDir, path).split(sep).join("/")}`;
        // The version covers every file, stored or not: any change to the build installs a new worker.
        hash.update(url).update(readFileSync(path));
        if (isPrecached(url)) precache.push(url);
      }
      await build({
        configFile: false,
        root,
        publicDir: false,
        logLevel: "warn",
        define: {
          __PRECACHE__: JSON.stringify(precache),
          __VERSION__: JSON.stringify(hash.digest("hex").slice(0, 16)),
        },
        build: {
          outDir,
          emptyOutDir: false,
          lib: { entry: resolve(root, "src/sw/sw.ts"), formats: ["iife"], name: "drawtrailServiceWorker", fileName: () => SERVICE_WORKER },
        },
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  // `changeOrigin` sends the server's own Host; `xfwd` keeps the browser's in X-Forwarded-Host,
  // which the server's Origin check compares with the page's origin (localhost:5173).
  server: { proxy: { "/api": { target: SERVER, changeOrigin: true, xfwd: true } } },
});
