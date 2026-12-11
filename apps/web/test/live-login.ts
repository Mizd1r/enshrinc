// Real Privy login on the deployed app (no DEV_AUTH): a wallet-standard Solana test wallet with a
// fresh keypair is injected, Privy runs its real Sign-In-With-Solana flow, the app gets a Privy
// session and the API accepts the access token. Checks: only Solana options, login succeeds,
// embedded Solana wallet appears, API /v1/me answers. node apps/web/test/live-login.ts [url]
import { homedir } from "node:os";
import { chromium } from "playwright-core";
import { ed25519 } from "@noble/curves/ed25519";
import { PublicKey } from "@solana/web3.js";

const URL_ = process.argv[2] ?? "https://app.enshrinc.com";
const exe = process.env.CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`;
const libs = process.env.CHROME_LIBS ?? `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu`;
const browser = await chromium.launch({ executablePath: exe, headless: true, env: { ...process.env, LD_LIBRARY_PATH: libs } });
let fails = 0;
const ok = (l: string, c: boolean, x = "") => { console.log(`${c ? "ok  " : "FAIL"} ${l}${x ? `: ${x}` : ""}`); if (!c) fails++; };

for (const vp of [{ name: "desktop", viewport: { width: 1280, height: 860 } }, { name: "phone", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }]) {
  const sk = ed25519.utils.randomPrivateKey();
  const pk = ed25519.getPublicKey(sk);
  const address = new PublicKey(pk).toBase58();
  const ctx = await browser.newContext(vp);
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.exposeFunction("__testSign", (msg: number[]) => Array.from(ed25519.sign(Uint8Array.from(msg), sk)));
  await page.addInitScript(({ address, pk }) => {
    const account = { address, publicKey: new Uint8Array(pk), chains: ["solana:mainnet"], features: ["solana:signMessage"] };
    const listeners: Record<string, Function[]> = {};
    const wallet = {
      version: "1.0.0", name: "Enshrinc Test Wallet", icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnLz4=",
      chains: ["solana:mainnet", "solana:devnet"], get accounts() { return connected ? [account] : []; },
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => { connected = true; (listeners.change ?? []).forEach((f) => f({ accounts: [account] })); return { accounts: [account] }; } },
        "standard:disconnect": { version: "1.0.0", disconnect: async () => { connected = false; } },
        "standard:events": { version: "1.0.0", on: (e: string, f: Function) => { (listeners[e] ??= []).push(f); return () => {}; } },
        "solana:signMessage": { version: "1.0.0", signMessage: async (...ins: any[]) => Promise.all(ins.map(async (i) => ({ signedMessage: i.message, signature: new Uint8Array(await (window as any).__testSign(Array.from(i.message))) }))) },
      },
    };
    let connected = false;
    const reg = ({ register }: any) => register(wallet);
    window.addEventListener("wallet-standard:app-ready", (e: any) => reg(e.detail));
    try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg })); } catch {}
  }, { address, pk: Array.from(pk) });

  let me: any = null;
  page.on("response", async (r) => { if (/\/v1\/(me|account)/.test(r.url()) && r.status() === 200) me = await r.json().catch(() => null); });
  await page.goto(URL_, { waitUntil: "domcontentloaded" });
  // /login (the landing page's "Open app") opens the Privy window by itself; elsewhere press Log in
  const direct = /\/login\/?$|[?&]login/.test(URL_);
  if (!direct) await page.getByRole("button", { name: "Continue with Solana wallet" }).click({ timeout: 30_000 });
  else await page.getByText(/Continue with a wallet/i).first().waitFor({ timeout: 30_000 }).then(() => ok(`${vp.name}: /login opens Privy without a click`, true), () => ok(`${vp.name}: /login opens Privy without a click`, false));
  await page.waitForTimeout(2500);
  const modalText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  await page.screenshot({ path: `/tmp/enshrinc-shots/live-login-${vp.name}-modal.png` });
  console.log("modal:", modalText.slice(0, 400));
  ok(`${vp.name}: no Ethereum options`, !/metamask|coinbase wallet|rainbow|ethereum|walletconnect|1inch|search through/i.test(modalText));
  // the login screen's wallet button opens the wallet list directly; /login shows email + "Continue with a wallet"
  if (await page.getByText(/Continue with a wallet/i).count()) await page.getByText(/Continue with a wallet/i).first().click({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  const walletsText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  console.log("wallets:", walletsText.slice(-300));
  ok(`${vp.name}: wallet list is Solana-only`, /Phantom/.test(walletsText) && !/metamask|coinbase|rainbow|walletconnect|1inch|search through/i.test(walletsText));
  await page.getByText(/Enshrinc Test Wallet/).first().click({ timeout: 15_000 });
  // Privy asks to sign the SIWS message after connecting
  const signBtn = page.getByRole("button", { name: /sign|confirm|continue/i }).first();
  await signBtn.click({ timeout: 15_000 }).catch(() => {});
  await page.getByRole("button", { name: "Continue with Solana wallet" }).waitFor({ state: "detached", timeout: 45_000 }).catch(() => {});
  await page.waitForTimeout(6000);
  const after = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  await page.screenshot({ path: `/tmp/enshrinc-shots/live-login-${vp.name}.png` });
  const loggedIn = !(await page.getByRole("button", { name: "Continue with Solana wallet" }).count()) && /quantum|wallet|log out|create/i.test(after);
  // a new user lands on wallet creation (24 words), with /login gone from the address bar
  ok(`${vp.name}: new user goes to onboarding`, /Create your quantum-safe wallet/.test(after) && !page.url().includes("/login"), page.url());
  ok(`${vp.name}: real Privy login with ${address.slice(0, 4)}…`, loggedIn, after.slice(0, 200));
  const token = await page.evaluate(() => localStorage.getItem("privy:token"));
  if (token) {
    const r = await fetch("https://api.enshrinc.com/v1/me", { headers: { authorization: `Bearer ${JSON.parse(token)}` } });
    ok(`${vp.name}: API accepts the Privy token`, r.status === 200, `${r.status} ${(await r.text()).slice(0, 200)}`);
  } else ok(`${vp.name}: Privy access token stored`, false);
  // already logged in: /login goes straight on, no Privy window
  await page.goto(URL_.replace(/\/login\/?$/, "") + "/login");
  await page.getByText(/Create your quantum-safe wallet|Total balance/).first().waitFor({ timeout: 30_000 }).catch(() => {});
  ok(`${vp.name}: logged in + /login → straight to the app`, !page.url().includes("/login") && !(await page.getByText(/Continue with a wallet/i).count()), page.url());
  ok(`${vp.name}: no page errors`, errs.length === 0, errs.join(" | ").slice(0, 300));
  await ctx.close();
}
await browser.close();
console.log(fails ? `LIVE LOGIN: ${fails} FAILURES` : "LIVE LOGIN: ALL OK");
process.exit(fails ? 1 : 0);
