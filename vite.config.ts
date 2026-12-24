import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The preview sends the same headers as the real site, so the browser tests check them too.
const lines = readFileSync(new URL("public/_headers", import.meta.url), "utf8").matchAll(/^\s+([\w-]+): (.+)$/gm);
const headers = Object.fromEntries(Array.from(lines, ([, name, value]) => [name!, value!]));
const { "Content-Security-Policy": _, ...forDevelopment } = headers;

export default defineConfig({
  plugins: [react()],
  build: { target: "es2022" },
  worker: { format: "es" },
  // Pre-bundling breaks the paths PGlite uses to find its .wasm files.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  // The development server needs inline scripts, which the policy forbids.
  server: { port: 5190, strictPort: true, headers: forDevelopment },
  preview: { port: 5190, strictPort: true, headers },
});
