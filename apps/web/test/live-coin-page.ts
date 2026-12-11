// Public coin page of Enshrinc Launch on the deployed app, logged out, desktop + phone:
// badge, rules, dev stats, transactions, Share on X / Copy CA, OG tags for X, no overflow, no errors.
// node apps/web/test/live-coin-page.ts <mint> [app url]
import { homedir } from "node:os";
import { chromium } from "playwright-core";

const MINT = process.argv[2];
const URL_ = process.argv[3] ?? "https://app.enshrinc.com";
const SHOTS = "/tmp/enshrinc-shots/live-launch";
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: libs } });
let fails = 0;
const ok = (l: string, c: boolean, x = "") => { console.log(`${c ? "ok  " : "FAIL"} ${l}${x ? `: ${x}` : ""}`); if (!c) fails++; };

const html = await (await fetch(`${URL_}/c/${MINT}`)).text();
const api = await (await fetch(`${URL_.replace("//app.", "//api.")}/v1/launch/${MINT}`)).json();
ok(`OG: og:title / og:description / twitter:card${api.image ? " / og:image" : " (coin has no image)"}`, /og:title/.test(html) && /og:description/.test(html) && (!api.image || /og:image/.test(html)) && /twitter:card/.test(html),
  (html.match(/<meta[^>]+(og:title|og:image|twitter:card)[^>]*>/g) ?? []).join(" ").slice(0, 400));
for (const vp of [{ name: "desktop", viewport: { width: 1280, height: 860 } }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const ctx = await browser.newContext(vp);
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
  const t0 = Date.now();
  await page.goto(`${URL_}/c/${MINT}`, { waitUntil: "domcontentloaded" });
  const shown = await page.getByText(/dev wallet is enshrinc/i).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
  ok(`${vp.name}: coin page in ${Date.now() - t0} ms, enshrinc'd badge`, shown);
  await page.waitForTimeout(1500);
  const text = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(`${vp.name}: no login wall`, (await page.getByRole("button", { name: "Continue with Solana wallet" }).count()) === 0);
  ok(`${vp.name}: rules shown`, /The dev’s rules/.test(text) && /Withdraw tokens/.test(text), text.slice(0, 200));
  ok(`${vp.name}: dev stats`, /Dev sold today/.test(text) && /Dev holds/.test(text));
  ok(`${vp.name}: transactions with Tx links`, (await page.getByRole("link", { name: /^Tx/ }).count()) > 0);
  ok(`${vp.name}: Share on X + Copy CA`, (await page.getByRole("button", { name: "Share on X" }).count()) > 0 && (await page.getByRole("button", { name: "Copy CA" }).count()) > 0);
  ok(`${vp.name}: pump.fun button`, (await page.getByRole("button", { name: "pump.fun" }).count()) > 0);
  ok(`${vp.name}: no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.screenshot({ path: `${SHOTS}/coin-${vp.name}.png`, fullPage: true });
  ok(`${vp.name}: no page errors`, errs.length === 0, errs.join(" | ").slice(0, 400));
  await ctx.close();
}
await browser.close();
console.log(fails ? `LIVE COIN PAGE: ${fails} FAILURES` : "LIVE COIN PAGE: ALL OK");
process.exit(fails ? 1 : 0);
