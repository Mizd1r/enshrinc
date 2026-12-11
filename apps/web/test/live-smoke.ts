// Smoke test of the deployed app (no login): loads, config from the API, Privy modal opens with
// Solana-only options, no CSP violations or page errors. node apps/web/test/live-smoke.ts [url]
import { homedir } from "node:os";
import { chromium } from "playwright-core";

const URL_ = process.argv[2] ?? "https://app.enshrinc.com";
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: libs } });
let fails = 0;
const ok = (l: string, c: boolean, x = "") => { console.log(`${c ? "ok  " : "FAIL"} ${l}${x ? `: ${x}` : ""}`); if (!c) fails++; };
for (const vp of [{ name: "desktop", viewport: { width: 1280, height: 860 } }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const ctx = await browser.newContext(vp);
  const page = await ctx.newPage();
  const errs: string[] = [], csp: string[] = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") (/Content Security Policy|CSP/i.test(m.text()) ? csp : errs).push(m.text().slice(0, 200)); });
  const t0 = Date.now();
  await page.goto(URL_, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Continue with Solana wallet" }).waitFor({ timeout: 30_000 });
  ok(`${vp.name}: login screen in ${Date.now() - t0} ms`, true);
  await page.getByRole("button", { name: "Continue with Solana wallet" }).click();
  const modal = page.locator("#privy-modal-content, [id^=privy-dialog], div[role=dialog]").first();
  await modal.waitFor({ timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  await page.screenshot({ path: `/tmp/enshrinc-shots/live-${vp.name}-privy.png` });
  ok(`${vp.name}: Privy login modal opens`, /log in|sign in|email|continue with/i.test(text) && (await modal.count()) > 0, text.slice(0, 160));
  ok(`${vp.name}: no Ethereum wallets offered`, !/metamask|coinbase wallet|rainbow/i.test(text));
  ok(`${vp.name}: no CSP violations`, csp.length === 0, csp.join(" | ").slice(0, 400));
  ok(`${vp.name}: no page errors`, errs.length === 0, errs.join(" | ").slice(0, 400));
  await ctx.close();
}
await browser.close();
console.log(fails ? `LIVE SMOKE: ${fails} FAILURES` : "LIVE SMOKE: ALL OK");
process.exit(fails ? 1 : 0);
