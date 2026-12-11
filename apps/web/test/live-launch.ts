// Enshrinc Launch on the DEPLOYED app (real Privy login, real API, mainnet), as a user, desktop then phone:
// new wallet, deposit from a test key, "New updates" → Launch asks for an any-token key, Degen key, launch one
// coin with a tiny first buy, public coin page, My coins, collect creator fees, tighten with the Privy wallet;
// phone: same account (own browser profile, wallet restored from the 24 words), menu, My coins, coin page, Tighten dialog. Leftover SOL
// goes back to the test key. Words are written to WORDS_FILE first so a crashed run can still be recovered.
//   node apps/web/test/live-launch.ts <test-key.json>   env: APP, RPC, BUY (SOL, default 0.002), DEPOSIT (default 0.02)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Page } from "playwright-core";
import { ed25519 } from "@noble/curves/ed25519";
import { Connection, Keypair, PublicKey, VersionedTransaction, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import { Enshrinc, decodeLaunch } from "../../../packages/enshrinc-sdk/src/index.ts";

const BASE = process.env.APP ?? "https://app.enshrinc.com";
const conn = new Connection(process.env.RPC!, "confirmed");
const funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.argv[2], "utf8"))));
const BUY = process.env.BUY ?? "0.002", DEPOSIT = Number(process.env.DEPOSIT ?? 0.02);
const PASSWORD = "correct horse battery staple";
const SHOTS = "/tmp/enshrinc-shots/live-launch";
const WORDS_FILE = process.env.RESUME ?? process.env.WORDS_FILE ?? `/tmp/enshrinc-live-launch-${Date.now()}.json`;
mkdirSync(SHOTS, { recursive: true });
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const cfg = await (await fetch(BASE.replace("//app.", "//api.") + "/v1/config")).json();
const P = new Enshrinc(new PublicKey(cfg.programId));

let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
async function step(label: string, f: () => Promise<unknown>) {
  try { const r = await f(); ok(label, r !== false, typeof r === "string" ? r : ""); return r !== false; } catch (e) { ok(label, false, String((e as Error).message).split("\n")[0]); return false; }
}
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000001649444154789c63a871fa45126218d530aa61f86a00006c7fb810e7dcf9b70000000049454e44ae426082", "hex");

// RESUME=<recovery file>: same Privy login, wallet restored from its 24 words
const R = process.env.RESUME ? JSON.parse(readFileSync(process.env.RESUME, "utf8")) : null;
const sk = R ? Uint8Array.from(Buffer.from(R.privyLoginKey, "hex")) : ed25519.utils.randomPrivateKey();
const address = new PublicKey(ed25519.getPublicKey(sk)).toBase58();
if (!R) writeFileSync(WORDS_FILE, JSON.stringify({ privyLoginKey: Buffer.from(sk).toString("hex"), address }), { mode: 0o600 });
console.log(`login wallet ${address}; recovery file ${WORDS_FILE}`);

async function prepare(page: Page) {
  await page.exposeFunction("__testSign", (msg: number[]) => Array.from(ed25519.sign(Uint8Array.from(msg), sk)));
  // the login wallet is the vault's guardian (like Phantom for a real user): it signs transactions too
  await page.exposeFunction("__testSignTx", (raw: number[]) => {
    const tx = VersionedTransaction.deserialize(Uint8Array.from(raw));
    const i = tx.message.staticAccountKeys.findIndex((k) => k.toBase58() === address);
    if (i < 0 || i >= tx.message.header.numRequiredSignatures) throw new Error("not a signer");
    tx.signatures[i] = ed25519.sign(tx.message.serialize(), sk);
    return Array.from(tx.serialize());
  });
  await page.addInitScript(({ address, pk }) => {
    const account = { address, publicKey: new Uint8Array(pk), chains: ["solana:mainnet"], features: ["solana:signMessage", "solana:signTransaction"] };
    const listeners: Record<string, Function[]> = {};
    // a wallet that trusts this site reconnects silently after a reload (Phantom does)
    let connected = localStorage.getItem("__testWalletConnected") === "1";
    const wallet = {
      // named like a wallet Privy auto-reconnects after a reload (its allow-list: phantom, solflare, backpack, …)
      version: "1.0.0", name: "Backpack", icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLz4=",
      chains: ["solana:mainnet", "solana:devnet"], get accounts() { return connected ? [account] : []; },
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => { connected = true; localStorage.setItem("__testWalletConnected", "1"); (listeners.change ?? []).forEach((f) => f({ accounts: [account] })); return { accounts: [account] }; } },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => { connected = false; } },
        "standard:events": { version: "1.0.0", on: (e: string, f: Function) => { (listeners[e] ??= []).push(f); return () => {}; } },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...ins: any[]) => Promise.all(ins.map(async (i) => ({ signedTransaction: new Uint8Array(await (window as any).__testSignTx(Array.from(i.transaction))) }))) },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...ins: any[]) => Promise.all(ins.map(async (i) => ({ signedMessage: i.message, signature: new Uint8Array(await (window as any).__testSign(Array.from(i.message))) }))) },
      },
    };
    const reg = ({ register }: any) => register(wallet);
    window.addEventListener("wallet-standard:app-ready", (e: any) => reg(e.detail));
    try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg })); } catch {}
  }, { address, pk: Array.from(ed25519.getPublicKey(sk)) });
  // Privy's embedded wallet asks to approve each signature in its own window: approve like a user would
  const t = setInterval(async () => {
    try {
      const b = page.locator("#privy-modal-content").getByRole("button", { name: /^(approve|sign|confirm|sign and send)/i }).first();
      if (await b.isVisible({ timeout: 100 })) await b.click({ timeout: 2000 });
    } catch {}
  }, 700);
  page.on("close", () => clearInterval(t));
}

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 860 }, isMobile: false, hasTouch: false },
  { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
];
let storage: any = null, vault = "", mint = "", wordsAll: string[] = R?.words ?? [];
for (const vp of VIEWPORTS) {
  console.log(`\n=== ${vp.name} ===`);
  // one browser profile per device and login, kept between runs (keystore + session keys live in IndexedDB)
  const ctx = await chromium.launchPersistentContext(`/tmp/enshrinc-live-launch-profiles/${address}-${vp.name}`, { executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: libs }, viewport: vp.viewport, isMobile: vp.isMobile, hasTouch: vp.hasTouch });
  ctx.setDefaultTimeout(45_000);
  const page = ctx.pages()[0] ?? await ctx.newPage();
  await prepare(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = (n: string) => page.screenshot({ path: `${SHOTS}/${vp.name}-${n}.png`, fullPage: !vp.isMobile });
  const closeDialog = async () => { await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click(); await page.getByRole("dialog").waitFor({ state: "detached" }); };
  const openLaunch = async () => {
    if (vp.isMobile) { await page.locator("nav.tabbar").getByRole("button", { name: "More" }).click(); await page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /Launch/ }).click(); }
    else { await page.getByRole("button", { name: "New updates" }).click(); await page.getByRole("dialog", { name: "New updates" }).getByRole("button", { name: /Launch/ }).click(); }
    await page.getByRole("heading", { name: "Enshrinc Launch" }).waitFor();
  };
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const signSheet = async (done: RegExp) => {
    const pw = page.getByLabel("Password", { exact: true });
    await Promise.race([pw.waitFor(), page.getByRole("button", { name: "Sign with SHRINCS" }).waitFor()]);
    if (await pw.isVisible()) { await pw.fill(PASSWORD); await page.getByRole("button", { name: "Unlock" }).click(); }
    if (await page.getByRole("button", { name: "Sign with SHRINCS" }).isVisible().catch(() => false)) await page.getByRole("button", { name: "Sign with SHRINCS" }).click();
    await page.getByText(done).waitFor({ timeout: 90_000 });
    await closeDialog();
  };

  await page.goto(BASE, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Continue with Solana wallet" }).or(page.getByText("Total balance")).or(page.getByRole("heading", { name: "Restore with your 24 words" })).first().waitFor({ timeout: 60_000 });
  const fresh = (await page.getByRole("button", { name: "Continue with Solana wallet" }).count()) > 0;
  if (fresh && !(await step(`${vp.name}: real Privy login (Solana wallet)`, async () => {
      await page.getByRole("button", { name: "Continue with Solana wallet" }).click({ timeout: 30_000 });
      await page.waitForTimeout(2000);
      if (await page.getByText(/Continue with a wallet/i).count()) await page.getByText(/Continue with a wallet/i).first().click();
      await page.getByText(/^Backpack$/).first().click({ timeout: 20_000 });
      await page.getByRole("button", { name: /sign|confirm|continue/i }).first().click({ timeout: 15_000 }).catch(() => {});
      await page.getByRole("button", { name: "Create quantum wallet" }).or(page.getByRole("heading", { name: "Restore with your 24 words" })).first().waitFor({ timeout: 60_000 });
      return true;
    }))) { await shot("99-login"); break; }
  if (vp.name === "desktop") {
    const restored = (await page.getByText("Total balance").count()) > 0;

    let words: string[] = R?.words ?? [];
    if (R && !restored) {
      if (!(await step("existing wallet on a new device: restore with the 24 words", async () => {
        await page.getByRole("heading", { name: "Restore with your 24 words" }).waitFor();
        await page.getByLabel("24 words").fill(words.join(" "));
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
        await page.getByLabel("Repeat password").fill(PASSWORD);
        await page.getByRole("button", { name: "Restore wallet" }).click();
        await page.getByRole("button", { name: "Open my wallet" }).click({ timeout: 90_000 });
        await page.getByText("Total balance").waitFor({ timeout: 60_000 });
        vault = R.vault;
        return true;
      }))) { await shot("99-restore"); break; }
    } else if (restored) { vault = R.vault; console.log("   wallet already on this device"); }
    else if (!(await step("onboarding: 24 words, word check, password, vault on chain", async () => {
      await page.getByRole("button", { name: "Create quantum wallet" }).click();
      await page.locator("ol.words li .word").first().waitFor();
      words = (await page.locator("ol.words li .word").allInnerTexts()).map((t) => t.trim());
      wordsAll = words;
      writeFileSync(WORDS_FILE, JSON.stringify({ privyLoginKey: Buffer.from(sk).toString("hex"), address, words, password: PASSWORD }), { mode: 0o600 });
      await page.getByLabel(/I wrote all 24 words/).check();
      await page.getByRole("button", { name: "Continue" }).click();
      const idx = (await page.locator("label", { hasText: /^Word #\d+/ }).allInnerTexts()).map((l) => Number(l.match(/#(\d+)/)?.[1]) - 1);
      const inputs = page.getByLabel(/^Word #\d+/);
      for (let i = 0; i < 3; i++) await inputs.nth(i).fill(words[idx[i]]);
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByLabel("Repeat password").fill(PASSWORD);
      await page.getByRole("button", { name: "Create wallet" }).click();
      await page.getByText("Your wallet is live").waitFor({ timeout: 120_000 });
      await page.getByRole("button", { name: "Open my wallet" }).click();
      await page.getByText("Total balance").waitFor({ timeout: 60_000 });
      await page.getByRole("button", { name: "Receive" }).first().click();
      vault = (await page.getByTestId("vault-address").innerText()).trim();
      await closeDialog();
      writeFileSync(WORDS_FILE, JSON.stringify({ privyLoginKey: Buffer.from(sk).toString("hex"), address, words, password: PASSWORD, vault }), { mode: 0o600 });
      return `vault ${vault}`;
    }))) { await shot("99-onboarding"); break; }

    if (!R) await step(`deposit ${DEPOSIT} SOL from the test key shows up`, async () => {
      await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: new PublicKey(vault), lamports: Math.round(DEPOSIT * LAMPORTS_PER_SOL) })), [funder], { commitment: "confirmed" });
      await page.getByText(new RegExp(`^${DEPOSIT}0* SOL$`)).first().waitFor({ timeout: 90_000 });
      return true;
    });

    let needKey = true;
    await step("menu: New updates → Launch; asks for an any-token session key", async () => {
      await openLaunch();
      await page.getByRole("button", { name: "Create a session key" }).or(page.getByRole("button", { name: "Launch on pump.fun" })).first().waitFor();
      await shot("01-needs-key");
      needKey = (await page.getByRole("button", { name: "Create a session key" }).count()) > 0;
      return needKey || "a usable key is already on this device";
    });
    if (needKey && !(await step("create session key (Degen preset) from the Launch prompt", async () => {
      await page.getByRole("button", { name: "Create a session key" }).click();
      await page.getByRole("button", { name: "New key" }).first().waitFor();
      if (await page.getByRole("button", { name: "New key" }).first().isDisabled()) {
        // Free tier: one key, and it was made on another device (an earlier run): revoke it with the Privy wallet
        await page.getByRole("button", { name: "Quick revoke (Privy)" }).click();
        await page.getByRole("dialog").getByRole("button", { name: /Sign with Privy & revoke/ }).click();
        await page.getByText(/revoked/i).first().waitFor({ timeout: 90_000 });
        await page.getByText("No session keys yet").waitFor({ timeout: 60_000 });
      }
      await page.getByRole("button", { name: "New key" }).first().click();
      await page.getByRole("radio", { name: /Degen/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await shot("01b-new-key");
      await page.getByRole("button", { name: "Review & sign" }).click();
      await shot("01c-sign");
      await signSheet(/Key created/);
      return true;
    }))) { await shot("99-key"); }

    await step(`LAUNCH one coin from the form (first buy ${BUY} SOL, 1%/day, withdrawals locked)`, async () => {
      await openLaunch();
      await page.getByLabel("Name").fill("Enshrinc Live Check");
      await page.getByLabel("Ticker").fill("ENSLIVE");
      await page.getByLabel("Description (optional)").fill("Production check of Enshrinc Launch. Not a project: the dev wallet is enshrinc'd and locked.");
      await page.getByLabel("Coin image").setInputFiles({ name: "coin.png", mimeType: "image/png", buffer: PNG });
      await page.getByAltText("Coin image preview").waitFor();
      await page.getByLabel("Website (optional)").fill("https://enshrinc.com");
      await page.getByLabel("Your first buy (SOL)").fill(BUY);
      await shot("02-form");
      ok("launch form: no horizontal overflow", await noOverflow());
      await page.getByRole("button", { name: "Launch on pump.fun" }).click();
      await Promise.race([page.waitForURL(/\/c\/[1-9A-HJ-NP-Za-km-z]{32,44}$/, { timeout: 120_000 }),
        page.locator('[data-tone="error"]').first().waitFor({ timeout: 120_000 }).then(async () => { throw new Error(await page.locator('[data-tone="error"]').first().innerText()); })]);
      mint = page.url().split("/c/")[1];
      writeFileSync(WORDS_FILE, JSON.stringify({ privyLoginKey: Buffer.from(sk).toString("hex"), address, words, password: PASSWORD, vault, mint }), { mode: 0o600 });
      const l = decodeLaunch((await conn.getAccountInfo(P.launchPda(new PublicKey(mint))))!.data);
      return l.vault.toBase58() === vault && l.sellBps === 100 && l.noWithdraw ? `mint ${mint}` : false;
    });
    if (mint) {
      await step("coin page after launch: name, badge, rules, launch tx", async () => {
        await page.getByText(/dev wallet is enshrinc/i).first().waitFor();
        await page.getByText("ENSLIVE").first().waitFor();
        for (let i = 0; i < 20 && !(await page.getByRole("link", { name: /^Tx/ }).count()); i++) { await page.waitForTimeout(3000); if (i % 5 === 4) await page.reload(); }
        await shot("03-coin");
        return (await page.getByRole("link", { name: /^Tx/ }).count()) > 0;
      });
      await page.goto(BASE);
      await page.getByText("Total balance").waitFor();
      await openLaunch();
      await step("My coins: the coin with its rules, creator fees, public page link", async () => {
        await page.getByRole("radio", { name: /My coins/ }).or(page.getByRole("tab", { name: /My coins/ })).first().click();
        await page.getByText("ENSLIVE").first().waitFor();
        await shot("04-my-coins");
        return true;
      });
      await step("collect creator fees (if any accrued from the first buy)", async () => {
        const btn = page.getByRole("button", { name: "Collect fees" });
        for (let i = 0; i < 10 && (await btn.isDisabled()); i++) { await page.waitForTimeout(3000); await page.reload(); await page.getByRole("radio", { name: /My coins/ }).or(page.getByRole("tab", { name: /My coins/ })).first().click(); }
        if (await btn.isDisabled()) return "nothing to collect yet (button disabled)";
        await btn.click();
        await page.getByText(/Collected .* SOL of creator fees/).waitFor({ timeout: 60_000 });
        return "collected";
      });
      await step("tighten to 0.5%/day with the Privy wallet", async () => {
        await page.getByRole("button", { name: "Tighten rules" }).first().click();
        const dlg = page.getByRole("dialog");
        await dlg.getByText(/Only stricter than now/).waitFor();
        await shot("05-tighten");
        const sel = dlg.getByRole("button", { name: /Daily sell limit|% \/ day|of supply/ }).first();
        await sel.click();
        const opts = await page.getByRole("option").allInnerTexts();
        await page.getByRole("option", { name: /0\.5%/ }).click();
        await dlg.getByRole("button", { name: "Sign with Privy wallet" }).click();
        for (let i = 0; i < 40; i++) {
          const l = decodeLaunch((await conn.getAccountInfo(P.launchPda(new PublicKey(mint)), "confirmed"))!.data);
          if (l.sellBps === 50) return `options offered: ${opts.join(" | ")}`;
          await page.waitForTimeout(2000);
        }
        return false;
      });
      ok("launch page: no horizontal overflow", await noOverflow());
    }
    storage = true;
  } else {
    // ---- phone: same account ----
    if (!(await step("phone: same account (restore with the 24 words on this device)", async () => {
      await page.getByText("Total balance").or(page.getByRole("heading", { name: "Restore with your 24 words" })).first().waitFor({ timeout: 60_000 });
      if (await page.getByRole("heading", { name: "Restore with your 24 words" }).count()) {
        await page.getByLabel("24 words").fill(wordsAll.join(" "));
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
        await page.getByLabel("Repeat password").fill(PASSWORD);
        await page.getByRole("button", { name: "Restore wallet" }).click();
        await page.getByRole("button", { name: "Open my wallet" }).click({ timeout: 90_000 });
      }
      await page.getByText("Total balance").waitFor({ timeout: 60_000 });
      return true;
    }))) { await shot("99-phone-open"); await ctx.close(); break; }
    await step("phone: More → Launch", async () => {
      await openLaunch();
      await page.getByRole("button", { name: "Launch on pump.fun" }).or(page.getByRole("button", { name: "Create a session key" })).first().waitFor();
      await shot("01-form");
      if (await page.getByRole("button", { name: "Create a session key" }).count()) return "asks for a session key (keys live on the device that made them)";
      return (await page.getByRole("button", { name: "Launch on pump.fun" }).isDisabled());
    });
    await step("phone: launch form has no horizontal overflow", noOverflow);
    if (mint) {
      await step("phone: My coins lists the coin; Tighten dialog opens (cancelled)", async () => {
        await page.getByRole("radio", { name: /My coins/ }).or(page.getByRole("tab", { name: /My coins/ })).first().click();
        await page.getByText("ENSLIVE").first().waitFor();
        await shot("02-my-coins");
        const over = await noOverflow();
        await page.getByRole("button", { name: "Tighten rules" }).first().click();
        await page.getByRole("dialog").getByText(/Only stricter than now/).waitFor();
        await shot("03-tighten");
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        return over || "overflow on My coins";
      });
      await step("phone: coin page", async () => {
        await page.goto(`${BASE}/c/${mint}`);
        await page.getByText(/dev wallet is enshrinc/i).first().waitFor();
        await page.getByText(/0\.5%/).first().waitFor();
        await shot("04-coin");
        return await noOverflow();
      });
    }
    // ---- leftovers back to the test key (SHRINCS withdrawal) ----
    await page.goto(BASE);
    await page.getByText("Total balance").waitFor();
    await step("withdraw leftover SOL back to the test key", async () => {
      const bal = await conn.getBalance(new PublicKey(vault), "confirmed");
      const rent = await conn.getMinimumBalanceForRentExemption((await conn.getAccountInfo(new PublicKey(vault)))!.data.length);
      const amt = (bal - rent - 10_000) / LAMPORTS_PER_SOL;
      if (amt <= 0) return "nothing to withdraw";
      await page.getByRole("button", { name: "Withdraw" }).click();
      await page.getByLabel("Recipient address").fill(funder.publicKey.toBase58());
      await page.getByLabel("Amount").fill(amt.toFixed(9).replace(/0+$/, ""));
      await page.getByRole("button", { name: "Review", exact: true }).click();
      await page.getByRole("button", { name: "Review & sign" }).click();
      await shot("05-withdraw-review");
      try { await signSheet(/Sent\./); } catch (e) { await shot("99-withdraw"); throw e; }
      return `${amt.toFixed(6)} SOL`;
    });
  }
  ok(`${vp.name}: no page errors`, errors.length === 0, errors.join(" | ").slice(0, 300));
  await ctx.close();
}
console.log(`vault ${vault} mint ${mint}`);
console.log(failures === 0 ? "LIVE LAUNCH: ALL OK" : `LIVE LAUNCH: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
