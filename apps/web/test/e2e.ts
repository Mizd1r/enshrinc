// Browser e2e on localnet as a new user, desktop and phone: create wallet + 24 words, deposit,
// withdraw (SHRINCS), session key, buy/sell in the terminal, rule error, revoke with Privy,
// history, lock/unlock, restore on a new device. Also: hostile token metadata stays text, and the
// words/key never appear in any network request.
// node apps/web/test/e2e.ts http://127.0.0.1:5174   (after scripts/web-localnet.sh started the stack)
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Page, type BrowserContext, type Request } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { VAULT } from "../../../packages/enshrinc-sdk/src/index.ts";

const BASE = process.argv[2] ?? "http://127.0.0.1:5174";
const T = JSON.parse(readFileSync("/tmp/enshrinc-web-localnet.json", "utf8"));
const conn = new Connection(T.rpc, "confirmed");
const GUARDIAN_AT = VAULT.GUARDIAN;
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(T.deployer, "utf8"))));
const SHOTS = "/tmp/enshrinc-shots";
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;

let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false); } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); }
}

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];

// machines without root may keep Chromium's system libraries unpacked in a local folder
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
for (const vp of VIEWPORTS) {
  console.log(`\n=== ${vp.name} ===`);
  const user = `e2e-${vp.name}-${Date.now()}`;
  const devkey = bs58.encode(Keypair.generate().secretKey.slice(0, 32));
  const PASSWORD = "correct horse battery";
  const sent: string[] = [];
  const watch = (ctx: BrowserContext) => ctx.on("request", (r: Request) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ""}`));
  const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false, permissions: ["clipboard-read", "clipboard-write"] });
  watch(ctx);
  ctx.setDefaultTimeout(30_000);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = (n: string) => page.screenshot({ path: `${SHOTS}/${vp.name}-${n}.png`, fullPage: true });
  const nav = async (label: string) => {
    const where = vp.isMobile ? page.locator("nav.tabbar") : page.locator("nav.nav");
    await where.getByRole("link", { name: label, exact: true }).click();
  };

  await page.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
  await page.getByRole("button", { name: "Log in" }).click();
  let words: string[] = [];
  await step("create wallet: 24 words shown once", async () => {
    await page.getByRole("button", { name: "Create quantum wallet" }).click();
    await page.locator("ol.words li").first().waitFor();
    words = (await page.locator("ol.words li").allInnerTexts()).map((t) => t.replace(/^\d+\s*/, "").trim());
    await shot("01-words");
    return words.length === 24 && words.every((w) => /^[a-z]+$/.test(w));
  });
  await step("word check (3 words) blocks wrong answers", async () => {
    await page.getByRole("button", { name: "Continue" }).isDisabled();
    await page.getByLabel(/I wrote down all 24 words/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    const labels = await page.locator(".field-label").allInnerTexts();
    const idx = labels.map((l) => Number(l.match(/#(\d+)/)?.[1]) - 1);
    const inputs = page.locator(".grid3 input");
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill("wrong");
    const blocked = await page.getByRole("button", { name: "Continue" }).isDisabled();
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill(words[idx[i]]);
    await page.getByRole("button", { name: "Continue" }).click();
    return blocked && idx.length === 3;
  });
  await step("password + create vault on chain", async () => {
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Repeat password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create wallet" }).click();
    await page.getByText("Total balance").waitFor({ timeout: 60_000 });
    await page.getByText("secured by SHRINCS").waitFor();
    return true;
  });

  let vault = "";
  await step("receive: address + QR", async () => {
    await page.getByRole("button", { name: "Receive" }).click();
    vault = (await page.locator(".receive p.mono").innerText()).trim();
    await page.locator('.receive img[alt^="QR"]').waitFor();
    await shot("02-receive");
    await page.getByRole("button", { name: "Close" }).click();
    return new PublicKey(vault).toBase58() === vault;
  });

  await step("deposit 2 SOL from outside shows up by itself", async () => {
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: new PublicKey(vault), lamports: 2 * LAMPORTS_PER_SOL })), [deployer]);
    await page.locator(".assets li").filter({ hasText: "SOL" }).getByText(/^2(\.0+)?$/).waitFor({ timeout: 40_000 });
    await shot("03-dashboard");
    return true;
  });

  const dest = Keypair.generate().publicKey;
  await step("send 0.1 SOL signed with SHRINCS (stateful slot, Privy co-signs)", async () => {
    await page.getByRole("button", { name: "Send / Withdraw" }).click();
    await page.getByLabel("Recipient address").fill(dest.toBase58());
    await page.getByLabel("Amount").fill("0.1");
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText("Sent.").waitFor({ timeout: 60_000 });
    await shot("04-sent");
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    return (await conn.getBalance(dest)) === 100_000_000;
  });

  await step("send form validates bad address and over-balance", async () => {
    await page.getByRole("button", { name: "Send / Withdraw" }).click();
    await page.getByLabel("Recipient address").fill("notanaddress");
    const a = await page.getByText("Not a valid Solana address").isVisible();
    await page.getByLabel("Recipient address").fill(dest.toBase58());
    await page.getByLabel("Amount").fill("999");
    const b = await page.getByText(/More than available/).isVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    return a && b;
  });

  await step("create session key (Degen preset, SHRINCS)", async () => {
    await nav("Keys");
    await page.getByRole("button", { name: "New key" }).click();
    await page.getByRole("button", { name: /Degen/ }).click();
    await page.getByText(/at most/).waitFor();
    await shot("05-new-key");
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText(/Key created/).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    await page.getByText("0.5 SOL", { exact: false }).first().waitFor();
    await shot("06-keys");
    return true;
  });

  await step("tier limit: Free tier cannot add a 2nd key", async () => page.getByRole("button", { name: "New key" }).isDisabled());

  await step("show / copy session key", async () => {
    await page.getByRole("button", { name: "Show / copy key" }).click();
    await page.getByRole("button", { name: "Reveal key" }).click();
    const k = (await page.locator(".secret").innerText()).trim();
    await page.getByRole("button", { name: "Close" }).click();
    return bs58.decode(k).length === 64;
  });

  await step("terminal: open token by CA, hostile metadata rendered as text", async () => {
    await nav("Terminal");
    await page.getByLabel("Token address or search").fill(T.mint);
    await page.getByRole("button", { name: "Open" }).click();
    await page.locator(".token .sym").getByText("TEST<script>").waitFor();
    await page.locator(".chart svg").waitFor();
    const xss = await page.evaluate(() => (window as any).__xss);
    const imgs = await page.locator('.token img[src="x"]').count();
    await shot("07-terminal");
    return xss === undefined && imgs === 0 && (await page.getByText('Test <img src=x onerror="window.__xss=1"> Coin').count()) > 0;
  });

  await step("rule error is explicit (per-trade limit)", async () => {
    await page.getByLabel("Amount (SOL)").fill("0.6");
    await page.getByText(/Blocked by key rule: Above this key's per-trade limit/).waitFor();
    return page.getByRole("button", { name: /Buy TEST/ }).isDisabled();
  });

  await step("rule error is explicit (slippage above key max)", async () => {
    await page.getByLabel("Amount (SOL)").fill("0.1");
    await page.getByLabel("Slippage (%)").fill("20");
    await page.getByText(/Slippage is above the key's maximum/).waitFor();
    await page.getByLabel("Slippage (%)").fill("2");
    return true;
  });

  await step("BUY 0.1 SOL with the session key", async () => {
    await page.getByRole("button", { name: /Buy TEST/ }).click();
    await page.getByText("You get").waitFor({ timeout: 30_000 });
    await shot("08-quote");
    await page.getByRole("button", { name: /Confirm buy/ }).click();
    await page.getByText("Trade sent.").waitFor({ timeout: 60_000 });
    return true;
  });

  await step("SELL 50% with the session key", async () => {
    await page.getByRole("tab", { name: "Sell" }).click();
    await page.getByRole("button", { name: "50%" }).waitFor();
    for (let i = 0; i < 20 && (await page.getByRole("button", { name: "50%" }).isDisabled()); i++) await page.waitForTimeout(1000);
    await page.getByRole("button", { name: "50%" }).click();
    await page.getByRole("button", { name: /Sell TEST/ }).click();
    await page.getByText("You get").waitFor({ timeout: 30_000 });
    await page.getByRole("button", { name: /Confirm sell/ }).click();
    await page.getByText("Trade sent.").waitFor({ timeout: 60_000 });
    return true;
  });

  await step("positions with PnL", async () => {
    await page.locator("table.table tbody tr").first().waitFor({ timeout: 40_000 });
    await shot("09-positions");
    return (await page.locator("table.table tbody tr").count()) === 1;
  });

  await step("revoke session key with the Privy wallet", async () => {
    await nav("Keys");
    await page.getByRole("button", { name: "Quick revoke (Privy)" }).click();
    await page.getByText("Key revoked with your Privy wallet.").waitFor({ timeout: 60_000 });
    await page.getByText("No session keys yet").waitFor();
    return true;
  });

  await step("history: deposit, withdrawal, trades, key events with tx links", async () => {
    await nav("History");
    await page.locator(".events li").getByText("Trade", { exact: true }).first().waitFor({ timeout: 40_000 });
    await page.locator(".events li").getByText("Session key revoked", { exact: true }).first().waitFor({ timeout: 40_000 });
    const text = await page.locator(".events").innerText();
    await shot("10-history");
    return ["Deposit", "Withdrawal", "Trade", "Session key created", "Session key revoked"].every((k) => text.includes(k)) && (await page.locator(".events a", { hasText: "tx" }).count()) >= 5;
  });

  await step("phone/desktop: no horizontal overflow on any page", async () => {
    const bad: string[] = [];
    for (const l of ["Wallet", "Terminal", "Keys", "History", "Tier", "Security"]) {
      await nav(l); await page.waitForTimeout(400);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) bad.push(`${l} +${over}px`);
    }
    return bad.length === 0 || (console.log("   overflow:", bad.join(", ")), false);
  });
  await step("tier page (beta)", async () => {
    await nav("Tier");
    await page.getByText("Current tier").waitFor();
    await shot("11-tier");
    return page.getByText("Free").first().isVisible();
  });

  await step("lock → next send asks for the password", async () => {
    await nav("Security");
    await page.getByRole("button", { name: "Lock now" }).click();
    await nav("Wallet");
    await page.getByRole("button", { name: "Send / Withdraw" }).click();
    await page.getByLabel("Recipient address").fill(dest.toBase58());
    await page.getByLabel("Amount").fill("0.05");
    await page.getByRole("button", { name: "Review & sign" }).click();
    await page.getByLabel("Password").fill("wrong password!");
    await page.getByRole("button", { name: "Unlock" }).click();
    await page.getByText("Wrong password").waitFor({ timeout: 20_000 });
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock" }).click();
    await page.getByText("Sent.").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Close", exact: true }).last().click();
    return (await conn.getBalance(dest)) === 150_000_000;
  });

  await step("reload: key stays encrypted on the device (locked after reload)", async () => {
    await page.reload();
    await page.getByText("Total balance").waitFor();
    return (await page.locator("button.lock").innerText()).includes("Locked");
  });
  if (errors.length) ok("no page errors", false, errors.join(" | ").slice(0, 300));

  // ---- new device: same Privy login, empty browser ----
  const ctx2 = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false });
  watch(ctx2);
  ctx2.setDefaultTimeout(30_000);
  const p2 = await ctx2.newPage();
  await step("new device: restore with 24 words → same wallet", async () => {
    await p2.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
    await p2.getByRole("button", { name: "Log in" }).click();
    await p2.getByRole("heading", { name: "Restore with your 24 words" }).waitFor();
    await p2.getByLabel("24 words").fill(words.slice(0, 23).join(" ") + " " + (words[23] === "zoo" ? "abandon" : "zoo"));
    await p2.getByLabel("Password", { exact: true }).fill("another password");
    await p2.getByLabel("Repeat password").fill("another password");
    await p2.getByRole("button", { name: "Restore wallet" }).click();
    await p2.locator(".notice.error").waitFor();
    const wrongRefused = true;
    await p2.getByLabel("24 words").fill(words.join("  ").toUpperCase());
    await p2.getByRole("button", { name: "Restore wallet" }).click();
    await p2.getByText("Total balance").waitFor({ timeout: 60_000 });
    await p2.getByRole("button", { name: "Receive" }).click();
    const addr = (await p2.locator(".receive p.mono").innerText()).trim();
    await p2.getByRole("button", { name: "Close" }).click();
    return wrongRefused && addr === vault;
  });
  await step("new device: withdraw works (fresh signature slot)", async () => {
    await p2.getByRole("button", { name: "Send / Withdraw" }).click();
    await p2.getByLabel("Recipient address").fill(dest.toBase58());
    await p2.getByLabel("Amount").fill("0.01");
    await p2.getByRole("button", { name: "Review & sign" }).click();
    await p2.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await p2.getByText("Sent.").waitFor({ timeout: 60_000 });
    return (await conn.getBalance(dest)) === 160_000_000;
  });
  await step("relayer unavailable: withdraw paid from the Privy wallet instead", async () => {
    // the API refuses to relay (budget used up / relayer out of SOL); the Privy wallet pays the fee itself
    const acc = (await conn.getAccountInfo(new PublicKey(vault), "confirmed"))!;
    const guardian = new PublicKey(acc.data.slice(GUARDIAN_AT, GUARDIAN_AT + 32));
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: guardian, lamports: LAMPORTS_PER_SOL / 100 })), [deployer]);
    const relayerBefore = await conn.getBalance(new PublicKey(T.relayer));
    const stage = async (n: string) => { await p2.screenshot({ path: `${SHOTS}/${vp.name}-selfpay-${n}.png` }).catch(() => {}); };
    const close = p2.getByRole("button", { name: "Close", exact: true }).last();
    if (await close.isVisible()) await close.click();
    await p2.route("**/v1/actions/execute", (r) => r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "relayer_unavailable", message: "The relayer is out of SOL right now. Your funds are safe: you can withdraw paying the network fee from your Privy wallet.", selfPay: true }) }));
    await stage("start");
    await p2.getByRole("button", { name: "Send / Withdraw" }).click();
    await p2.getByLabel("Recipient address").fill(dest.toBase58());
    await p2.getByLabel("Amount").fill("0.01");
    await p2.getByRole("button", { name: "Review & sign" }).click();
    await stage("review");
    await p2.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await p2.getByTestId("selfpay-note").waitFor({ timeout: 60_000 });
    await stage("offer");
    await p2.getByRole("button", { name: "Pay fee from Privy wallet" }).click();
    await p2.getByText("Sent.").or(p2.locator("[role=dialog] .notice.error")).first().waitFor({ timeout: 60_000 });
    if (await p2.locator("[role=dialog] .notice.error").isVisible()) { await stage("error"); console.log(`  selfpay error: ${await p2.locator("[role=dialog] .notice.error").innerText()}`); return false; }
    await p2.unroute("**/v1/actions/execute");
    return (await conn.getBalance(dest)) === 170_000_000 && (await conn.getBalance(new PublicKey(T.relayer))) === relayerBefore;
  });

  // ---- the secret never leaves the browser ----
  const all = sent.join("\n").toLowerCase();
  const leaked = words.length === 24 && [words.join(" "), words.join("%20"), words.join("+"), words.slice(0, 4).join(" "), words.slice(10, 14).join(" ")].some((s) => all.includes(s));
  ok(`24 words never sent over the network (${sent.length} requests checked)`, !leaked);
  ok("no request carries a mnemonic/seed field", !/"(mnemonic|seed|words|secret|sk)"\s*:/.test(all));
  await ctx.close(); await ctx2.close();
}
await browser.close();
console.log(failures === 0 ? "\nWEB E2E: ALL OK" : `\nWEB E2E: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
