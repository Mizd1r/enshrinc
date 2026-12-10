import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Served by the API under the hidden ADMIN_PATH, so every URL is relative (base "./").
// Dev: VITE_ADMIN_PROXY=http://127.0.0.1:8787/<ADMIN_PATH> npm run dev -w @enshrinc/admin
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { target: "es2022", sourcemap: false },
  server: { port: 5175, proxy: process.env.VITE_ADMIN_PROXY ? { "/api": { target: process.env.VITE_ADMIN_PROXY, changeOrigin: true } } : undefined },
  test: { environment: "node" },
} as any);
