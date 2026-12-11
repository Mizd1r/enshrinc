// Screenshots of the real app for the landing page (apps/landing/public/shots), taken on the localnet
// stack (scripts/web-localnet.sh). Real flows: create a wallet, deposit, create a session key, buy;
// only presentation is adjusted in the responses (mainnet label, a readable test token name).
// node apps/web/test/landing-shots.ts [http://127.0.0.1:5174]  → PNGs in $OUT (default /tmp/enshrinc-landing-shots)
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { chromium, type Page } from "playwright-core";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const BASE = process.argv[2] ?? "http://127.0.0.1:5174";
const OUT = process.env.OUT ?? "/tmp/enshrinc-landing-shots";
mkdirSync(OUT, { recursive: true });
const T = JSON.parse(readFileSync("/tmp/enshrinc-web-localnet.json", "utf8"));
const conn = new Connection(T.rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(T.deployer, "utf8"))));
const b = await chromium.launch({ executablePath: `${homedir()}/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome`, env: { ...process.env, LD_LIBRARY_PATH: `${homedir()}/.local/chromelibs/usr/lib/x86_64-linux-gnu` } });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
ctx.setDefaultTimeout(60_000);
// presentation only: mainnet label and a readable token instead of the e2e's hostile test metadata
await ctx.route("http://127.0.0.1:8787/**", async (route) => {
  const r = await route.fetch();
  let body = await r.text();
  body = body.replaceAll('"network":"localnet"', '"network":"mainnet-beta"')
    .replaceAll(String.raw`Test <img src=x onerror=\"window.__xss=1\"> Coin`, "Quantum Cat").replaceAll("TEST<script>", "QBIT");
  await route.fulfill({ response: r, body });
});
const p = await ctx.newPage();
const shot = (n: string) => p.screenshot({ path: `${OUT}/${n}.png` });
const devkey = bs58.encode(Keypair.generate().secretKey.slice(0, 32));

await p.goto(`${BASE}/?devuser=shots-${Date.now()}&devlabel=Alex&devkey=${devkey}`);
await p.getByRole("button", { name: "Continue with Solana wallet" }).click();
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
await p.getByText("Your wallet is live").waitFor();
await p.waitForTimeout(1200);
await shot("onboarding-done");
const vault = (await p.locator("p.mono").first().innerText()).trim();
await p.getByRole("button", { name: "Open my wallet" }).click();

await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: new PublicKey(vault), lamports: 42.5 * LAMPORTS_PER_SOL })), [deployer]);
await p.getByText(/^42\.5 SOL$/).waitFor();

// session key (Degen) and one buy, so the dashboard has a position and activity
const nav = (l: string) => p.locator('nav[aria-label="Main"]').getByRole("link", { name: l, exact: true }).click();
await nav("Keys");
await p.getByRole("button", { name: "New key" }).first().click();
await p.getByRole("radio", { name: /Degen/ }).click();
await p.getByRole("button", { name: "Continue" }).click();
await p.getByRole("button", { name: "Review & sign" }).click();
await p.getByRole("button", { name: "Sign with SHRINCS" }).click();
await p.getByText(/Key created/).waitFor();
await p.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
await nav("Trade");
await p.getByLabel("Token address or search").fill(T.mint);
await p.getByRole("button", { name: "Open" }).click();
await p.getByLabel("Amount (SOL)").fill("0.5");
await p.getByRole("button", { name: /Buy QBIT/ }).click();
await p.getByRole("button", { name: /Confirm buy/ }).click();
await p.getByText("Trade sent.").first().waitFor();
await p.waitForTimeout(4000);
await p.getByLabel("Amount (SOL)").fill("0.25");
await p.getByRole("button", { name: /Buy QBIT/ }).click();
await p.getByText("You get").waitFor();
await p.mouse.move(0, 0);
await p.evaluate(() => window.scrollTo(0, 0));
await p.waitForTimeout(1500);
await shot("trade");

await nav("Dashboard");
await p.locator("ul.positions li, table tbody tr").first().waitFor().catch(() => {});
await p.waitForTimeout(5000);
await shot("home");

await p.getByRole("button", { name: "Withdraw" }).click();
await p.getByLabel("Recipient address").fill(Keypair.generate().publicKey.toBase58());
await p.getByLabel("Amount").fill("2.5");
await p.getByRole("button", { name: "Review", exact: true }).click();
await p.waitForTimeout(800);
await shot("send");
await b.close();
console.log("shots in", OUT);
