// API integration on localnet: every relayer path through HTTP, against the real program.
// node apps/api/test/localnet.ts <rpc> <deployer.json> <program-id>   (DATABASE_URL set)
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
import { Indexer } from "../src/indexer.ts";
import { buildApp } from "../src/server.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market, TokenInfo } from "../src/market.ts";
import type { RouteBuilder } from "../src/router.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, CFG_FIELD, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, TOKEN_PROGRAM, WSOL_MINT, JUPITER_V6, ROUTE, ata, actionMessage, actionFromJson, cat, u64,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate(), guardian = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });

// ---- chain setup: relayer funds, config ----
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
const env = loadEnv({ rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const shr = await loadShrincs(readFileSync(env.wasmPath));
const c: Ctx = { env, db, kv, chain, relay: new Relay(chain, db, kv), settings: new SettingsStore(db, 0), market, router: mockRouter, auth: new Auth(db, env, null), shrincs: shr, poke: () => {} };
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

// ---- relayer accounting ----
const { rows } = await db.query("SELECT count(*)::int n, sum(net_lamports)::bigint s, count(*) FILTER (WHERE NOT ok)::int bad FROM relayer_txs");
ok("relayer txs recorded", rows[0].n > 10 && rows[0].bad === 0, `${rows[0].n} txs, ${rows[0].s} lamports net`);
ok("daily budget counter tracks spend", (await c.relay.spentToday()) > 0, String(await c.relay.spentToday()));
const tight = structuredClone(DEFAULTS.relayer); tight.dailyBudgetLamports = 1;
await c.settings.set("relayer", tight);
const over = await call("POST", "/v1/vaults", { pubkey: Buffer.from(shr.keygen(shr.seedFromMnemonic(shr.mnemonicNew()), SHAPE_BALANCED, DEFAULT_DEPTH).pk).toString("hex") });
ok("daily budget exhausted -> refused", over.status === 429 && over.body.scope === "relayer_budget", over.body.message);

await app.close();
await db.end();
console.log(failures === 0 ? "API LOCALNET: ALL OK" : `API LOCALNET: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
