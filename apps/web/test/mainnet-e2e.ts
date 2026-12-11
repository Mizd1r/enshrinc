// Final browser run on MAINNET with small amounts, desktop and phone, against a DEV_AUTH API
// instance that uses the real program, the real relayer and real routes (Jupiter / pump).
// Per viewport: create wallet + 24 words, deposit, SHRINCS withdrawal, session key, buy + sell a
// real token, positions, revoke, history, lock/unlock, restore on a new device, withdraw
// everything back to the funder. Words / key never leave the browser.
//   APP=http://127.0.0.1:5175 RPC=<mainnet rpc> FUNDER=<keypair.json> \
//   TOKENS="<mint desktop> <mint phone>" node apps/web/test/mainnet-e2e.ts
// Amounts (SOL): DEPOSIT=0.03 BUY=0.005 SEND=0.002
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type BrowserContext, type Request } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const BASE = process.env.APP ?? "http://127.0.0.1:5175";
const conn = new Connection(process.env.RPC!, "confirmed");
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.FUNDER!, "utf8"))));
const TOKENS = (process.env.TOKENS ?? "").split(/\s+/).filter(Boolean);
const DEPOSIT = Number(process.env.DEPOSIT ?? 0.03), BUY = process.env.BUY ?? "0.005", SEND = Number(process.env.SEND ?? 0.002);
const ONLY = process.env.ONLY; // "desktop" | "phone"
const SHOTS = "/tmp/enshrinc-shots-mainnet";
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const lam = (s: number) => Math.round(s * LAMPORTS_PER_SOL);

let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false); return r !== false; } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); return false; }
}
async function waitBalance(a: PublicKey, want: (b: number) => boolean, ms = 60_000) {
  const t = Date.now();
  for (;;) { const b = await conn.getBalance(a, "confirmed"); if (want(b) || Date.now() - t > ms) return b; await new Promise((r) => setTimeout(r, 2000)); }
}

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
].filter((v) => !ONLY || v.name === ONLY);

const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
const start = await conn.getBalance(funder.publicKey);
for (const [vi, vp] of VIEWPORTS.entries()) {
  console.log(`\n=== ${vp.name} (mainnet) ===`);
  const mint = TOKENS[vi] ?? TOKENS[0];
  const user = `mainnet-e2e-${vp.name}-${Date.now()}`;
  const devkey = bs58.encode(Keypair.generate().secretKey.slice(0, 32));
  const PASSWORD = "correct horse battery";
  const sent: string[] = [];
  const watch = (ctx: BrowserContext) => ctx.on("request", (r: Request) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`));
  const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false });
  watch(ctx);
  ctx.setDefaultTimeout(45_000);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = (n: string) => page.screenshot({ path: `${SHOTS}/${vp.name}-${n}.png`, fullPage: !vp.isMobile });
  const nav = async (label: string) => {
    const where = vp.isMobile ? page.locator("nav.tabbar") : page.locator("nav.nav");
    await where.getByRole("link", { name: label, exact: true }).click();
  };
  const dest = Keypair.generate();

  await page.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
  await page.getByRole("button", { name: "Continue with Solana wallet" }).click();
  let words: string[] = [];
  await step("create wallet: 24 words", async () => {
    await page.getByRole("button", { name: "Create quantum wallet" }).click();
    await page.locator("ol.words li").first().waitFor();
    words = (await page.locator("ol.words li").allInnerTexts()).map((t) => t.replace(/^\d+\s*/, "").trim());
    await page.getByLabel(/I wrote down all 24 words/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    const labels = await page.locator(".field-label").allInnerTexts();
    const idx = labels.map((l) => Number(l.match(/#(\d+)/)?.[1]) - 1);
    const inputs = page.locator(".grid3 input");
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill(words[idx[i]]);
    await page.getByRole("button", { name: "Continue" }).click();
    return words.length === 24;
  });
  let vault = "";
  if (!(await step("password + create vault on mainnet (relayer pays)", async () => {
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create wallet" }).click();
    await page.getByText("Total balance").waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Receive" }).click();
    vault = (await page.locator(".receive p.mono").innerText()).trim();
    await page.getByRole("button", { name: "Close" }).click();
    await shot("01-created");
    return !!(await conn.getAccountInfo(new PublicKey(vault)));
  }))) { await ctx.close(); continue; }
  console.log(`   vault ${vault}`);

  await step(`deposit ${DEPOSIT} SOL from outside shows up by itself`, async () => {
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: new PublicKey(vault), lamports: lam(DEPOSIT) })), [funder], { commitment: "confirmed" });
    await page.locator(".assets li").filter({ hasText: "SOL" }).getByText(new RegExp(`^${DEPOSIT}0*$`)).waitFor({ timeout: 90_000 });
    await shot("02-deposit");
    return true;
  });

  await step(`send ${SEND} SOL signed with SHRINCS`, async () => {
    await page.getByRole("button", { name: "Send / Withdraw" }).click();
    await page.getByLabel("Recipient address").fill(dest.publicKey.toBase58());
    await page.getByLabel("Amount").fill(String(SEND));
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText("Sent.").waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    return (await waitBalance(dest.publicKey, (b) => b === lam(SEND))) === lam(SEND);
  });

  await step("create session key (Degen preset, SHRINCS)", async () => {
    await nav("Keys");
    await page.getByRole("button", { name: "New key" }).click();
    await page.getByRole("button", { name: /Degen/ }).click();
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText(/Key created/).waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await shot("03-keys");
    return true;
  });

  let sym = "";
  await step(`terminal: open ${mint.slice(0, 8)}… by CA (live data + chart)`, async () => {
    await nav("Terminal");
    await page.getByLabel("Token address or search").fill(mint);
    await page.getByRole("button", { name: "Open" }).click();
    for (let i = 0; i < 30 && !sym; i++) { sym = (await page.locator(".sym").first().innerText().catch(() => "")).trim(); if (!sym) await page.waitForTimeout(1000); }
    await page.locator(".chart svg").waitFor({ timeout: 30_000 }).catch(() => {});
    await shot("04-terminal");
    return sym.length > 0;
  });

  const sentOrError = async () => {
    await page.getByText("Trade sent.").or(page.locator(".notice.error")).first().waitFor({ timeout: 90_000 });
    const e = page.locator(".notice.error");
    if (await e.count()) throw new Error(`app error: ${(await e.first().innerText()).slice(0, 300)}`);
  };
  const quoteText = async () => (await page.locator("body").innerText()).match(/Route\s+([^\n]*)/)?.[1] ?? "";
  await step(`BUY ${BUY} SOL with the session key (real route)`, async () => {
    await page.getByLabel("Amount (SOL)").fill(BUY);
    await page.getByLabel("Slippage (%)").fill("3");
    await page.getByRole("button", { name: /^Buy / }).click();
    await page.getByText("You get").waitFor({ timeout: 45_000 });
    console.log(`   quote: ${await quoteText()}`);
    await shot("05-quote");
    await page.getByRole("button", { name: /Confirm buy/ }).click();
    await sentOrError();
    return true;
  });

  await step("SELL 100% with the session key", async () => {
    await page.getByRole("tab", { name: "Sell" }).click();
    await page.getByRole("button", { name: "100%" }).waitFor();
    for (let i = 0; i < 45 && (await page.getByRole("button", { name: "100%" }).isDisabled()); i++) await page.waitForTimeout(1000);
    await shot("06-holding");
    await page.getByRole("button", { name: "100%" }).click();
    await page.getByRole("button", { name: /^Sell / }).click();
    await page.getByText("You get").waitFor({ timeout: 45_000 });
    await page.getByRole("button", { name: /Confirm sell/ }).click();
    await sentOrError();
    await shot("07-sold");
    return true;
  });

  await step("revoke session key with the Privy (guardian) wallet", async () => {
    await nav("Keys");
    await page.getByRole("button", { name: "Quick revoke (Privy)" }).click();
    await page.getByText("Key revoked with your Privy wallet.").waitFor({ timeout: 90_000 });
    await page.getByText("No session keys yet").waitFor();
    return true;
  });

  await step("history: deposit, withdrawal, trades, key events with tx links", async () => {
    await nav("History");
    const want = ["Deposit", "Withdrawal", "Trade", "Session key created", "Session key revoked"];
    let text = "";
    for (let i = 0; i < 20; i++) {
      text = await page.locator(".events").innerText().catch(() => "");
      if (want.every((k) => text.includes(k))) break;
      await page.waitForTimeout(5000); await nav("Wallet"); await nav("History");
    }
    await shot("08-history");
    const missing = want.filter((k) => !text.includes(k));
    return missing.length === 0 || (console.log("   missing:", missing.join(", ")), false);
  });

  await step("no horizontal overflow on any page", async () => {
    const bad: string[] = [];
    for (const l of ["Wallet", "Terminal", "Keys", "History", "Tier", "Security"]) {
      await nav(l); await page.waitForTimeout(400);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) bad.push(`${l} +${over}px`);
    }
    return bad.length === 0 || (console.log("   overflow:", bad.join(", ")), false);
  });

  await step("lock → send asks for the password", async () => {
    await nav("Security");
    await page.getByRole("button", { name: "Lock now" }).click();
    await nav("Wallet");
    await page.getByRole("button", { name: "Send / Withdraw" }).click();
    await page.getByLabel("Recipient address").fill(dest.publicKey.toBase58());
    await page.getByLabel("Amount").fill("0.001");
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByLabel("Password").fill("wrong password!");
    await page.getByRole("button", { name: "Unlock" }).click();
    await page.getByText("Wrong password").waitFor({ timeout: 20_000 });
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await page.getByText("Sent.").waitFor({ timeout: 90_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    return (await waitBalance(dest.publicKey, (b) => b === lam(SEND + 0.001))) === lam(SEND + 0.001);
  });
  if (errors.length) ok("no page errors", false, errors.join(" | ").slice(0, 300));

  // ---- new device: restore with the words, then withdraw everything back to the funder ----
  const ctx2 = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false });
  watch(ctx2);
  ctx2.setDefaultTimeout(45_000);
  const p2 = await ctx2.newPage();
  await step("new device: restore with 24 words → same wallet", async () => {
    await p2.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
    await p2.getByRole("button", { name: "Continue with Solana wallet" }).click();
    await p2.getByRole("heading", { name: "Restore with your 24 words" }).waitFor();
    await p2.getByLabel("24 words").fill(words.join(" "));
    await p2.getByLabel("Password", { exact: true }).fill("another password");
    await p2.getByLabel("Repeat password").fill("another password");
    await p2.getByRole("button", { name: "Restore wallet" }).click();
    await p2.getByText("Total balance").waitFor({ timeout: 60_000 });
    await p2.getByRole("button", { name: "Receive" }).click();
    const addr = (await p2.locator(".receive p.mono").innerText()).trim();
    await p2.getByRole("button", { name: "Close" }).click();
    return addr === vault;
  });
  await step("new device: withdraw all SOL back to the funder (Max)", async () => {
    const before = await conn.getBalance(funder.publicKey);
    await p2.getByRole("button", { name: "Send / Withdraw" }).click();
    await p2.getByLabel("Recipient address").fill(funder.publicKey.toBase58());
    await p2.getByRole("button", { name: "Max" }).click();
    const amt = await p2.getByLabel("Amount").inputValue();
    await p2.getByRole("button", { name: "Review & sign" }).click();
    await p2.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await p2.getByText("Sent.").waitFor({ timeout: 90_000 });
    const after = await waitBalance(funder.publicKey, (b) => b > before);
    console.log(`   withdrew ${amt} SOL; vault keeps ${(await conn.getBalance(new PublicKey(vault))) / LAMPORTS_PER_SOL} SOL (rent)`);
    await p2.screenshot({ path: `${SHOTS}/${vp.name}-09-restored.png` });
    return after - before === lam(Number(amt));
  });

  // sweep the test recipient back
  const d = await conn.getBalance(dest.publicKey);
  if (d > 5000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: dest.publicKey, toPubkey: funder.publicKey, lamports: d - 5000 })), [dest], { commitment: "confirmed" }).catch((e) => console.log("   sweep failed", e.message));

  const all = sent.join("\n").toLowerCase();
  const leaked = words.length === 24 && [words.join(" "), words.join("%20"), words.join("+"), words.slice(0, 4).join(" ")].some((s) => all.includes(s));
  ok(`24 words never sent over the network (${sent.length} requests)`, !leaked);
  ok("no request carries a mnemonic/seed field", !/"(mnemonic|seed|words|secret|sk)"\s*:/.test(all));
  await ctx.close(); await ctx2.close();
}
await browser.close();
const end = await conn.getBalance(funder.publicKey);
console.log(`\nfunder spent ${((start - end) / LAMPORTS_PER_SOL).toFixed(6)} SOL in this run`);
console.log(failures === 0 ? "MAINNET E2E: ALL OK" : `MAINNET E2E: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
