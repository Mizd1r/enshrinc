// node apps/web/test/shot-url.ts <url> <out.png> [phone]  — one full-page screenshot (docs, landing checks)
import { chromium } from "playwright-core";
import { homedir } from "node:os";
const [url, out, mode] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`, env: { ...process.env, LD_LIBRARY_PATH: `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu` } });
const p = await b.newPage(mode === "phone" ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
await p.goto(url, { waitUntil: "networkidle" });
await p.screenshot({ path: out, fullPage: mode !== "phone" });
const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
console.log("overflow", over);
await b.close();
