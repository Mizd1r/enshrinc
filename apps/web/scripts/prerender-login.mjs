// Injects the build-time login screen into dist/index.html (see src/entry-login.tsx). Run after
// `vite build` and `vite build --ssr src/entry-login.tsx --outDir dist-ssr`.
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const { render } = await import(pathToFileURL(path.join(root, "dist-ssr/entry-login.js")).href);
const file = path.join(root, "dist/index.html");
const html = readFileSync(file, "utf8");
if (!html.includes('<div id="root"></div>')) throw new Error("root placeholder not found");
writeFileSync(file, html.replace('<div id="root"></div>', `<div id="root"><div id="pre">${render()}</div></div>`));
rmSync(path.join(root, "dist-ssr"), { recursive: true, force: true });
console.log("prerendered login into", file);
