// Every link and button on enshrinc.com (landing + all /docs pages), desktop 1440 and phone 390:
// in-page anchors must hit an element, site links must return 200, external links must answer,
// the phone menus must open. node apps/web/test/site-links.ts [https://enshrinc.com]
import { homedir } from "node:os";
import { chromium } from "playwright-core";

const SITE = (process.argv[2] ?? "https://enshrinc.com").replace(/\/$/, "");
const b = await chromium.launch({ executablePath: `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`, env: { ...process.env, LD_LIBRARY_PATH: `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu` } });
let fails = 0;
const ok = (l: string, c: boolean, x = "") => { if (!c || process.env.VERBOSE) console.log(`${c ? "ok  " : "FAIL"} ${l}${x ? `: ${x}` : ""}`); if (!c) fails++; };
const checked = new Map<string, number>();
// x.com, Solscan and the Solana Explorer answer bots with 403/429 though the page exists; count any HTTP answer below 500 there
const lenient = (u: string) => /^https:\/\/(x|twitter)\.com\/|^https:\/\/(explorer\.solana\.com|solscan\.io)\//.test(u);
async function status(u: string) {
  if (checked.has(u)) return checked.get(u)!;
  let s = 0;
  try { s = (await fetch(u, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (link check)" }, signal: AbortSignal.timeout(20_000) })).status; } catch { s = 0; }
  checked.set(u, s);
  return s;
}

const pages = new Set<string>([`${SITE}/`, `${SITE}/docs/`]);
const seen = new Set<string>();
let total = 0;
for (const vp of [{ name: "desktop", viewport: { width: 1440, height: 900 } }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const ctx = await b.newContext(vp);
  const p = await ctx.newPage();
  const errs: string[] = [];
  p.on("pageerror", (e) => errs.push(String(e)));
  for (const url of [...pages]) {
    await p.goto(url, { waitUntil: "networkidle" });
    ok(`${vp.name} ${url} no horizontal overflow`, (await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1);
    const links = await p.$$eval("a[href]", (as) => as.map((a) => ({ href: (a as HTMLAnchorElement).href, raw: a.getAttribute("href")!, text: (a.textContent || a.getAttribute("aria-label") || "").trim().slice(0, 40) })));
    for (const l of links) {
      total++;
      if (l.raw.startsWith("#")) {
        const id = decodeURIComponent(l.raw.slice(1));
        ok(`${url} anchor ${l.raw} (${l.text})`, await p.evaluate((i) => !!document.getElementById(i), id));
        continue;
      }
      const u = l.href.split("#")[0];
      if (u.startsWith(SITE) && /\/docs\//.test(u) && !pages.has(u)) pages.add(u);
      const key = `${u}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const s = await status(u);
      ok(`${url} → ${l.raw} (${l.text})`, lenient(u) ? s > 0 && s < 500 : s >= 200 && s < 400, String(s));
      if (l.href.includes("#") && u.startsWith(SITE)) {
        const id = l.href.split("#")[1];
        const p2 = await ctx.newPage(); await p2.goto(l.href, { waitUntil: "domcontentloaded" });
        ok(`${url} → ${l.raw} target #${id} exists`, await p2.evaluate((i) => !!document.getElementById(i), id)); await p2.close();
      }
    }
    // buttons that are not links: phone menu toggles
    if (vp.name === "phone") {
      const menu = p.getByRole("button", { name: "Menu" });
      if (await menu.count()) {
        await menu.first().click();
        const opened = await p.locator('nav[aria-label="Sections"]:visible, #docs-nav:not([hidden])').count();
        ok(`${url} phone menu opens`, opened > 0);
        await menu.first().click();
      }
    }
  }
  ok(`${vp.name}: no page errors`, errs.length === 0, errs.join(" | ").slice(0, 300));
  await ctx.close();
}
await b.close();
console.log(`${total} links on ${pages.size} pages, ${checked.size} distinct URLs`);
console.log(fails ? `SITE LINKS: ${fails} FAILURES` : "SITE LINKS: ALL OK");
process.exit(fails ? 1 : 0);
