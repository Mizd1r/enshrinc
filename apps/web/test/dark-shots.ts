// Theme check on localnet: login, new wallet, dashboard / trade / keys / sign modal, desktop + phone.
// node apps/web/test/dark-shots.ts [http://127.0.0.1:5174]  → PNGs in $OUT (dark theme stored)
// THEME=default node apps/web/test/dark-shots.ts …  → no stored choice, i.e. what a new user sees (light)
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium } from "playwright-core";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
const BASE = process.argv[2] ?? "http://127.0.0.1:5174";
const DARK = process.env.THEME !== "default";
const OUT = process.env.OUT ?? (DARK ? "/tmp/enshrinc-dark" : "/tmp/enshrinc-default"); mkdirSync(OUT, { recursive: true });
const T = JSON.parse(readFileSync("/tmp/enshrinc-web-localnet.json", "utf8"));
const b = await chromium.launch({ executablePath: `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`, env: { ...process.env, LD_LIBRARY_PATH: `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu` } });
for (const vp of [{ name: "desktop", viewport: { width: 1440, height: 900 } }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const ctx = await b.newContext(vp); ctx.setDefaultTimeout(60_000);
  if (DARK) await ctx.addInitScript(() => localStorage.setItem("enshrinc.theme", "dark"));
  const p = await ctx.newPage();
  await p.goto(`${BASE}/?devuser=shots-${Date.now()}&devlabel=Alex&devkey=${bs58.encode(Keypair.generate().secretKey.slice(0, 32))}`);
  await p.getByRole("button", { name: "Continue with Solana wallet" }).waitFor(); await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/${vp.name}-login.png` });
  await p.getByRole("button", { name: "Continue with Solana wallet" }).click();
  await p.screenshot({ path: `${OUT}/${vp.name}-onboarding.png` });
  await p.getByRole("button", { name: "Create quantum wallet" }).click();
  await p.locator("ol.words li .word").first().waitFor();
  const words = (await p.locator("ol.words li .word").allInnerTexts()).map((t) => t.trim());
  await p.getByLabel(/I wrote all 24 words/).check();
  await p.getByRole("button", { name: "Continue" }).click();
  const labels = await p.locator("label", { hasText: /^Word #\d+/ }).allInnerTexts();
  for (const [i, l] of labels.entries()) await p.getByLabel(/^Word #\d+/).nth(i).fill(words[Number(l.match(/#(\d+)/)![1]) - 1]);
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByLabel("Password", { exact: true }).fill("correct horse battery");
  await p.getByLabel("Repeat password").fill("correct horse battery");
  await p.getByRole("button", { name: "Create wallet" }).click();
  await p.getByRole("button", { name: "Open my wallet" }).click();
  await p.getByText("Total balance").waitFor(); await p.waitForTimeout(2000);
  await p.screenshot({ path: `${OUT}/${vp.name}-home.png`, fullPage: true });
  await p.goto(`${BASE}/trade?mint=${T.mint}`); await p.getByText("Total balance").or(p.getByText("Price")).first().waitFor(); await p.waitForTimeout(2500);
  await p.screenshot({ path: `${OUT}/${vp.name}-trade.png`, fullPage: true });
  await p.goto(`${BASE}/keys`); await p.waitForTimeout(1500);
  await p.getByRole("button", { name: "New key" }).first().click(); await p.waitForTimeout(800);
  await p.screenshot({ path: `${OUT}/${vp.name}-newkey.png` });
  await ctx.close();
}
await b.close(); console.log(DARK ? "dark" : "default", "theme shots in", OUT);
