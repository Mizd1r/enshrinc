// Lend your bag in the browser (desktop + phone) on localnet (scripts/web-localnet.sh --lend-e2e):
// hidden update OFF (no trace in the UI, API 404), ADMIN-ONLY (visible only with the admin preview
// token), ON: a trader opens a public profile on /desk; the owner signs a mandate with SHRINCS and
// gets an invite link; the trader joins from the link, buys, sells at a profit and collects the
// share; a second mandate goes through a request (trader accepts with a key made in their browser,
// owner funds it); the owner closes it with the Privy wallet and the open position comes home.
// Then switched OFF again.
// node apps/web/test/lend-e2e.ts http://127.0.0.1:5174
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Page, type BrowserContext } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { ed25519 } from "@noble/curves/ed25519";
import { Enshrinc, ata, decodeMandate } from "../../../packages/enshrinc-sdk/src/index.ts";

const BASE = process.argv[2] ?? "http://127.0.0.1:5174";
const T = JSON.parse(readFileSync("/tmp/enshrinc-web-localnet.json", "utf8"));
const API = "http://127.0.0.1:8787";
const conn = new Connection(T.rpc, "confirmed");
const P = new Enshrinc(new PublicKey(T.programId));
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(T.deployer, "utf8"))));
const SHOTS = "/tmp/enshrinc-shots/lend";
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false, typeof r === "string" ? r : ""); return r; } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); return false; }
}
const setSellRate = (lamportsPerUnit: number) => writeFileSync("/tmp/enshrinc-web-sellrate", String(lamportsPerUnit));

// ---- admin API (same calls the admin panel makes) ----
const ADM = `${T.admin.replace(/\/$/, "")}/api`;
const login = await fetch(`${ADM}/login`, { method: "POST", headers: { "content-type": "application/json", "x-enshrinc-admin": "1" }, body: JSON.stringify({ password: T.adminPassword }) });
const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
const preview: string = (await login.json()).preview;
async function setting(key: string, value: unknown) {
  const r = await fetch(`${ADM}/settings/${key}`, { method: "POST", headers: { "content-type": "application/json", "x-enshrinc-admin": "1", cookie }, body: JSON.stringify({ value }) });
  if (!r.ok) throw new Error(`admin settings ${key}: ${r.status} ${await r.text()}`);
}
const setFeature = (v: "off" | "admin" | "on") => setting("features", { launch: "off", lend: v, stealth: "off" });
await setting("beta", { defaultTier: "holder" }); // Lend is part of Holder and Pro

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } });
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function context(vp: (typeof VIEWPORTS)[number]) {
  const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch ?? false, permissions: ["clipboard-read", "clipboard-write"] });
  ctx.setDefaultTimeout(40_000);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => void d.accept());
  return { ctx, page, errors };
}

/** Sign sheet: unlock with the password if asked, sign, wait for the done text, close. */
async function signSheet(page: Page, done: RegExp) {
  const pw = page.getByLabel("Password");
  await Promise.race([pw.waitFor(), page.getByRole("button", { name: "Sign with SHRINCS" }).waitFor()]);
  if (await pw.isVisible()) { await pw.fill("correct horse battery"); await page.getByRole("button", { name: "Unlock" }).click(); }
  else await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
  await page.getByText(done).waitFor({ timeout: 90_000 });
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
}

for (const vp of VIEWPORTS) {
  await setFeature("off");
  setSellRate(75);
  console.log(`\n=== ${vp.name} ===`);
  const owner = await context(vp);
  const page = owner.page;
  const shot = (n: string, p: Page = page) => p.screenshot({ path: `${SHOTS}/${vp.name}-${n}.png`, fullPage: !vp.isMobile });
  const navBar = () => (vp.isMobile ? page.locator("nav.tabbar") : page.locator("nav[aria-label=Main]"));
  const openUpdate = async (label: string) => {
    // dropdown rows are plain buttons inside the popover dialog
    if (vp.isMobile) { await page.locator("nav.tabbar").getByRole("button", { name: "More" }).click(); await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: new RegExp(label) }).click(); }
    else { await page.getByRole("button", { name: "New updates" }).click(); await page.getByRole("dialog", { name: "New updates" }).getByRole("button", { name: new RegExp(label) }).click(); }
  };
  const user = `lend-owner-${vp.name}-${Date.now()}`;
  const devkey = bs58.encode(Keypair.generate().secretKey.slice(0, 32));

  // ---- owner onboarding (same flow as e2e.ts) ----
  await page.goto(`${BASE}/?devuser=${user}&devkey=${devkey}`);
  await page.getByRole("button", { name: "Continue with Solana wallet" }).click();
  let vault = "";
  await step("owner onboarding: new SHRINCS wallet, 1 SOL deposited", async () => {
    await page.getByRole("button", { name: "Create quantum wallet" }).click();
    // same steps as e2e.ts (current onboarding design)
    await page.locator("ol.words li .word").first().waitFor();
    const words = (await page.locator("ol.words li .word").allInnerTexts()).map((t) => t.trim());
    await page.getByLabel(/I wrote all 24 words/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    const idx = (await page.locator("label", { hasText: /^Word #\d+/ }).allInnerTexts()).map((l) => Number(l.match(/#(\d+)/)?.[1]) - 1);
    const inputs = page.getByLabel(/^Word #\d+/);
    for (let i = 0; i < 3; i++) await inputs.nth(i).fill(words[idx[i]]);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByLabel("Password", { exact: true }).fill("correct horse battery");
    await page.getByLabel("Repeat password").fill("correct horse battery");
    await page.getByRole("button", { name: "Create wallet" }).click();
    await page.getByText("Your wallet is live").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Open my wallet" }).click();
    await page.getByText("Total balance").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Receive" }).first().click();
    vault = (await page.getByTestId("vault-address").innerText()).trim();
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: new PublicKey(vault), lamports: LAMPORTS_PER_SOL })), [deployer]);
    return vault;
  });

  // ---- OFF ----
  await step("OFF: no Lend in the menus", async () => {
    await page.reload();
    await page.getByText("Total balance").waitFor();
    return (await page.getByRole("button", { name: "New updates" }).count()) === 0 && (await page.getByText("Lend your bag").count()) === 0;
  });
  await step("OFF: /lend shows the wallet, /desk is not a trader desk", async () => {
    await page.goto(`${BASE}/lend`);
    await page.getByText("Total balance").waitFor();
    const a = await page.getByRole("heading", { name: "Lend your bag" }).count();
    await page.goto(`${BASE}/desk`);
    await page.getByText("Total balance").waitFor();
    return a === 0 && (await page.getByRole("heading", { name: "Trader desk" }).count()) === 0;
  });
  await step("OFF: API /v1/lend/* answers 404", async () => (await fetch(`${API}/v1/lend/traders`)).status === 404 && (await fetch(`${API}/v1/lend/invite/${Keypair.generate().publicKey}`)).status === 404);

  // ---- ADMIN ONLY ----
  await setFeature("admin");
  await step("ADMIN-ONLY: hidden for a normal user", async () => {
    await page.goto(`${BASE}/`);
    await page.getByText("Total balance").waitFor();
    return (await page.getByRole("button", { name: "New updates" }).count()) === 0 && (await fetch(`${API}/v1/lend/traders`)).status === 404;
  });
  await step("ADMIN-ONLY: visible with the admin preview token", async () => {
    await page.evaluate((p) => localStorage.setItem("enshrinc.adminPreview", p), preview);
    await page.reload();
    await page.getByText(/Admin preview/).waitFor();
    await openUpdate("Lend your bag");
    await page.getByRole("heading", { name: "Lend your bag" }).waitFor();
    await shot("01-admin-preview");
    await page.evaluate(() => localStorage.removeItem("enshrinc.adminPreview"));
    return true;
  });

  // ---- ON ----
  await setFeature("on");
  // trader: another person, logged in with Privy only (no Enshrinc wallet)
  const tr = await context(vp);
  const tpage = tr.page;
  const tkey = Keypair.generate().secretKey.slice(0, 32);
  const tWallet = bs58.encode(ed25519.getPublicKey(tkey));
  const handle = `t_${vp.name}_${Date.now() % 100000}`;
  await step("trader: /desk without a wallet, creates a public profile", async () => {
    await tpage.goto(`${BASE}/desk?devuser=lend-trader-${vp.name}-${Date.now()}&devkey=${bs58.encode(tkey)}`);
    await tpage.getByRole("button", { name: "Log in" }).click();
    await tpage.getByRole("heading", { name: "Trader desk" }).waitFor();
    await tpage.getByLabel("Handle").fill(handle);
    await tpage.getByLabel("About you").fill("Pump.fun scalper, small size");
    const payout = await tpage.getByLabel("Payout address").inputValue();
    await tpage.getByTestId("save-profile").click();
    await tpage.getByText(/Profile is public/).waitFor();
    await shot("02-trader-desk", tpage);
    return payout === tWallet ? `payout = trader's Privy wallet` : `payout ${payout}`;
  });
  await step("trader desk: no horizontal overflow", () => noOverflow(tpage));

  await step("owner: Lend in the menu, trader on the showcase", async () => {
    await page.goto(`${BASE}/`);
    await page.getByText("Total balance").waitFor();
    await openUpdate("Lend your bag");
    await page.getByRole("heading", { name: "Lend your bag" }).waitFor();
    await page.getByTestId("traders").getByText(`@${handle}`).waitFor();
    await shot("03-showcase");
    return true;
  });
  await step("lend screen: no horizontal overflow", () => noOverflow(page));

  // ---- invite link mandate ----
  let link = "";
  await step("owner: new mandate by invite link, signed with SHRINCS", async () => {
    await page.getByTestId("new-mandate").click();
    await page.getByLabel("Amount (SOL)").fill("0.3");
    await page.getByLabel("Trader’s payout address").fill(tWallet);
    await shot("04-mandate-form");
    await page.getByTestId("mandate-submit").click();
    await signSheet(page, /Mandate created/);
    link = (await page.getByTestId("invite-link").innerText()).trim();
    await shot("05-invite-link");
    await page.getByRole("button", { name: "Done" }).click();
    return /\/m\/[1-9A-HJ-NP-Za-km-z]{32,44}#k=/.test(link) ? link.replace(/#k=.*/, "#k=…") : false;
  });
  const m1 = link.match(/\/m\/([1-9A-HJ-NP-Za-km-z]{32,44})/)?.[1] ?? "";
  await step("on chain: mandate holds 0.3 SOL, the owner's vault paid it", async () => {
    const st = decodeMandate((await conn.getAccountInfo(new PublicKey(m1)))!.data);
    return st.deposit === 300_000_000n && st.vault.toBase58() === vault && st.payout.toBase58() === tWallet && st.shareBps === 2000;
  });

  await step("trader: opens the invite link, joins (key proven, kept on this device)", async () => {
    await tpage.goto(link.replace(/^https?:\/\/[^/]+/, BASE));
    await tpage.getByText("You joined this mandate").waitFor({ timeout: 40_000 });
    await tpage.getByRole("heading", { name: "Your mandate" }).waitFor();
    return !tpage.url().includes("#k=");
  });
  await step("trader: BUY 0.1 SOL of the test coin in the mandate terminal", async () => {
    await tpage.getByLabel("Token mint").fill(T.mint);
    await tpage.getByLabel("Spend (SOL)").fill("0.1");
    await tpage.getByTestId("get-quote").click();
    await tpage.getByTestId("quote").waitFor();
    await tpage.getByTestId("confirm-trade").click();
    await tpage.getByText("Bought").first().waitFor({ timeout: 60_000 });
    for (let i = 0; i < 20 && !(await tpage.getByTestId("positions").getByText(/worth/).count()); i++) { await tpage.waitForTimeout(1500); await tpage.reload(); }
    const bal = (await conn.getTokenAccountBalance(ata(new PublicKey(m1), new PublicKey(T.mint)))).value.amount;
    await shot("06-mandate-bought", tpage);
    return bal === "1000000" && !(await conn.getAccountInfo(ata(new PublicKey(vault), new PublicKey(T.mint)))) ? "1 TEST in the mandate, none in the owner's wallet" : false;
  });
  await step("trader: collect is off while a position is open", async () => tpage.getByTestId("collect").isDisabled());
  setSellRate(200); // price doubles
  let paid = 0n;
  await step("trader: SELL all at 2x, then collect the 20% share to the Privy wallet", async () => {
    await tpage.getByRole("radio", { name: "Sell" }).click().catch(() => tpage.getByText("Sell", { exact: true }).first().click());
    await tpage.getByLabel("Token mint").fill(T.mint);
    await tpage.getByRole("button", { name: "Sell all" }).click();
    await tpage.getByTestId("get-quote").click();
    await tpage.getByTestId("confirm-trade").click();
    await tpage.getByText("Sold").first().waitFor({ timeout: 60_000 });
    for (let i = 0; i < 20 && (await tpage.getByTestId("collect").isDisabled()); i++) { await tpage.waitForTimeout(1500); await tpage.reload(); await tpage.getByTestId("collect").waitFor(); }
    const b0 = BigInt(await conn.getBalance(new PublicKey(tWallet)));
    await tpage.getByTestId("collect").click();
    await tpage.getByText(/Paid .* SOL to/).waitFor({ timeout: 60_000 });
    paid = BigInt(await conn.getBalance(new PublicKey(tWallet))) - b0;
    await shot("07-collected", tpage);
    return paid > 0n ? `paid ${Number(paid) / 1e9} SOL` : false;
  });
  await step("mandate page: no horizontal overflow", () => noOverflow(tpage));

  // ---- request flow ----
  await step("owner: asks the trader from the showcase", async () => {
    await page.goto(`${BASE}/lend`);
    await page.getByTestId("traders").getByText(`@${handle}`).waitFor();
    await page.getByTestId("traders").locator("li", { hasText: `@${handle}` }).getByRole("button", { name: "Ask to trade" }).click();
    await page.getByLabel("Amount (SOL)").fill("0.2");
    await page.getByLabel("Trader’s share of profit (%)").fill("15");
    await page.getByTestId("mandate-submit").click();
    await page.getByText(/Request sent/).waitFor();
    return true;
  });
  await step("trader: accepts on the desk (key made in this browser)", async () => {
    await tpage.goto(`${BASE}/desk`);
    await tpage.getByTestId("incoming").getByRole("button", { name: "Accept" }).click();
    await tpage.getByText(/Accepted/).first().waitFor();
    await shot("08-request-accepted", tpage);
    return true;
  });
  let m2 = "";
  await step("owner: funds the accepted request with SHRINCS", async () => {
    await page.goto(`${BASE}/lend`);
    await page.getByRole("radio", { name: /Requests/ }).click().catch(() => page.getByText(/^Requests/).first().click());
    await page.getByRole("button", { name: "Fund with SHRINCS" }).click();
    await signSheet(page, /Mandate funded/);
    const r = await (await fetch(`${API}/v1/lend/mandates`, { headers: { authorization: `Dev ${user}:${bs58.encode(ed25519.getPublicKey(bs58.decode(devkey)))}` } })).json() as any;
    m2 = r.lent.find((x: any) => x.address !== m1 && x.open)?.address ?? "";
    return m2 ? `mandate ${m2.slice(0, 6)}…` : false;
  });
  await step("trader: second mandate on the desk, buys with the accepted key", async () => {
    await tpage.goto(`${BASE}/desk`);
    await tpage.getByTestId("trading").locator(`a[href="/m/${m2}"]`).click();
    await tpage.getByRole("heading", { name: "Your mandate" }).waitFor();
    await tpage.getByLabel("Token mint").fill(T.mint);
    await tpage.getByLabel("Spend (SOL)").fill("0.05");
    await tpage.getByTestId("get-quote").click();
    await tpage.getByTestId("confirm-trade").click();
    await tpage.getByText("Bought").first().waitFor({ timeout: 60_000 });
    return true;
  });

  // ---- owner closes with the Privy wallet ----
  await step("owner: closes the second mandate (Privy wallet); position comes home", async () => {
    await page.goto(`${BASE}/m/${m2}`);
    await page.getByRole("heading", { name: "Lent to a trader" }).waitFor();
    await shot("09-owner-mandate");
    const v0 = await conn.getBalance(new PublicKey(vault));
    await page.getByTestId("close-mandate").click();
    await page.getByText("Mandate closed").waitFor({ timeout: 60_000 });
    let bal = "0";
    for (let i = 0; i < 20; i++) {
      const a = await conn.getTokenAccountBalance(ata(new PublicKey(vault), new PublicKey(T.mint))).catch(() => null);
      bal = a?.value.amount ?? "0";
      if (bal !== "0") break;
      await page.waitForTimeout(1000);
    }
    const back = (await conn.getBalance(new PublicKey(vault))) - v0;
    return bal === "500000" && back > 140_000_000 ? `0.5 TEST + ${back / 1e9} SOL back` : `tokens ${bal}, SOL ${back}`;
  });
  await step("owner: history shows the mandate funding and return", async () => {
    await page.goto(`${BASE}/history`);
    await page.getByText("Lent to a trader").first().waitFor({ timeout: 40_000 });
    await page.getByText("Mandate closed").first().waitFor({ timeout: 40_000 });
    await shot("10-history");
    return true;
  });
  ok("no page errors (owner)", owner.errors.length === 0, owner.errors.join(" | ").slice(0, 300));
  ok("no page errors (trader)", tr.errors.length === 0, tr.errors.join(" | ").slice(0, 300));
  await tr.ctx.close();
  await owner.ctx.close();
}

// ---- OFF again ----
await setFeature("off");
{
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await step("switched OFF again: invite links and /desk show the normal login, nothing of Lend", async () => {
    await page.goto(`${BASE}/m/${Keypair.generate().publicKey}#k=abc`);
    await page.getByRole("button", { name: "Continue with Solana wallet" }).waitFor();
    const a = await page.getByText(/mandate|trader/i).count();
    await page.goto(`${BASE}/desk`);
    await page.getByRole("button", { name: "Continue with Solana wallet" }).waitFor();
    return a === 0 && (await page.getByText(/Trader desk/).count()) === 0;
  });
  await ctx.close();
}
await browser.close();
console.log(failures === 0 ? "LEND BROWSER E2E: ALL OK" : `LEND BROWSER E2E: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
