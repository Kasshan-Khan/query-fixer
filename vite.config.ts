import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// These two headers give the page a finer clock: 0.005 ms steps instead of 0.1 ms.
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  plugins: [react()],
  build: { target: "es2022" },
  worker: { format: "es" },
  // Pre-bundling breaks the paths PGlite uses to find its .wasm files.
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  server: { port: 5190, strictPort: true, headers },
  preview: { port: 5190, strictPort: true, headers },
});
