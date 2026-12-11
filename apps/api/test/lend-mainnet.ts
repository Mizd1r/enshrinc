// Lend your bag on MAINNET with tiny amounts, through an in-process API that uses the real relayer
// (run on the server) but its own database and DEV_AUTH logins, so the production API and its
// settings are untouched. The owner's Privy wallet is a separate test key funded by the operator;
// the trader is a throwaway key. Whatever is left goes back to the test key at the end.
//   node --env-file=/etc/enshrinc/enshrinc.env apps/api/test/lend-mainnet.ts <test-key.json> <coin-mint>
//   env: DATABASE_URL (throwaway DB), ADMIN_TEST_PASSWORD, SMOKE_WORDS (resume with the same vault)
import { readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { ed25519 } from "@noble/curves/ed25519";
import { loadEnv } from "../src/env.ts";
import { connectDb } from "../src/db.ts";
import { memoryKV } from "../src/kv.ts";
import { makeChain, Relay } from "../src/chain.ts";
import { SettingsStore, DEFAULTS } from "../src/settings.ts";
import { Auth } from "../src/auth.ts";
import { AdminAuth } from "../src/adminauth.ts";
import { buildApp } from "../src/server.ts";
import { pumpRouter, routerChain } from "../src/pump.ts";
import { jupiterRouter } from "../src/router.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market } from "../src/market.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import { DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, ROUTE, MANDATE, VAULT, ata, actionMessage, actionFromJson, decodeMandate } from "../../../packages/enshrinc-sdk/src/index.ts";

const testKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.argv[2], "utf8"))));
const coin = new PublicKey(process.argv[3]);
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const env0 = loadEnv();
const env = loadEnv({ devAuth: true, production: false, publicApiUrl: env0.publicApiUrl, adminPasswordHash: env0.adminPasswordHash });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(env.rpcUrl, env.relayerSecret!, env.programId);
const conn: Connection = chain.conn;
const P = chain.program;
const market: Market = { tokens: async () => new Map(), prices: async () => new Map(), search: async () => [] };
const c: Ctx = {
  env, db, kv, chain, relay: new Relay(chain, db, kv), settings: new SettingsStore(db, 0), market,
  router: routerChain(pumpRouter(conn, chain.relayer.publicKey), jupiterRouter(env.jupiterBase, env.jupiterKey, conn)),
  auth: new Auth(db, env, null), shrincs: await loadShrincs(readFileSync(env.wasmPath)), admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: null, poke: () => {}, watch: () => {},
};
const app = await buildApp(c);
const trader = Keypair.generate();
writeFileSync(`/tmp/lend-smoke-trader-${Date.now()}.json`, JSON.stringify(Array.from(trader.secretKey)), { mode: 0o600 });
const OWNER = { authorization: `Dev mainnet-lend-owner:${testKey.publicKey.toBase58()}` };
const TRADER = { authorization: `Dev mainnet-lend-trader:${trader.publicKey.toBase58()}` };
async function call(method: "GET" | "POST", url: string, body?: unknown, headers: Record<string, string> = OWNER) {
  const r = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as any } : {}) });
  let b: any; try { b = r.json(); } catch { b = r.body; }
  return { status: r.statusCode, body: b };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));
const start = await conn.getBalance(testKey.publicKey);
const relayer0 = await conn.getBalance(chain.relayer.publicKey);
console.log(`test key ${testKey.publicKey} holds ${start / 1e9} SOL; relayer ${relayer0 / 1e9} SOL; coin ${coin}`);

// ---- three modes on this instance ----
const login = await c.admin.login(process.env.ADMIN_TEST_PASSWORD_FILE ? readFileSync(process.env.ADMIN_TEST_PASSWORD_FILE, "utf8").trim() : process.env.ADMIN_TEST_PASSWORD ?? "", "127.0.0.1");
const preview = login.ok ? login.session.preview : "";
await c.settings.set("features", { ...DEFAULTS.features, lend: "off" });
ok("OFF: /v1/lend/* 404", (await call("GET", "/v1/lend/traders", undefined, {})).status === 404);
await c.settings.set("features", { ...DEFAULTS.features, lend: "admin" });
ok("ADMIN-ONLY: 404 without the preview token", (await call("GET", "/v1/lend/traders", undefined, {})).status === 404);
ok("ADMIN-ONLY: 200 with the preview token", (await call("GET", "/v1/lend/traders", undefined, { "x-enshrinc-preview": preview })).status === 200);
await c.settings.set("features", { ...DEFAULTS.features, lend: "on" });
ok("ON: showcase open", (await call("GET", "/v1/lend/traders", undefined, {})).status === 200);

// ---- owner vault (SHRINCS words to disk before any SOL moves) ----
const words = process.env.SMOKE_WORDS ?? c.shrincs.mnemonicNew();
writeFileSync(`/tmp/lend-smoke-words-${Date.now()}.txt`, words, { mode: 0o600 });
const { sk, pk } = c.shrincs.keygen(c.shrincs.seedFromMnemonic(words), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = c.shrincs.cacheBuild(sk);
const cv = await call("POST", "/v1/vaults", { pubkey: Buffer.from(pk).toString("hex") });
ok("create vault", cv.status === 200, cv.body.address ?? cv.body.message);
const vault = new PublicKey(cv.body.address);
await db.query("UPDATE users SET beta_tier = 'holder' WHERE privy_did = 'dev:mainnet-lend-owner'");
const AMOUNT = 12_000_000n;
const rent = await conn.getMinimumBalanceForRentExemption(MANDATE.LEN);
if (!process.env.SMOKE_WORDS) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: testKey.publicKey, toPubkey: vault, lamports: Number(AMOUNT) * 2 + rent * 2 + 2_000_000 })), [testKey], { commitment: "confirmed" });
// the API reads the vault through a load-balanced RPC: wait until it sees the deposit
for (let i = 0; i < 30 && (await conn.getBalance(vault, "confirmed")) < Number(AMOUNT) * 2; i++) await sleep(1000);

async function action(label: string, act: any, route = "/v1/actions/prepare", expect = "ok") {
  const prep = await call("POST", route, { vault: vault.toBase58(), action: act, mode: "stateless" });
  if (prep.status !== 200) { ok(label, expect === (prep.body.rule ?? prep.body.error), `${prep.body.rule ?? prep.body.error}: ${prep.body.message}`); return null; }
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(act));
  const sig = c.shrincs.sign(own, DOMAIN, sk, null, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  ok(label, (ex.status === 200) === (expect === "ok"), ex.body.signature ?? ex.body.message);
  return ex.body;
}
const acct = async (k: PublicKey) => { for (let i = 0; i < 20; i++) { const a = await conn.getAccountInfo(k, "confirmed"); if (a) return a; await sleep(1000); } throw new Error(`account ${k} not visible`); };
const rules = { mode: "any", routes: ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP, maxSlippageBps: 500, perTradeLamports: "8000000", dailyLamports: "20000000", expiresAt: Math.floor(Date.now() / 1000) + 3600, mints: [] };

// ---- mandate by invite link ----
const k1 = Keypair.generate();
const r1 = await action("owner signs a mandate with SHRINCS (0.012 SOL, 20%)", { kind: "create_mandate", key: k1.publicKey.toBase58(), payout: trader.publicKey.toBase58(), amount: AMOUNT.toString(), shareBps: 2000, rules }, "/v1/lend/prepare");
const m1 = new PublicKey(r1?.mandate ?? P.mandatePda(vault, k1.publicKey));
const st0 = decodeMandate((await acct(m1)).data);
ok("on chain: mandate holds the amount, HWM = deposit, payout = trader", st0.deposit === AMOUNT && st0.hwm === AMOUNT && st0.payout.equals(trader.publicKey) && st0.vault.equals(vault), m1.toBase58());
await call("GET", "/v1/me", undefined, TRADER);
const msg = (await call("GET", `/v1/lend/mandates/${m1}/claim`, undefined, TRADER)).body.message;
const cl = await call("POST", `/v1/lend/mandates/${m1}/claim`, { signature: bs58.encode(ed25519.sign(new TextEncoder().encode(msg), k1.secretKey.slice(0, 32))) }, TRADER);
ok("trader joins with the invite key", cl.status === 200, cl.body.message ?? cl.body.mandate?.role);

async function trade(label: string, m: PublicKey, key: Keypair, side: "buy" | "sell", amount: string, expect = "ok") {
  for (let i = 0; i < 3; i++) {
    const q = await call("POST", `/v1/lend/mandates/${m}/quote`, { sessionKey: key.publicKey.toBase58(), mint: coin.toBase58(), side, amount, slippageBps: 500 }, TRADER);
    if (q.status !== 200) { ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`); return null; }
    const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [key.publicKey.toBase58()]: signMsg(q.body.tx.message, key) } }, TRADER);
    if (s.status === 200) { ok(label, expect === "ok", s.body.signature); return s.body.signature as string; }
    if (i === 2 || !/expired|Bad account|blockhash/i.test(String(s.body.message))) { ok(label, expect === (s.body.rule ?? s.body.error), `${s.status} ${s.body.error}: ${s.body.message}`); return null; }
    console.log(`     retry ${label}: ${s.body.message}`);
    await sleep(2000);
  }
  return null;
}
const tokenBal = async (owner: PublicKey, tp: PublicKey) => BigInt((await conn.getTokenAccountBalance(ata(owner, coin, tp)).catch(() => null))?.value.amount ?? "0");
const tp = (await acct(coin)).owner;
await trade("trader BUYs 0.004 SOL of the coin with the mandate key", m1, k1, "buy", "4000000");
await sleep(2000);
const held = await tokenBal(m1, tp);
const st1 = decodeMandate((await acct(m1)).data);
ok("tokens in the mandate's own account; position tracked on chain", held > 0n && st1.positions.length === 1 && st1.positions[0].equals(coin), `${held}`);
ok("owner's vault untouched by the trade", (await tokenBal(vault, tp)) === 0n);
const v1 = await call("GET", `/v1/lend/mandates/${m1}`, undefined, TRADER);
ok("mandate view: position at liquidation value (sell quote on pump.fun)", v1.status === 200 && BigInt(v1.body.positions[0]?.liquidationLamports ?? 0) > 0n, `liq ${v1.body.positions?.[0]?.liquidationLamports}, PnL ${v1.body.pnlLamports}`);
const s1 = await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, TRADER);
ok("settle with an open position -> positions_open", s1.body.rule === "positions_open", s1.body.message);
await trade("trader cannot buy over the per-trade limit", m1, k1, "buy", "9000000", "per_trade_limit");
await trade("trader SELLs everything", m1, k1, "sell", held.toString());
await sleep(2000);
const st2 = decodeMandate((await acct(m1)).data);
ok("position closed on chain", st2.positions.length === 0);
const s2 = await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, TRADER);
ok("settle after a losing round trip -> nothing due (below the high-water mark)", s2.body.rule === "nothing_due" || s2.status === 200, s2.body.message ?? s2.body.signature);

// ---- owner closes with an open position; it is swept home ----
await trade("trader BUYs again (0.003 SOL)", m1, k1, "buy", "3000000");
await sleep(2000);
const held2 = await tokenBal(m1, tp);
const vb0 = await conn.getBalance(vault);
const close = await call("POST", `/v1/lend/mandates/${m1}/close`);
let closeSig = "";
if (close.status === 200) {
  const x = await call("POST", `/v1/tx/${close.body.tx.id}/submit`, { signatures: { [testKey.publicKey.toBase58()]: signMsg(close.body.tx.message, testKey) } });
  closeSig = x.body.signature ?? "";
  ok("owner closes (Privy wallet = test key signs)", x.status === 200, x.body.signature ?? x.body.message);
} else ok("close", false, close.body.message);
let swept = 0n;
for (let i = 0; i < 20 && swept === 0n; i++) { await sleep(1500); swept = await tokenBal(vault, tp); }
ok("position swept into the owner's vault token account", swept === held2 && held2 > 0n, `${swept}`);
ok("mandate account closed; SOL + rent back in the vault", !(await conn.getAccountInfo(m1, "confirmed")) && (await conn.getBalance(vault)) > vb0, `+${((await conn.getBalance(vault)) - vb0) / 1e9} SOL`);
await trade("trader cannot trade the closed mandate", m1, k1, "buy", "1000000", "closed");
await sleep(3000);
const tr = await call("GET", "/v1/lend/mandates", undefined, TRADER);
ok("closed mandate listed with its final numbers", tr.body.trading?.[0]?.open === false, JSON.stringify(tr.body.trading?.[0] ?? {}).slice(0, 160));

await c.settings.set("features", { ...DEFAULTS.features, lend: "off" });
ok("switched OFF again: 404", (await call("GET", `/v1/lend/mandates/${m1}`, undefined, TRADER)).status === 404);

// ---- clean up: SOL back to the test key (SHRINCS; the coin stays in the vault) ----
const vrent = await conn.getMinimumBalanceForRentExemption(VAULT.LEN);
const left = (await conn.getBalance(vault)) - vrent;
await action("withdraw the remaining SOL to the test key (SHRINCS)", { kind: "withdraw_sol", to: testKey.publicKey.toBase58(), amount: String(left) });
const tl = await conn.getBalance(trader.publicKey);
if (tl > 5000) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: trader.publicKey, toPubkey: testKey.publicKey, lamports: tl - 5000 })), [trader]).catch(() => {});
console.log(`test key spent ${(start - (await conn.getBalance(testKey.publicKey))) / 1e9} SOL; relayer spent ${(relayer0 - (await conn.getBalance(chain.relayer.publicKey))) / 1e9} SOL`);
console.log(JSON.stringify({ vault: vault.toBase58(), mandate: m1.toBase58(), closeSig }));
await app.close();
await db.end();
console.log(failures === 0 ? "LEND MAINNET: ALL OK" : `LEND MAINNET: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
