// Direct pump.fun / PumpSwap routes through the HTTP API on a mainnet fork (scripts/pump-fork.sh).
// node apps/api/test/pump-fork.ts <rpc> <deployer.json> <program-id> <fixtures-dir>   (DATABASE_URL set)
import { localJito, fundTipAccounts } from "./jito-local.ts";
import { readFileSync } from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedMessage, LAMPORTS_PER_SOL, sendAndConfirmTransaction,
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
import { buildApp } from "../src/server.ts";
import { pumpRouter, routerChain, pumpPdas, DISC } from "../src/pump.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market } from "../src/market.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, CFG_FIELD, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, WSOL_MINT, PUMP_FUN, ROUTE, ata, createAtaIdempotent, actionMessage, actionFromJson, cat, u64,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid, fix] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate(), guardian = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });
const meta = (f: string) => Object.fromEntries(readFileSync(`${fix}/${f}.txt`, "utf8").split("\n").filter((l) => l.startsWith("meta ")).map((l) => l.split(" ").slice(1, 3)));
const curveMint = new PublicKey(meta("curve").mint), poolMint = new PublicKey(meta("pool").mint);
console.log(`fork: curve mint ${curveMint}, pool mint ${poolMint}`);

// ---- chain: relayer funds, config ----
await dsend(fundTipAccounts(deployer.publicKey));
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 2 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);
console.log(`rent(0) on this validator: ${await conn.getMinimumBalanceForRentExemption(0)} lamports`);

// ---- API in-process with the production route chain (Jupiter unreachable on a fork) ----
const env = loadEnv({ rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, adminPath: "ctl-fork-test-00001", adminPasswordHash: await hashPassword("fork test password 1"), adminSecret: null });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const jito = localJito(conn);
const shr = await loadShrincs(readFileSync(env.wasmPath));
const noJupiter = { build: async () => { throw new Error("Jupiter is not reachable on the fork"); } };
const market: Market = { tokens: async () => new Map(), prices: async () => new Map(), search: async () => [] };
const c: Ctx = {
  env, db, kv, chain, relay: new Relay(chain, db, kv, jito.urls, jito.fetchImpl), settings: new SettingsStore(db, 0), market, router: routerChain(pumpRouter(conn, relayer.publicKey), noJupiter),
  auth: new Auth(db, env, null), shrincs: shr, admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: deployer, poke: () => {}, watch: () => {},
};
const app = await buildApp(c);
const H = { authorization: `Dev fork:${guardian.publicKey.toBase58()}` };
async function call(method: "GET" | "POST", url: string, body?: unknown) {
  const r = await app.inject({ method, url, headers: H, ...(body !== undefined ? { payload: body as any } : {}) });
  return { status: r.statusCode, body: r.json() as any };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));

// ---- vault + session key (SHRINCS) ----
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(shr.mnemonicNew()), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = shr.cacheBuild(sk);
const cv = await call("POST", "/v1/vaults", { pubkey: Buffer.from(pk).toString("hex") });
ok("create vault", cv.status === 200, JSON.stringify(cv.body));
const vault = new PublicKey(cv.body.address);
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL })]);
async function action(label: string, act: any) {
  const prep = await call("POST", "/v1/actions/prepare", { vault: vault.toBase58(), action: act, mode: "stateless" });
  if (prep.status !== 200) return ok(label, false, `${prep.body.error}: ${prep.body.message}`);
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(act));
  const sig = shr.sign(own, DOMAIN, sk, null, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  ok(label, ex.status === 200 && typeof ex.body.signature === "string", ex.body.message ?? ex.body.signature);
}
const sessionKey = Keypair.generate();
const rules = { mode: "any", routes: ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP, maxSlippageBps: 100, perTradeLamports: "200000000", dailyLamports: "1000000000", expiresAt: Math.floor(Date.now() / 1000) + 86400, mints: [] };
await action("session key: pump.fun + PumpSwap only, 1% max slippage", { kind: "create_session", key: sessionKey.publicKey.toBase58(), rules });

// a regular trader touches the curve first (also tops it up to this validator's rent, which
// the fork's cloned account may be short of)
{
  const v = (await pumpRouter(conn, deployer.publicKey).build({ vault: deployer.publicKey, wsolPda: deployer.publicKey, vaultToken: ata(deployer.publicKey, curveMint, (await conn.getAccountInfo(curveMint))!.owner), mint: curveMint, tokenProgram: (await conn.getAccountInfo(curveMint))!.owner, side: "buy", amountIn: 10_000_000n, slippageBps: 500, routes: ROUTE.ALL }))!;
  const keys = v.routeKeys.map((k) => (k.pubkey.equals(deployer.publicKey) ? { ...k, isSigner: true } : k));
  await dsend([createAtaIdempotent(deployer.publicKey, deployer.publicKey, curveMint, keys[3].pubkey), new TransactionInstruction({ programId: PUMP_FUN, keys, data: Buffer.from(v.routeData) })]);
  ok("warm-up: plain wallet buys on the cloned curve with the relayer's route builder", true);
}

async function swap(label: string, mint: PublicKey, side: "buy" | "sell", amount: string, expect: "ok" | string = "ok", slippageBps = 100) {
  const q = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mint.toBase58(), side, amount, slippageBps });
  if (q.status !== 200) { ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`); return null; }
  const msg = VersionedMessage.deserialize(Buffer.from(q.body.tx.message, "base64"));
  const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(q.body.tx.message, sessionKey) } });
  if (s.status !== 200) { ok(label, expect === (s.body.rule ?? s.body.error), `${s.status} ${s.body.error}: ${s.body.message}`); return null; }
  ok(label, expect === "ok", `route ${q.body.quote.route.join(">")} (${q.body.quote.routeId}), out ${q.body.quote.outAmount}, min ${q.body.quote.minOut}, ${msg.serialize().length} B`);
  return q.body.quote;
}
const tokBal = async (mint: PublicKey) => {
  const tp = (await conn.getAccountInfo(mint))!.owner;
  const a = await conn.getTokenAccountBalance(ata(vault, mint, tp)).catch(() => null);
  return a ? BigInt(a.value.amount) : 0n;
};
const [wsol] = P.wsolPda(vault);

// ---- pump.fun curve ----
const r0 = await conn.getBalance(relayer.publicKey), v0 = await conn.getBalance(vault);
const qb = await swap("curve BUY 0.05 SOL (native SOL via temp PDA, real pump.fun program)", curveMint, "buy", "50000000");
const got = await tokBal(curveMint);
ok("curve buy: tokens in the vault >= minOut", qb !== null && got >= BigInt(qb.minOut), `${got}`);
ok("curve buy: vault paid amount + 1% fee", v0 - (await conn.getBalance(vault)) === 50_500_000, `${v0 - (await conn.getBalance(vault))}`);
ok("curve buy: temp PDA empty", (await conn.getBalance(wsol)) === 0);
ok("curve buy: volume accumulators created by the relayer", !!(await conn.getAccountInfo(pumpPdas.uva(PUMP_FUN, wsol))));
console.log(`     relayer spent ${(r0 - (await conn.getBalance(relayer.publicKey))) / 1e9} SOL (fees + ATA + accumulator rent)`);
const v1 = await conn.getBalance(vault);
const qs = await swap("curve SELL everything (vault signs, curve pays the vault)", curveMint, "sell", got.toString());
ok("curve sell: tokens gone, SOL back", (await tokBal(curveMint)) === 0n && (await conn.getBalance(vault)) > v1, `+${(await conn.getBalance(vault)) - v1} lamports`);
ok("curve sell: >= minOut less 1% fee", qs !== null && BigInt((await conn.getBalance(vault)) - v1) >= (BigInt(qs.minOut) * 99n) / 100n);

// ---- PumpSwap ----
const qp = await swap("PumpSwap BUY 0.05 SOL (real PumpSwap program)", poolMint, "buy", "50000000");
const pg = await tokBal(poolMint);
ok("pool buy: tokens >= minOut", qp !== null && pg >= BigInt(qp.minOut), `${pg}`);
const v2 = await conn.getBalance(vault);
await swap("PumpSwap SELL everything", poolMint, "sell", pg.toString());
ok("pool sell: SOL back", (await tokBal(poolMint)) === 0n && (await conn.getBalance(vault)) > v2, `+${(await conn.getBalance(vault)) - v2}`);

// ---- rules / admin switches ----
await swap("over per-trade limit -> clear rule error", curveMint, "buy", "200000001", "per_trade_limit");
const routes = structuredClone(DEFAULTS.routes);
routes.pumpfun = false;
await c.settings.set("routes", routes);
await swap("admin disables the curve route; key has no Jupiter -> route_not_allowed", curveMint, "buy", "10000000", "route_not_allowed");
routes.pumpswap = false;
await c.settings.set("routes", routes);
await swap("admin disables both direct routes -> paused", poolMint, "buy", "10000000", "paused");
await c.settings.set("routes", DEFAULTS.routes);

// ---- the program, not the relayer, holds the price: a route with a lax router minimum ----
{
  const tp = (await conn.getAccountInfo(curveMint))!.owner;
  const r = (await pumpRouter(conn, relayer.publicKey).build({ vault, wsolPda: wsol, vaultToken: ata(vault, curveMint, tp), mint: curveMint, tokenProgram: tp, side: "buy", amountIn: 20_000_000n, slippageBps: 100, routes: ROUTE.ALL }))!;
  // claim a quote 5% above what the curve can give: the program must refuse the fill
  const quoteOut = (r.quoteOut * 105n) / 100n;
  const ix = P.sessionSwap({ sessionKey: sessionKey.publicKey, relayer: relayer.publicKey, treasury: treasury.publicKey, vault, vaultToken: ata(vault, curveMint, tp), mint: curveMint, side: 0, route: r.route, feeBps: 100, amountIn: 20_000_000n, minOut: (quoteOut * 99n) / 100n, quoteOut, routeKeys: r.routeKeys, routeData: cat(Uint8Array.from(DISC.BUY_EXACT_QUOTE_IN_V3), u64(20_000_000n), u64(1n)) });
  const tx = new Transaction().add(ix);
  tx.feePayer = relayer.publicKey;
  let err = "";
  try { await sendAndConfirmTransaction(conn, tx, [relayer, sessionKey], { commitment: "confirmed" }); } catch (e) { err = String((e as Error).message); }
  ok("inflated quote_out with a lax router minimum: the program refuses the fill (slippage 0x1a)", /0x1a|custom program error: 26/.test(err), err.slice(0, 120));
}

await app.close();
await db.end();
console.log(failures === 0 ? "PUMP FORK: ALL OK" : `PUMP FORK: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
