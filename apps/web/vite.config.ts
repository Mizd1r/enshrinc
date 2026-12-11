import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { "process.env": {} },
  resolve: { alias: { buffer: "buffer/", "@": path.resolve(import.meta.dirname) } },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    // no modulepreload links: the prerendered login paints from HTML + CSS alone, JS follows
    modulePreload: false,
  },
  worker: { format: "es" },
  server: { port: 5174 },
  test: { environment: "node" },
} as any);
