// API integration on localnet: every relayer path through HTTP, against the real program.
// node apps/api/test/localnet.ts <rpc> <deployer.json> <program-id>   (DATABASE_URL set)
import { localJito, fundTipAccounts } from "./jito-local.ts";
import { readFileSync } from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedMessage, VersionedTransaction,
  LAMPORTS_PER_SOL, sendAndConfirmTransaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { ed25519 } from "@noble/curves/ed25519";
import { loadEnv } from "../src/env.ts";
import { connectDb } from "../src/db.ts";
import { memoryKV } from "../src/kv.ts";
import { makeChain, Relay } from "../src/chain.ts";
import { SettingsStore, DEFAULTS } from "../src/settings.ts";
import { Auth } from "../src/auth.ts";
import { AdminAuth, hashPassword } from "../src/adminauth.ts";
import { Monitor } from "../src/monitor.ts";
import { Indexer } from "../src/indexer.ts";
import { buildApp } from "../src/server.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market, TokenInfo } from "../src/market.ts";
import type { RouteBuilder } from "../src/router.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, CFG_FIELD, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, TOKEN_PROGRAM, WSOL_MINT, JUPITER_V6, ROUTE, ata, actionMessage, actionFromJson, cat, u64, decodeVault,
} from "../../../packages/enshrinc-sdk/src/index.ts";
import { buildSelfPaid, sendInOrder } from "../../web/src/lib/selfpay.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate(), guardian = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });

// ---- chain setup: relayer funds, config ----
await dsend(fundTipAccounts(deployer.publicKey));
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 3 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);

// ---- test token + mock pool owned by the mock router's PDA ----
const mint = Keypair.generate();
const poolAuth = PublicKey.findProgramAddressSync([Buffer.from("pool")], JUPITER_V6);
const [poolTok, poolWsol] = [Keypair.generate(), Keypair.generate()];
const initAcc = (kp: Keypair, m: PublicKey, owner: PublicKey, extra = 0) => [
  SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: kp.publicKey, lamports: 2_039_280 + extra, space: 165, programId: TOKEN_PROGRAM }),
  new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: kp.publicKey, isSigner: false, isWritable: true }, { pubkey: m, isSigner: false, isWritable: false }], data: Buffer.from(cat(Uint8Array.from([18]), owner.toBytes())) }),
];
const mintTo = (dest: PublicKey, amount: bigint) => new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: deployer.publicKey, isSigner: true, isWritable: false }], data: Buffer.from(cat(Uint8Array.from([7]), u64(amount))) });
await dsend([
  SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: mint.publicKey, lamports: 1_461_600, space: 82, programId: TOKEN_PROGRAM }),
  new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [{ pubkey: mint.publicKey, isSigner: false, isWritable: true }], data: Buffer.from(cat(Uint8Array.from([20, 6]), deployer.publicKey.toBytes(), Uint8Array.from([0]))) }),
], [mint]);
await dsend([...initAcc(poolTok, mint.publicKey, poolAuth[0]), ...initAcc(poolWsol, WSOL_MINT, poolAuth[0], LAMPORTS_PER_SOL), mintTo(poolTok.publicKey, 1n << 40n)], [poolTok, poolWsol]);

// mock router: buy 100 lamports -> 1 token unit; sell 1 unit -> 75 lamports
const op = (from: number, to: number, auth: number, amount: bigint, bump: number | null) => cat(Uint8Array.from([1, from, to, auth]), u64(amount), Uint8Array.from([bump === null ? 0 : 1, bump ?? 0]));
const mockRouter: RouteBuilder = {
  async build(r) {
    const buy = r.side === "buy";
    const out = buy ? r.amountIn / 100n : r.amountIn * 75n;
    const routeKeys = [TOKEN_PROGRAM, r.vault, r.wsolPda, r.vaultToken, poolWsol.publicKey, poolTok.publicKey, poolAuth[0]].map((pubkey, i) => ({ pubkey, isSigner: false, isWritable: i !== 0 && i !== 6 }));
    const routeData = buy ? cat(op(2, 4, 1, r.amountIn, null), op(5, 3, 6, out, poolAuth[1])) : cat(op(3, 5, 1, r.amountIn, null), op(4, 2, 6, out, poolAuth[1]));
    return { route: ROUTE.JUPITER, routeKeys, routeData, luts: [], quoteOut: out, priceImpactPct: 0.1, labels: ["mock"], cu: 400_000 };
  },
};
const prices = new Map<string, number>([[WSOL_MINT.toBase58(), 100], [mint.publicKey.toBase58(), 0.001]]);
const info = (m: string): TokenInfo => ({ mint: m, name: "Test <b>Token</b>", symbol: "TEST", decimals: 6, icon: null, tokenProgram: TOKEN_PROGRAM.toBase58(), priceUsd: prices.get(m) ?? null, mcapUsd: null, liquidityUsd: null, stage: "amm", launchpad: null, verified: false, links: { website: null, twitter: null, telegram: null }, priceChange24h: null });
const market: Market = {
  tokens: async (ms) => new Map(ms.map((m) => [m, info(m)])),
  prices: async (ms) => new Map(ms.filter((m) => prices.has(m)).map((m) => [m, prices.get(m)!])),
  search: async () => [info(mint.publicKey.toBase58())],
};

// ---- API in-process ----
const ADMIN_PATH = "ctl-localnet-test-0001", ADMIN_PW = "correct horse battery staple";
const env = loadEnv({ rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, adminPath: ADMIN_PATH, adminPasswordHash: await hashPassword(ADMIN_PW), adminSecret: null });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const jito = localJito(conn);
const shr = await loadShrincs(readFileSync(env.wasmPath));
const c: Ctx = { env, db, kv, chain, relay: new Relay(chain, db, kv, jito.urls, jito.fetchImpl), settings: new SettingsStore(db, 0), market, router: mockRouter, auth: new Auth(db, env, null), shrincs: shr, admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: deployer, poke: () => {}, watch: () => {} };
const indexer = new Indexer(c);
const app = await buildApp(c);
const H = { authorization: `Dev alice:${guardian.publicKey.toBase58()}` };
async function call(method: "GET" | "POST", url: string, body?: unknown, headers = H) {
  const r = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as any } : {}) });
  return { status: r.statusCode, body: r.json() as any };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));

// ---- user flow ----
const cfg = await call("GET", "/v1/config");
ok("config: beta (no CA), relayer published", cfg.status === 200 && cfg.body.beta === true && cfg.body.relayer === relayer.publicKey.toBase58() && !("lend" in cfg.body.tiers[1].features));
ok("auth required", (await call("GET", "/v1/me", undefined, {} as any)).status === 401);

const words = shr.mnemonicNew();
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(words), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = shr.cacheBuild(sk);
const pkHex = Buffer.from(pk).toString("hex");
const cv = await call("POST", "/v1/vaults", { pubkey: pkHex });
ok("create vault (relayer pays)", cv.status === 200 && cv.body.created === true, JSON.stringify(cv.body));
if (cv.status !== 200) { console.log("API LOCALNET: cannot continue"); process.exit(1); }
const vault = new PublicKey(cv.body.address);
ok("vault PDA = derive(pubkey, guardian)", vault.equals(P.vaultPda(pk, guardian.publicKey)));
const relink = await call("POST", "/v1/vaults", { pubkey: pkHex });
ok("same words again = link (recovery), no new tx", relink.status === 200 && relink.body.created === false && relink.body.address === vault.toBase58());
const bob = { authorization: `Dev bob:${Keypair.generate().publicKey.toBase58()}` };
ok("someone else cannot read the vault", (await call("GET", `/v1/vaults/${vault}`, undefined, bob)).status === 404 || (await call("GET", `/v1/vaults/${vault}`, undefined, bob)).status === 403);

await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL })]);
const bal = await call("GET", `/v1/vaults/${vault}/balances`);
ok("balances: deposit visible, USD total", bal.status === 200 && Number(bal.body.sol.lamports) >= 0.99e9 && bal.body.totalUsd > 99, `${bal.body.sol?.lamports} lamports, $${bal.body.totalUsd}`);

/** Full owner-action round trip as the browser does it. */
async function action(label: string, act: any, mode?: "stateful" | "stateless", expect: "ok" | string = "ok", minLeaf?: bigint) {
  const prep = await call("POST", "/v1/actions/prepare", { vault: vault.toBase58(), action: act, ...(mode ? { mode } : {}), ...(minLeaf !== undefined ? { minLeaf: minLeaf.toString() } : {}) });
  if (minLeaf !== undefined) ok(`${label}: slot >= minLeaf`, prep.body.leaf === minLeaf.toString(), `${prep.body.leaf}`);
  if (prep.status !== 200) { ok(label, expect === prep.body.error, `prepare ${prep.status} ${prep.body.error}: ${prep.body.message}`); return null; }
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(prep.body.mode === "x" ? null : { ...act, ...(act.kind === "withdraw_spl" ? {} : {}) }));
  if (Buffer.from(own).toString("hex") !== prep.body.message) { ok(`${label}: server message = browser message`, false); return null; }
  const leaf = prep.body.leaf === null ? null : BigInt(prep.body.leaf);
  const sig = expect === "bad_signature" ? shr.sign(cat(own, Uint8Array.from([1])), DOMAIN, sk, leaf, undefined, cache) : shr.sign(own, DOMAIN, sk, leaf, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  if (ex.status !== 200) { ok(label, expect === ex.body.error, `${ex.status} ${ex.body.error}: ${ex.body.message}`); return null; }
  let final = ex.body.signature;
  if (ex.body.status === "needs_guardian") {
    const t = ex.body.tx;
    ok(`${label}: guardian asked to co-sign the leaf reservation`, t.signers[0] === guardian.publicKey.toBase58());
    const sub = await call("POST", `/v1/tx/${t.id}/submit`, { signatures: { [guardian.publicKey.toBase58()]: signMsg(t.message, guardian) } });
    if (sub.status !== 200) { ok(label, expect === sub.body.error, `${sub.status} ${sub.body.error}: ${sub.body.message}`); return null; }
    final = sub.body.signature;
    const again = await call("POST", `/v1/tx/${t.id}/submit`, { signatures: { [guardian.publicKey.toBase58()]: signMsg(t.message, guardian) } });
    ok(`${label}: pending tx is single-use`, again.status === 409);
  }
  ok(label, expect === "ok" && typeof final === "string", final);
  return final;
}

const dest = Keypair.generate().publicKey;
await action("withdraw 0.05 SOL (stateful, guardian co-signs)", { kind: "withdraw_sol", to: dest.toBase58(), amount: "50000000" });
await action("withdraw 0.01 SOL (stateless)", { kind: "withdraw_sol", to: dest.toBase58(), amount: "10000000" }, "stateless");
ok("recipient got 0.06 SOL", (await conn.getBalance(dest)) === 60_000_000);
// a device that signed slot N for an action that never landed asks for a higher slot: never the same slot twice
const before = (await call("GET", `/v1/vaults/${vault}`)).body;
await action("withdraw with minLeaf (skip slots this device already signed)", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000" }, undefined, "ok", BigInt(before.nextLeaf) + 3n);
const after = (await call("GET", `/v1/vaults/${vault}`)).body;
ok("on-chain next slot jumped past the skipped ones", BigInt(after.nextLeaf) === BigInt(before.nextLeaf) + 4n, `${before.nextLeaf} -> ${after.nextLeaf}`);
await action("tampered SHRINCS signature refused off-chain (no fee spent)", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1" }, "stateless", "bad_signature");

const sessionKey = Keypair.generate();
const rules = { mode: "any", routes: ROUTE.JUPITER, maxSlippageBps: 300, perTradeLamports: "100000000", dailyLamports: "150000000", expiresAt: Math.floor(Date.now() / 1000) + 86400, mints: [] };
await action("create session key (SHRINCS)", { kind: "create_session", key: sessionKey.publicKey.toBase58(), rules });
const sess = await call("GET", `/v1/vaults/${vault}/sessions`);
ok("session listed with daily limit", sess.body.items?.length === 1 && sess.body.items[0].dailyLeftLamports === "150000000");
await action("Free tier: 2nd session key refused", { kind: "create_session", key: Keypair.generate().publicKey.toBase58(), rules }, undefined, "tier_limit");

// ---- trading ----
async function swap(label: string, side: "buy" | "sell", amount: string, expect: "ok" | string = "ok", slippageBps = 100) {
  const q = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side, amount, slippageBps });
  if (q.status !== 200) { ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`); return null; }
  // the session key checks what it signs: its own key, our program, nothing else signing for the vault
  const msg = VersionedMessage.deserialize(Buffer.from(q.body.tx.message, "base64"));
  ok(`${label}: fee payer is the relayer`, msg.staticAccountKeys[0].equals(relayer.publicKey));
  const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(q.body.tx.message, sessionKey) } });
  if (s.status !== 200) { ok(label, expect === (s.body.rule ?? s.body.error), `${s.status} ${s.body.error}: ${s.body.message}`); return null; }
  ok(label, expect === "ok", `out ${q.body.quote.outAmount}, min ${q.body.quote.minOut}, fee ${q.body.quote.platformFeeLamports} (${q.body.quote.feeBps} bps)`);
  return s.body.signature;
}
const tr0 = await conn.getBalance(treasury.publicKey);
await swap("BUY 0.1 SOL with the session key (relayer pays, 0 SOL on the key)", "buy", "100000000");
{
  const j = await db.query("SELECT kind FROM relayer_txs WHERE kind LIKE 'swap%' ORDER BY created_at DESC LIMIT 1");
  ok("swap went out through Jito (bundle-only, tip from the relayer)", j.rows[0]?.kind === "swap:jito" && jito.stats.sends > 0, `${j.rows[0]?.kind} sends=${jito.stats.sends}`);
}
ok("session key still holds 0 SOL", (await conn.getBalance(sessionKey.publicKey)) === 0);
const vtok = ata(vault, mint.publicKey);
ok("tokens landed in the vault's own token account", (await conn.getTokenAccountBalance(vtok)).value.amount === "1000000");
await swap("BUY over per-trade limit -> clear rule error", "buy", "100000001", "per_trade_limit");
await swap("BUY over today's remaining limit -> clear rule error", "buy", "60000000", "daily_limit");
await swap("slippage above the key's max -> clear rule error", "buy", "1000000", "slippage", 301);
await swap("SELL 400k units", "sell", "400000");
ok("treasury got 1% of 0.1 SOL + 1% of 0.03 SOL", (await conn.getBalance(treasury.publicKey)) - tr0 === 1_300_000, String((await conn.getBalance(treasury.publicKey)) - tr0));
// stolen session key going around our API cannot move funds out: the program has no such path (covered by program tests);
// here: a forged submit with a signature over different bytes is refused
const q = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side: "buy", amount: "1000000", slippageBps: 100 });
const forged = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: bs58.encode(ed25519.sign(new Uint8Array([1, 2, 3]), sessionKey.secretKey.slice(0, 32))) } });
ok("relayer refuses a signature over other bytes", forged.status === 400, forged.body.message);

// ---- emergency pause: trading stops, SHRINCS withdrawal continues ----
await c.settings.set("pause", { trading: true, deposits: true });
const pq = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side: "buy", amount: "1000000", slippageBps: 100 });
ok("paused: swap refused", pq.status === 503 && pq.body.error === "paused");
await action("paused: withdrawal still works", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000000" }, "stateless");
await c.settings.set("pause", { trading: false, deposits: false });

// ---- withdraw SPL to any wallet ----
const recipient = Keypair.generate().publicKey;
await action("withdraw 100k token units to a new wallet (ATA created)", { kind: "withdraw_spl", mint: mint.publicKey.toBase58(), to: recipient.toBase58(), amount: "100000" });
ok("recipient token balance", (await conn.getTokenAccountBalance(ata(recipient, mint.publicKey)).catch(() => ({ value: { amount: "none" } }))).value.amount === "100000");

// ---- guardian (Privy) revokes the key ----
const rv = await call("POST", "/v1/sessions/revoke-guardian", { vault: vault.toBase58(), key: sessionKey.publicKey.toBase58() });
const rs = rv.status === 200 ? await call("POST", `/v1/tx/${rv.body.tx.id}/submit`, { signedTx: (() => { const t = new VersionedTransaction(VersionedMessage.deserialize(Buffer.from(rv.body.tx.message, "base64"))); t.sign([guardian]); return Buffer.from(t.serialize()).toString("base64"); })() }) : rv;
ok("guardian revokes the session key (Privy signs the whole tx)", rs.status === 200, rs.body.message ?? rs.body.signature);
ok("no sessions left", (await call("GET", `/v1/vaults/${vault}/sessions`)).body.items.length === 0);
await swap("swap with the revoked key refused", "buy", "1000000", "not_found");

// ---- indexer -> history and positions ----
const SPL_DEP = 5_000_000n;
await dsend([mintTo(vtok, SPL_DEP)]); // SPL deposit straight to the token account
await indexer.indexVault(vault.toBase58());
const h = await call("GET", `/v1/vaults/${vault}/history?limit=100`);
const kinds = (h.body.items as any[]).map((e) => e.kind);
const count = (k: string) => kinds.filter((x) => x === k).length;
ok("history: SOL + SPL deposits", count("deposit") === 2, JSON.stringify(kinds));
ok("history: 5 withdrawals, 2 swaps, key create + revoke, vault create", count("withdraw") === 5 && count("swap") === 2 && count("session_create") === 1 && count("session_revoke") === 1 && count("vault_create") === 1);
const buyEv = (h.body.items as any[]).find((e) => e.kind === "swap" && e.side === "buy");
ok("swap event: amounts, fee, key", buyEv?.solAmount === "100000000" && buyEv?.amount === "1000000" && buyEv?.fee === "1000000" && buyEv?.sessionKey === sessionKey.publicKey.toBase58(), JSON.stringify(buyEv));
const revEv = (h.body.items as any[]).find((e) => e.kind === "session_revoke");
ok("revoke event resolved to the key", revEv?.sessionKey === sessionKey.publicKey.toBase58());
const pos = await call("GET", `/v1/vaults/${vault}/positions`);
ok("positions: one, with realized PnL", pos.body.positions?.length === 1 && pos.body.positions[0].realizedPnlLamports === 30_000_000 - 40_000_000, JSON.stringify(pos.body.positions?.[0]));

// ---- $ENSHRINC buy broadcast: only txs paid by the caller's own Privy wallet ----
{
  const stranger = Keypair.generate();
  const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: stranger.publicKey, toPubkey: dest, lamports: 1 }));
  t.recentBlockhash = (await conn.getLatestBlockhash()).blockhash; t.feePayer = stranger.publicKey; t.sign(stranger);
  const vt = new VersionedTransaction(t.compileMessage()); vt.sign([stranger]);
  const r = await call("POST", "/v1/token/send", { signedTx: Buffer.from(vt.serialize()).toString("base64") });
  ok("token/send refuses a tx paid by someone else", r.status === 400, r.body.message);
}

// ---- tiers by CA, no redeploy ----
const g = await call("GET", "/v1/me");
ok("beta: Free by default", g.body.tier?.tier?.id === "free" && g.body.tier.beta === true);
await c.settings.set("token", { ca: mint.publicKey.toBase58(), symbol: "TEST" });
await dsend([...[ata(guardian.publicKey, mint.publicKey)].map(() => new TransactionInstruction({ programId: new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"), data: Buffer.from([1]), keys: [
  { pubkey: deployer.publicKey, isSigner: true, isWritable: true }, { pubkey: ata(guardian.publicKey, mint.publicKey), isSigner: false, isWritable: true },
  { pubkey: guardian.publicKey, isSigner: false, isWritable: false }, { pubkey: mint.publicKey, isSigner: false, isWritable: false },
  { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false }] })),
  mintTo(ata(guardian.publicKey, mint.publicKey), 300_000n * 1_000_000n)]); // 300k tokens * $0.001 = $300
const cfg2 = await call("GET", "/v1/config");
ok("CA set: price on, beta off", cfg2.body.beta === false && cfg2.body.token.priceUsd === 0.001);
const me = await call("GET", "/v1/me?fresh=1");
ok("CA set: $300 of token -> Holder tier", me.body.tier?.tier?.id === "holder" && Math.round(me.body.tier.holdings.usd) === 300, JSON.stringify(me.body.tier?.holdings));
await c.settings.set("token", { ca: null, symbol: "ENSHRINC" });

// ---- admin panel ----
{
  const A = `/${ADMIN_PATH}/api`;
  let cookie = "";
  const adm = async (method: "GET" | "POST", url: string, body?: unknown, ip = "10.0.0.1", extra: Record<string, string> = {}) => {
    const r = await app.inject({ method, url: A + url, remoteAddress: ip, headers: { "x-enshrinc-admin": "1", ...(cookie ? { cookie } : {}), ...extra }, ...(body !== undefined ? { payload: body as any } : {}) });
    const sc = r.headers["set-cookie"];
    if (sc) cookie = String(Array.isArray(sc) ? sc[0] : sc).split(";")[0];
    return { status: r.statusCode, body: r.json() as any, headers: r.headers };
  };
  ok("admin: not in the public OpenAPI", !JSON.stringify((await app.inject({ method: "GET", url: "/v1/openapi.json" })).json()).includes(ADMIN_PATH));
  ok("admin: wrong prefix = 404", (await app.inject({ method: "GET", url: "/admin/api/session" })).statusCode === 404);
  ok("admin: no session = 401", (await adm("GET", "/overview")).status === 401);
  ok("admin: POST without the admin header refused (CSRF)", (await app.inject({ method: "POST", url: `${A}/login`, payload: { password: ADMIN_PW } })).statusCode === 403);
  for (let i = 1; i <= 4; i++) ok(`admin: wrong password #${i} -> 401`, (await adm("POST", "/login", { password: "nope" + i }, "10.0.0.66")).status === 401);
  const fifth = await adm("POST", "/login", { password: "nope5" }, "10.0.0.66");
  ok("admin: 5th wrong password locks the IP", fifth.status === 429 && fifth.body.error === "locked", fifth.body.message);
  ok("admin: locked IP refused even with the right password", (await adm("POST", "/login", { password: ADMIN_PW }, "10.0.0.66")).status === 429);
  const { rows: lk } = await db.query("SELECT key FROM alerts WHERE key LIKE 'lockout%' AND resolved_at IS NULL");
  ok("admin: lockout raises an alert", lk.length === 1, lk[0]?.key);
  const li = await adm("POST", "/login", { password: ADMIN_PW });
  ok("admin: login from another IP works, HttpOnly SameSite=Strict cookie", li.status === 200 && /HttpOnly/.test(String(li.headers["set-cookie"])) && /SameSite=Strict/.test(String(li.headers["set-cookie"])) && cookie.startsWith("ens_adm="));
  const preview = li.body.preview as string;
  const ov = await adm("GET", "/overview");
  ok("admin: overview with on-chain config, relayer balance, server holds admin key", ov.status === 200 && ov.body.chain.onchain.serverHoldsAdminKey === true && ov.body.chain.relayer.balanceLamports > 0 && ov.body.chain.relayer.matchesOnchain === true, JSON.stringify(ov.body.chain.onchain));

  // hidden updates: off -> invisible, admin -> preview only, on -> everyone
  const cfgFeat = async (h: Record<string, string> = {}) => (await app.inject({ method: "GET", url: "/v1/config", headers: h })).json() as any;
  ok("hidden update off: not in config", !("lend" in (await cfgFeat()).features) && !("lend" in (await cfgFeat({ "x-enshrinc-preview": preview })).features));
  ok("admin: set lend = admin only", (await adm("POST", "/settings/features", { value: { lend: "admin" } })).status === 200);
  const pub = await cfgFeat(), pre = await cfgFeat({ "x-enshrinc-preview": preview });
  ok("admin-only: public cannot see it, admin preview can", !("lend" in pub.features) && pub.preview === false && pre.features.lend === true && pre.preview === true && "lend" in pre.tiers[1].features);
  ok("admin-only: forged preview token is ignored", !("lend" in (await cfgFeat({ "x-enshrinc-preview": "x".repeat(32) })).features));
  await adm("POST", "/settings/features", { value: { lend: "on" } });
  ok("on: everyone sees it", (await cfgFeat()).features.lend === true);
  ok("admin: bad flag value refused", (await adm("POST", "/settings/features", { value: { lend: "yes" } })).status === 400);
  await adm("POST", "/settings/features", { value: { lend: "off" } });

  // settings validation and CA check
  ok("admin: fee above the program cap refused", (await adm("POST", "/settings/tiers", { value: [{ ...DEFAULTS.tiers[0], feeBps: 150 }] })).status === 400);
  ok("admin: CA that is not a mint refused", (await adm("POST", "/settings/token", { value: { ca: relayer.publicKey.toBase58() } })).status === 400);
  const setCa = await adm("POST", "/settings/token", { value: { ca: mint.publicKey.toBase58(), symbol: "TEST" } });
  ok("admin: real mint accepted as CA (no redeploy)", setCa.status === 200 && (await cfgFeat()).beta === false);
  ok("admin: manual tier refused while the CA is set", (await adm("POST", `/users/1/tier`, { tier: "pro" })).status === 400);
  await adm("POST", "/settings/token", { value: { ca: null } });
  const tiers = structuredClone(DEFAULTS.tiers); tiers[1].minUsd = 500; tiers[1].maxSessionKeys = 4;
  ok("admin: tiers edited", (await adm("POST", "/settings/tiers", { value: tiers })).status === 200 && (await cfgFeat()).tiers[1].minUsd === 500);
  await adm("POST", "/settings/tiers", { value: DEFAULTS.tiers });
  const al = await adm("POST", "/settings/alerts", { value: { telegramBotToken: "123456789:" + "A".repeat(35), telegramChatId: "12345" } });
  ok("admin: telegram token stored but never returned", al.status === 200 && al.body.settings.alerts.telegramBotToken === "********" && (await c.settings.get()).alerts.telegramBotToken.startsWith("123456789:"));
  await adm("POST", "/settings/alerts", { value: { telegramBotToken: "", telegramChatId: "" } });

  // users
  const us = await adm("GET", "/users");
  const alice = us.body.items?.find((x: any) => x.wallet === guardian.publicKey.toBase58());
  ok("admin: users list with vaults, trades, turnover", us.status === 200 && alice?.vaults === 1 && alice?.trades === 2 && alice?.turnoverLamports === "130000000", JSON.stringify(alice));
  ok("admin: search by vault address", (await adm("GET", `/users?q=${vault.toBase58()}`)).body.items?.[0]?.id === alice?.id);
  const ud = await adm("GET", `/users/${alice.id}`);
  ok("admin: user detail (vaults, keys, events)", ud.status === 200 && ud.body.vaults[0].address === vault.toBase58() && ud.body.events.length > 5 && ud.body.feesLamports === "1300000");
  ok("admin: manual beta tier", (await adm("POST", `/users/${alice.id}/tier`, { tier: "pro" })).status === 200 && (await call("GET", "/v1/me")).body.tier.tier.id === "pro");
  await adm("POST", `/users/${alice.id}/tier`, { tier: null });

  // monitoring
  const mon = await adm("GET", "/monitor?range=24h");
  ok("monitor: deposits, withdrawals, trades, treasury income, relayer, rejected", mon.status === 200 && mon.body.deposits.count === 2 && mon.body.withdrawals.count === 5 && mon.body.trades.count === 2 && mon.body.treasury.feeLamports === "1300000" && mon.body.chain.relayer.balanceLamports > 0,
    JSON.stringify({ d: mon.body.deposits, w: mon.body.withdrawals, t: mon.body.trades, f: mon.body.treasury, r: mon.body.rejected.total }));
  // alerts: relayer below threshold -> alert opens; threshold back -> resolves
  const relCfg = structuredClone(DEFAULTS.relayer); relCfg.lowBalanceAlertLamports = 1_000 * LAMPORTS_PER_SOL;
  await adm("POST", "/settings/relayer", { value: relCfg });
  const sig1 = await new Monitor(c).check();
  ok("alert: low relayer balance opens", sig1.some((x) => x.key === "relayer_low") && (await adm("GET", "/overview")).body.alerts.some((a: any) => a.key === "relayer_low"));
  await adm("POST", "/settings/relayer", { value: DEFAULTS.relayer });
  await new Monitor(c).check();
  ok("alert: resolves when fixed", !(await adm("GET", "/overview")).body.alerts.some((a: any) => a.key === "relayer_low"));

  // emergency pause: off-chain + on-chain; SHRINCS withdrawal keeps working
  const pz = await adm("POST", "/pause", { trading: true, deposits: true, onchain: true });
  ok("pause: on-chain set_config PAUSED sent", pz.status === 200 && typeof pz.body.onchain.signature === "string", JSON.stringify(pz.body.onchain));
  ok("pause: config account paused on chain", (await adm("GET", "/overview")).body.chain.onchain.paused === true);
  await action("on-chain paused: SHRINCS withdrawal still works", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000" }, "stateless");
  ok("pause: new wallets refused", (await call("POST", "/v1/vaults", { pubkey: "ab".repeat(48) })).status === 503);
  await c.settings.set("pause", { trading: false, deposits: false });
  const sneak = await call("POST", "/v1/vaults", { pubkey: Buffer.from(shr.keygen(shr.seedFromMnemonic(shr.mnemonicNew()), SHAPE_BALANCED, DEFAULT_DEPTH).pk).toString("hex") });
  ok("on-chain pause holds even with the off-chain flag cleared", sneak.status === 422 && sneak.body.error === "tx_rejected", sneak.body.message);
  const mon2 = await adm("GET", "/monitor?range=24h");
  ok("monitor: rejected transaction counted and listed", mon2.body.rejected.simulation >= 1 && mon2.body.rejected.recent.some((x: any) => x.source === "simulation"), JSON.stringify(mon2.body.rejected.recent?.[0]));
  const un = await adm("POST", "/pause", { trading: false, deposits: false, onchain: false });
  ok("resume: on-chain unpaused", un.status === 200 && typeof un.body.onchain.signature === "string" && (await adm("GET", "/overview")).body.chain.onchain.paused === false);

  // journal, password change, logout
  const au = await adm("GET", "/audit");
  const acts = (au.body.items as any[]).map((x) => x.action);
  ok("audit: logins, lockout, settings, pause, tier changes recorded", ["login", "login_failed", "lockout", "settings.features", "settings.token", "pause", "user.tier"].every((a) => acts.includes(a)), [...new Set(acts)].join(","));
  ok("password: wrong current refused", (await adm("POST", "/password", { current: "nope", next: "another long password" })).status === 400);
  ok("password: too short refused", (await adm("POST", "/password", { current: ADMIN_PW, next: "short" })).status === 400);
  const old = cookie;
  ok("password: changed", (await adm("POST", "/password", { current: ADMIN_PW, next: "another long password 2" })).status === 200);
  cookie = old;
  ok("password: old sessions end", (await adm("GET", "/session")).status === 401);
  cookie = "";
  ok("password: old password no longer works", (await adm("POST", "/login", { password: ADMIN_PW }, "10.0.0.9")).status === 401);
  ok("password: new password works", (await adm("POST", "/login", { password: "another long password 2" }, "10.0.0.9")).status === 200);
  const { rows: hrow } = await db.query("SELECT password_hash FROM admin_secret");
  ok("password stored as Argon2id hash only", /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/.test(hrow[0].password_hash) && !hrow[0].password_hash.includes("another"));
  await adm("POST", "/logout");
  ok("logout ends the session", (await adm("GET", "/session")).status === 401);
  ok("logout ends the preview token", !("lend" in (await cfgFeat({ "x-enshrinc-preview": preview })).features) && (await cfgFeat({ "x-enshrinc-preview": preview })).preview === false);
}

// ---- relayer accounting ----
const { rows } = await db.query("SELECT count(*)::int n, sum(net_lamports)::bigint s, count(*) FILTER (WHERE NOT ok)::int bad FROM relayer_txs");
ok("relayer txs recorded", rows[0].n > 10 && rows[0].bad === 0, `${rows[0].n} txs, ${rows[0].s} lamports net`);
ok("daily budget counter tracks spend", (await c.relay.spentToday()) > 0, String(await c.relay.spentToday()));
const tight = structuredClone(DEFAULTS.relayer); tight.dailyBudgetLamports = 1;
await c.settings.set("relayer", tight);
const over = await call("POST", "/v1/vaults", { pubkey: Buffer.from(shr.keygen(shr.seedFromMnemonic(shr.mnemonicNew()), SHAPE_BALANCED, DEFAULT_DEPTH).pk).toString("hex") });
ok("daily budget exhausted -> refused", over.status === 429 && over.body.scope === "relayer_budget", over.body.message);

// ---- withdrawals never wait for the relayer's budget or the per-user tx cap ----
const capped = structuredClone(tight); capped.perUserDailyTx = 0;
await c.settings.set("relayer", capped);
const destBefore = await conn.getBalance(dest);
await action("budget used up + tx cap 0: stateful withdrawal goes through", { kind: "withdraw_sol", to: dest.toBase58(), amount: "2000" });
await action("budget used up + tx cap 0: stateless withdrawal goes through", { kind: "withdraw_sol", to: dest.toBase58(), amount: "3000" }, "stateless");
ok("budget used up: recipient got both", (await conn.getBalance(dest)) === destBefore + 5000);
await action("budget used up: SPL withdrawal to an existing token account goes through", { kind: "withdraw_spl", mint: mint.publicKey.toBase58(), to: recipient.toBase58(), amount: "1000" });
const fresh = Keypair.generate().publicKey;
await action("budget used up: a NEW token account (unrecovered rent) -> relayer_unavailable, self-pay offered", { kind: "withdraw_spl", mint: mint.publicKey.toBase58(), to: fresh.toBase58(), amount: "1000" }, undefined, "relayer_unavailable");
await action("tx cap still applies to session keys", { kind: "create_session", key: Keypair.generate().publicKey.toBase58(), rules }, undefined, "limit");
const realBalance = c.chain.conn.getBalance.bind(c.chain.conn);
c.chain.conn.getBalance = (async (pk: PublicKey, ...rest: any[]) => (pk.equals(relayer.publicKey) ? 0 : realBalance(pk, ...rest))) as any;
await action("relayer out of SOL -> relayer_unavailable before anything is sent", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000" }, "stateless", "relayer_unavailable");
c.chain.conn.getBalance = realBalance;

// ---- fallback: the Privy wallet (guardian) pays the fee itself, straight to the RPC (apps/web/src/lib/selfpay.ts) ----
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: guardian.publicKey, lamports: LAMPORTS_PER_SOL / 10 })]);
async function selfPaid(label: string, act: any, stateless = false, interruptAfterOpen = false) {
  const st = decodeVault((await conn.getAccountInfo(vault, "confirmed"))!.data);
  const a = actionFromJson(act);
  const msg = actionMessage(P, vault, st.nonce, a);
  const leaf = stateless ? null : st.nextLeaf;
  const sig = shr.sign(msg, DOMAIN, sk, leaf, undefined, cache);
  const plan = await buildSelfPaid(conn, P, { payer: guardian.publicKey, vault, action: a, message: msg, sig, leaf });
  const signed = plan.txs.map((t) => { t.sign([guardian]); return t.serialize(); });
  const [g0, r0] = [await conn.getBalance(guardian.publicKey), await conn.getBalance(relayer.publicKey)];
  const leftover = (await conn.getAccountInfo(P.sigbufPda(vault, guardian.publicKey)))?.lamports ?? 0; // returned by the close
  try { await sendInOrder(conn, interruptAfterOpen ? signed.slice(0, 1) : signed); } catch (e: any) { ok(label, false, e.message); return; }
  const [g1, r1] = [await conn.getBalance(guardian.publicKey), await conn.getBalance(relayer.publicKey)];
  if (interruptAfterOpen) { ok(label, (await conn.getAccountInfo(P.sigbufPda(vault, guardian.publicKey))) !== null && r1 === r0); return; }
  ok(label, r1 === r0 && g0 - g1 === plan.costLamports - leftover && !(await conn.getAccountInfo(P.sigbufPda(vault, guardian.publicKey))), `${plan.txs.length} txs, Privy wallet paid ${g0 - g1} lamports (plan ${plan.costLamports}), relayer ${r1 - r0}`);
}
const d2 = await conn.getBalance(dest);
await selfPaid("self-paid stateful withdrawal: relayer untouched, Privy wallet pays only fees", { kind: "withdraw_sol", to: dest.toBase58(), amount: "7000" });
await selfPaid("self-paid stateless withdrawal (many chunks)", { kind: "withdraw_sol", to: dest.toBase58(), amount: "11000" }, true);
ok("self-paid: recipient got both", (await conn.getBalance(dest)) === d2 + 18000);
await selfPaid("self-paid SPL withdrawal to a new token account (Privy wallet pays its rent)", { kind: "withdraw_spl", mint: mint.publicKey.toBase58(), to: fresh.toBase58(), amount: "1000", tokenProgram: TOKEN_PROGRAM.toBase58() });
ok("self-paid SPL: tokens arrived", (await conn.getTokenAccountBalance(ata(fresh, mint.publicKey))).value.amount === "1000");
await selfPaid("interrupted self-paid attempt leaves a buffer", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000" }, false, true);
await selfPaid("retry closes the leftover buffer first and goes through", { kind: "withdraw_sol", to: dest.toBase58(), amount: "1000" });

await app.close();
await db.end();
console.log(failures === 0 ? "API LOCALNET: ALL OK" : `API LOCALNET: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
