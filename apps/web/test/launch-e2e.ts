// Enshrinc Launch in the browser (desktop + phone) on a mainnet fork (scripts/web-launch-fork.sh):
// hidden update OFF (no trace in the UI, API 404), ADMIN-ONLY (visible only with the admin preview
// token), ON: launch a coin from the Launch page (create on the real pump.fun program with the
// vault as creator + first buy), public coin page, tighten with the Privy (dev) wallet, collect
// creator fees after a public trade. Then switched OFF again.
// node apps/web/test/launch-e2e.ts http://127.0.0.1:5174
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Page } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { pumpRouter } from "../../api/src/pump.ts";
import { PUMP_FUN, ROUTE, TOKEN_2022_PROGRAM, ata, createAtaIdempotent, decodeLaunch, Enshrinc } from "../../../packages/enshrinc-sdk/src/index.ts";

const BASE = process.argv[2] ?? "http://127.0.0.1:5174";
const T = JSON.parse(readFileSync("/tmp/enshrinc-launch-e2e.json", "utf8"));
const conn = new Connection(T.rpc, "confirmed");
const P = new Enshrinc(new PublicKey(T.programId));
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(T.deployer, "utf8"))));
const SHOTS = "/tmp/enshrinc-shots/launch";
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false, typeof r === "string" ? r : ""); } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); }
}

// ---- admin API (same calls the admin panel makes) ----
const ADM = `${T.api}/${T.adminPath}/api`;
const login = await fetch(`${ADM}/login`, { method: "POST", headers: { "content-type": "application/json", "x-enshrinc-admin": "1" }, body: JSON.stringify({ password: T.adminPassword }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const preview: string = (await login.json()).preview;
async function setFeature(v: "off" | "admin" | "on") {
  const r = await fetch(`${ADM}/settings/features`, { method: "POST", headers: { "content-type": "application/json", "x-enshrinc-admin": "1", cookie }, body: JSON.stringify({ value: { launch: v } }) });
  if (!r.ok) throw new Error(`admin settings: ${r.status} ${await r.text()}`);
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000001649444154789c63a871fa45126218d530aa61f86a00006c7fb810e7dcf9b70000000049454e44ae426082", "hex");
const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });

async function noOverflow(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
}

for (const vp of VIEWPORTS) {
  await setFeature("off");
  console.log(`\n=== ${vp.name} ===`);
  const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false, permissions: ["clipboard-read", "clipboard-write"] });
  ctx.setDefaultTimeout(40_000);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = (n: string) => page.screenshot({ path: `${SHOTS}/${vp.name}-${n}.png`, fullPage: !vp.isMobile });
  const navBar = () => (vp.isMobile ? page.locator("nav.tabbar") : page.locator("nav.nav"));
  const nav = (label: string) => navBar().getByRole("link", { name: label, exact: true }).click();
  const user = `launch-${vp.name}-${Date.now()}`;
  const devkey = bs58.encode(Keypair.generate().secretKey.slice(0, 32));

  // ---- onboarding (same flow as e2e.ts) ----
  await page.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
  await page.getByRole("button", { name: "Continue with Solana wallet" }).click();
  let vault = "";
  await step("onboarding: new SHRINCS wallet", async () => {
    await page.getByRole("button", { name: "Create quantum wallet" }).click();
    await page.locator("ol.words li").first().waitFor();
    const words = (await page.locator("ol.words li").allInnerTexts()).map((t) => t.replace(/^\d+\s*/, "").trim());
    await page.getByLabel(/I wrote down all 24 words/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    const idx = (await page.locator(".field-label").allInnerTexts()).map((l) => Number(l.match(/#(\d+)/)?.[1]) - 1);
    for (let i = 0; i < 3; i++) await page.locator(".grid3 input").nth(i).fill(words[idx[i]]);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await page.getByLabel("Repeat password").fill("correct horse battery");
    await page.getByRole("button", { name: "Create wallet" }).click();
    await page.getByText("Total balance").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Receive" }).click();
    vault = (await page.locator(".receive p.mono").innerText()).trim();
    await page.getByRole("button", { name: "Close" }).click();
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: new PublicKey(vault), lamports: 2 * LAMPORTS_PER_SOL })), [deployer]);
    return true;
  });

  // ---- OFF ----
  await step("OFF: no Launch section in the menu", async () => (await navBar().getByRole("link", { name: "Launch", exact: true }).count()) === 0);
  await step("OFF: /launch shows the wallet, not Launch", async () => {
    await page.goto(`${BASE}/launch`);
    await page.getByText("Total balance").waitFor();
    return (await page.getByRole("heading", { name: "Launch" }).count()) === 0;
  });
  await step("OFF: API /v1/launch/* answers 404", async () => (await fetch(`${T.api}/v1/launch/${Keypair.generate().publicKey}`)).status === 404);

  // ---- ADMIN ONLY ----
  await setFeature("admin");
  await step("ADMIN-ONLY: hidden for a normal user", async () => {
    await page.goto(`${BASE}/`);
    await page.getByText("Total balance").waitFor();
    return (await navBar().getByRole("link", { name: "Launch", exact: true }).count()) === 0;
  });
  await step("ADMIN-ONLY: visible with the admin preview token", async () => {
    await page.evaluate((p) => localStorage.setItem("enshrinc.adminPreview", p), preview);
    await page.reload();
    await page.getByText(/Admin preview/).waitFor();
    await navBar().getByRole("link", { name: "Launch", exact: true }).waitFor();
    await page.evaluate(() => localStorage.removeItem("enshrinc.adminPreview"));
    return true;
  });

  // ---- ON ----
  await setFeature("on");
  await page.goto(`${BASE}/`);
  await page.getByText("Total balance").waitFor();
  await step("ON: Launch in the menu; asks for a session key first", async () => {
    await nav("Launch");
    await page.getByRole("heading", { name: "Launch", exact: true }).waitFor();
    await page.getByRole("button", { name: "Create a session key" }).waitFor();
    await shot("01-launch-needs-key");
    return true;
  });
  await step("create session key (Degen preset: any token, pump.fun)", async () => {
    await page.getByRole("button", { name: "Create a session key" }).click();
    await page.getByRole("button", { name: "New key" }).click();
    await page.getByRole("button", { name: /Degen/ }).click();
    await page.getByRole("button", { name: "Review & sign" }).click();
    // after a reload the key is locked: the sheet asks for the password and then signs
    const pw = page.getByLabel("Password");
    await Promise.race([pw.waitFor(), page.getByRole("button", { name: "Sign with SHRINCS" }).waitFor()]);
    if (await pw.isVisible()) { await pw.fill("correct horse battery"); await page.getByRole("button", { name: "Unlock" }).click(); }
    else await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText(/Key created/).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    return true;
  });
  let mint = "";
  await step("LAUNCH a coin from the form (real pump.fun create_v2 + first buy)", async () => {
    await nav("Launch");
    await page.getByLabel("Name").fill(`Enshrinc ${vp.name} test`);
    await page.getByLabel("Ticker").fill(vp.isMobile ? "ENPH" : "ENDT");
    await page.getByLabel("Description (optional)").fill("Browser e2e coin. The dev wallet is enshrinc'd.");
    await page.getByLabel("Image").setInputFiles({ name: "coin.png", mimeType: "image/png", buffer: PNG });
    await page.getByAltText("Coin image preview").waitFor();
    await page.getByLabel("Website (optional)").fill("https://enshrinc.com");
    await page.getByLabel("Your first buy (SOL)").fill("0.05");
    await page.getByLabel("Daily sell limit").selectOption("100");
    await shot("02-form");
    await page.getByRole("button", { name: "Launch on pump.fun" }).click();
    await page.waitForURL(/\/c\/[1-9A-HJ-NP-Za-km-z]{32,44}$/, { timeout: 90_000 });
    mint = page.url().split("/c/")[1];
    const l = decodeLaunch((await conn.getAccountInfo(P.launchPda(new PublicKey(mint))))!.data);
    const curve = (await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), new PublicKey(mint).toBuffer()], PUMP_FUN)[0]))!.data;
    return l.vault.toBase58() === vault && l.sellBps === 100 && l.noWithdraw && new PublicKey(curve.subarray(49, 81)).toBase58() === vault ? `mint ${mint}` : false;
  });
  await step("public coin page: enshrinc'd badge, rules, the launch tx", async () => {
    await page.getByText("dev wallet is enshrinc'd").first().waitFor();
    await page.getByText(/at most 1% of supply per day/).waitFor();
    await page.getByText("Its tokens can't be withdrawn").waitFor();
    await page.getByRole("cell", { name: "Launch + first buy" }).waitFor({ timeout: 40_000 });
    await shot("03-coin-page");
    return (await page.getByRole("link", { name: "Share on X" }).getAttribute("href"))!.startsWith("https://x.com/intent/post?text=");
  });
  await step("coin page: no horizontal overflow", () => noOverflow(page));
  await step("coin page works logged out (new browser)", async () => {
    const c2 = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile });
    const p2 = await c2.newPage();
    await p2.goto(`${BASE}/c/${mint}`);
    await p2.getByText("dev wallet is enshrinc'd").first().waitFor();
    const loginShown = await p2.getByRole("button", { name: "Continue with Solana wallet" }).count();
    await c2.close();
    return loginShown === 0;
  });

  if (!mint) { ok("launch failed: rest of this viewport skipped", false); await shot("99-fail"); await ctx.close(); continue; }
  // fees: a public trader buys on the curve
  {
    const m = new PublicKey(mint);
    const v = (await pumpRouter(conn, deployer.publicKey).build({ vault: deployer.publicKey, wsolPda: deployer.publicKey, vaultToken: ata(deployer.publicKey, m, TOKEN_2022_PROGRAM), mint: m, tokenProgram: TOKEN_2022_PROGRAM, side: "buy", amountIn: 2n * BigInt(LAMPORTS_PER_SOL), slippageBps: 500, routes: ROUTE.ALL }))!;
    const keys = v.routeKeys.map((k) => (k.pubkey.equals(deployer.publicKey) ? { ...k, isSigner: true } : k));
    try {
      await sendAndConfirmTransaction(conn, new Transaction().add(...v.pre, createAtaIdempotent(deployer.publicKey, deployer.publicKey, m, TOKEN_2022_PROGRAM), new TransactionInstruction({ programId: PUMP_FUN, keys, data: Buffer.from(v.routeData) })), [deployer], { commitment: "confirmed" });
    } catch (e: any) { console.log("public trader buy failed:", (await e.getLogs?.(conn).catch(() => null))?.slice(-8).join("\n") ?? e.message); }
  }
  await page.goto(`${BASE}/launch`);
  await step("Your coins: listed with rules; creator fees waiting", async () => {
    await page.getByRole("heading", { name: "Your coins" }).waitFor();
    await page.getByRole("cell", { name: "1% of supply" }).waitFor();
    await page.getByText(/Creator fees waiting: 0\.0[0-9]*[1-9]/).waitFor();
    await shot("04-your-coins");
    return true;
  });
  await step("collect creator fees into the wallet", async () => {
    await page.getByRole("button", { name: "Collect fees" }).click();
    await page.getByText(/Collected .* SOL of creator fees/).waitFor({ timeout: 60_000 });
    return true;
  });
  await step("tighten to 0.5%/day with the Privy (dev) wallet; looser options not offered", async () => {
    await page.getByRole("button", { name: "Tighten" }).click();
    const opts = (await page.locator(".inset select option").evaluateAll((os) => os.map((o) => Number((o as HTMLOptionElement).value))));
    await page.locator(".inset select").selectOption("50");
    await page.getByRole("button", { name: "Sign with Privy wallet" }).click();
    await page.getByRole("cell", { name: "0.5% of supply" }).waitFor({ timeout: 60_000 });
    await shot("05-tightened");
    return Math.max(...opts) === 100 && decodeLaunch((await conn.getAccountInfo(P.launchPda(new PublicKey(mint))))!.data).sellBps === 50;
  });
  await step("launch page: no horizontal overflow", () => noOverflow(page));
  ok("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
  await ctx.close();
}

// ---- OFF again ----
await setFeature("off");
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await step("switched OFF again: coin page link shows the normal login, no coin", async () => {
    await page.goto(`${BASE}/c/${Keypair.generate().publicKey}`);
    await page.getByRole("button", { name: "Continue with Solana wallet" }).waitFor();
    return (await page.getByText("enshrinc'd").count()) === 0;
  });
  await ctx.close();
}
await browser.close();
console.log(failures === 0 ? "LAUNCH BROWSER E2E: ALL OK" : `LAUNCH BROWSER E2E: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
