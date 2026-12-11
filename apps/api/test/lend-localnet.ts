// Lend your bag through the HTTP API on localnet, against the real program.
// node apps/api/test/lend-localnet.ts <rpc> <deployer.json> <program-id>   (DATABASE_URL set)
// Run: bash scripts/api-localnet.sh apps/api/test/lend-localnet.ts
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
import { SettingsStore } from "../src/settings.ts";
import { Auth } from "../src/auth.ts";
import { AdminAuth, hashPassword } from "../src/adminauth.ts";
import { Indexer } from "../src/indexer.ts";
import { buildApp } from "../src/server.ts";
import * as Lend from "../src/lend.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market, TokenInfo } from "../src/market.ts";
import type { RouteBuilder } from "../src/router.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, CFG_FIELD, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, TOKEN_PROGRAM, WSOL_MINT, JUPITER_V6, ROUTE, MANDATE, ata, actionMessage, actionFromJson, cat, u64,
  decodeMandate, mandateDue,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- chain: relayer, config, a token with a mock pool ----
await dsend(fundTipAccounts(deployer.publicKey));
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 3 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);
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
await dsend([...initAcc(poolTok, mint.publicKey, poolAuth[0]), ...initAcc(poolWsol, WSOL_MINT, poolAuth[0], 2 * LAMPORTS_PER_SOL), mintTo(poolTok.publicKey, 1n << 40n)], [poolTok, poolWsol]);

// mock router: buy 100 lamports -> 1 unit; sell 1 unit -> `sellRate` lamports (the "price", moved by the test)
let sellRate = 75n;
const op = (from: number, to: number, auth: number, amount: bigint, bump: number | null) => cat(Uint8Array.from([1, from, to, auth]), u64(amount), Uint8Array.from([bump === null ? 0 : 1, bump ?? 0]));
const mockRouter: RouteBuilder = {
  async build(r) {
    const buy = r.side === "buy";
    const out = buy ? r.amountIn / 100n : r.amountIn * sellRate;
    const routeKeys = [TOKEN_PROGRAM, r.vault, r.wsolPda, r.vaultToken, poolWsol.publicKey, poolTok.publicKey, poolAuth[0]].map((pubkey, i) => ({ pubkey, isSigner: false, isWritable: i !== 0 && i !== 6 }));
    const routeData = buy ? cat(op(2, 4, 1, r.amountIn, null), op(5, 3, 6, out, poolAuth[1])) : cat(op(3, 5, 1, r.amountIn, null), op(4, 2, 6, out, poolAuth[1]));
    return { route: ROUTE.JUPITER, routeKeys, routeData, luts: [], quoteOut: out, priceImpactPct: 0.1, labels: ["mock"], cu: 400_000 };
  },
};
const info = (m: string): TokenInfo => ({ mint: m, name: "Test", symbol: "TEST", decimals: 6, icon: null, tokenProgram: TOKEN_PROGRAM.toBase58(), priceUsd: m === WSOL_MINT.toBase58() ? 100 : 0.001, mcapUsd: null, liquidityUsd: null, stage: "amm", launchpad: null, verified: false, links: { website: null, twitter: null, telegram: null }, priceChange24h: null });
const market: Market = {
  async prices(ms) { return new Map(ms.map((m) => [m, info(m).priceUsd!])); },
  async tokens(ms) { return new Map(ms.map((m) => [m, info(m)])); },
  async search() { return []; },
} as Market;

// ---- API in-process ----
const ADMIN_PATH = "ctl-lend-test-0001", ADMIN_PW = "correct horse battery staple";
const env = loadEnv({ rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, adminPath: ADMIN_PATH, adminPasswordHash: await hashPassword(ADMIN_PW), adminSecret: null });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const jito = localJito(conn);
const shr = await loadShrincs(readFileSync(env.wasmPath));
const c: Ctx = { env, db, kv, chain, relay: new Relay(chain, db, kv, jito.urls, jito.fetchImpl), settings: new SettingsStore(db, 0), market, router: mockRouter, auth: new Auth(db, env, null), shrincs: shr, admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: deployer, poke: () => {}, watch: () => {} };
const indexer = new Indexer(c);
const app = await buildApp(c);

const user = (name: string) => { const g = Keypair.generate(); return { g, h: { authorization: `Dev ${name}:${g.publicKey.toBase58()}` } }; };
const alice = user("alice"), bob = user("bob"), carol = user("carol");
async function call(method: "GET" | "POST", url: string, body?: unknown, headers: Record<string, string> = alice.h) {
  const r = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as any } : {}) });
  return { status: r.statusCode, body: r.json() as any };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));

// admin session for the feature switch and the preview token
let cookie = "";
const adm = async (method: "GET" | "POST", url: string, body?: unknown) => {
  const r = await app.inject({ method, url: `/${ADMIN_PATH}/api${url}`, remoteAddress: "10.0.0.1", headers: { "x-enshrinc-admin": "1", ...(cookie ? { cookie } : {}) }, ...(body !== undefined ? { payload: body as any } : {}) });
  const sc = r.headers["set-cookie"];
  if (sc) cookie = String(Array.isArray(sc) ? sc[0] : sc).split(";")[0];
  return { status: r.statusCode, body: r.json() as any };
};
const preview = (await adm("POST", "/login", { password: ADMIN_PW })).body.preview as string;
const setFlag = async (v: "off" | "admin" | "on") => ok(`admin: lend = ${v}`, (await adm("POST", "/settings/features", { value: { launch: "off", lend: v, stealth: "off" } })).status === 200);

// ---- 1. switched off: no trace ----
const probes: [string, string, unknown?][] = [
  ["GET", "/v1/lend/traders"], ["GET", "/v1/lend/profile"], ["POST", "/v1/lend/profile", { handle: "bob_t", public: true, accepting: true }], ["GET", "/v1/lend/mandates"],
  ["POST", "/v1/lend/prepare", { vault: relayer.publicKey.toBase58(), action: { kind: "create_mandate" } }], ["GET", `/v1/lend/invite/${relayer.publicKey.toBase58()}`],
];
const all404 = async (h: Record<string, string>) => {
  for (const [m, u, b] of probes) if ((await call(m as any, u, b, h)).status !== 404) return `${m} ${u}`;
  return null;
};
ok("off: every Lend route is 404", (await all404(alice.h)) === null);
ok("off: 404 even with the admin preview token", (await all404({ ...alice.h, "x-enshrinc-preview": preview })) === null);
const spec = JSON.stringify((await app.inject({ method: "GET", url: "/v1/openapi.json" })).json());
ok("off: nothing about Lend in the public OpenAPI", !/lend|mandate/i.test(spec));
ok("off: public actions endpoint refuses create_mandate", (await call("POST", "/v1/actions/prepare", { vault: relayer.publicKey.toBase58(), action: { kind: "create_mandate" } })).status === 400);

// ---- 2. admin only ----
await setFlag("admin");
ok("admin-only: public still 404", (await all404(alice.h)) === null);
ok("admin-only: admin preview sees the showcase", (await call("GET", "/v1/lend/traders", undefined, { ...alice.h, "x-enshrinc-preview": preview })).status === 200);
ok("admin-only: forged preview token = 404", (await call("GET", "/v1/lend/traders", undefined, { ...alice.h, "x-enshrinc-preview": "x".repeat(32) })).status === 404);

// ---- 3. on ----
await setFlag("on");
ok("on: showcase open to everyone", (await call("GET", "/v1/lend/traders", undefined, {})).status === 200);
ok("on: still not in the public OpenAPI", !/lend|mandate/i.test(JSON.stringify((await app.inject({ method: "GET", url: "/v1/openapi.json" })).json())));

// owner: alice with a vault and 1 SOL
const words = shr.mnemonicNew();
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(words), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = shr.cacheBuild(sk);
const cv = await call("POST", "/v1/vaults", { pubkey: Buffer.from(pk).toString("hex") });
if (cv.status !== 200) { console.log("LEND LOCALNET: cannot create vault", JSON.stringify(cv.body)); process.exit(1); }
const vault = new PublicKey(cv.body.address);
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL })]);

// trader profiles
for (const [who, handle] of [[bob, "bob_trades"], [carol, "carol"]] as const) await call("GET", "/v1/me", undefined, who.h);
const bp = await call("POST", "/v1/lend/profile", { handle: "Bob_Trades", bio: "memes, small size", public: true, accepting: true }, bob.h);
ok("trader profile: handle lowercased, payout defaults to the Privy wallet", bp.status === 200 && bp.body.profile.handle === "bob_trades" && bp.body.profile.payout === bob.g.publicKey.toBase58(), JSON.stringify(bp.body));
ok("trader profile: handle taken -> 409", (await call("POST", "/v1/lend/profile", { handle: "bob_trades", public: true, accepting: true }, carol.h)).status === 409);
ok("trader profile: bad handle -> 400", (await call("POST", "/v1/lend/profile", { handle: "no spaces!", public: true, accepting: true }, carol.h)).status === 400);
const sc = await call("GET", "/v1/lend/traders", undefined, {});
ok("showcase lists public traders", sc.body.items.some((t: any) => t.handle === "bob_trades"), JSON.stringify(sc.body.items.map((t: any) => t.handle)));

/** SHRINCS-signed create_mandate as the browser does it. */
async function createMandate(label: string, act: any, expect: "ok" | string = "ok") {
  const prep = await call("POST", "/v1/lend/prepare", { vault: vault.toBase58(), action: act });
  if (prep.status !== 200) { ok(label, expect === (prep.body.rule ?? prep.body.error), `prepare ${prep.status} ${prep.body.error}: ${prep.body.message}`); return null; }
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(act));
  if (Buffer.from(own).toString("hex") !== prep.body.message) { ok(`${label}: server message = browser message`, false); return null; }
  const leaf = prep.body.leaf === null ? null : BigInt(prep.body.leaf);
  const sig = shr.sign(own, DOMAIN, sk, leaf, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  if (ex.status !== 200) { ok(label, expect === ex.body.error, `${ex.status} ${ex.body.error}: ${ex.body.message}`); return null; }
  let res = ex.body;
  if (ex.body.status === "needs_guardian") {
    const t = ex.body.tx;
    res = (await call("POST", `/v1/tx/${t.id}/submit`, { signatures: { [alice.g.publicKey.toBase58()]: signMsg(t.message, alice.g) } })).body;
  }
  ok(label, expect === "ok" && typeof res.mandate === "string", JSON.stringify(res).slice(0, 160));
  return res.mandate as string | undefined;
}
const exp = () => Math.floor(Date.now() / 1000) + 7 * 86400;
const rules = (expiresAt = exp()) => ({ mode: "any", routes: ROUTE.JUPITER, maxSlippageBps: 300, perTradeLamports: "200000000", dailyLamports: "500000000", expiresAt, mints: [] });

// ---- invite link flow ----
const k1 = Keypair.generate();
const terms1 = { kind: "create_mandate", key: k1.publicKey.toBase58(), payout: bob.g.publicKey.toBase58(), amount: "300000000", shareBps: 2000, rules: rules() };
await createMandate("Free tier: mandate refused", terms1, "tier_limit");
await db.query("UPDATE users SET beta_tier = 'holder' WHERE privy_did = 'dev:alice'");
await createMandate("share over 50% refused", { ...terms1, shareBps: 5001 }, "bad_request");
await createMandate("more than the wallet holds refused", { ...terms1, amount: "5000000000" }, "bad_request");
await createMandate("term in the past refused", { ...terms1, rules: rules(Math.floor(Date.now() / 1000) - 10) }, "bad_request");
const v0 = await conn.getBalance(vault);
const m1 = await createMandate("owner signs a mandate with SHRINCS: 0.3 SOL, 20% share", terms1);
if (!m1) { console.log("LEND LOCALNET: cannot continue"); process.exit(1); }
const md1 = new PublicKey(m1);
const rent = await conn.getMinimumBalanceForRentExemption(MANDATE.LEN);
ok("mandate PDA = [mandate, vault, key]", md1.equals(P.mandatePda(vault, k1.publicKey)));
ok("vault paid amount + mandate rent, mandate holds it", v0 - (await conn.getBalance(vault)) === 300_000_000 + rent && (await conn.getBalance(md1)) === 300_000_000 + rent);
await createMandate("same key twice refused", terms1, "exists");

const inv = await call("GET", `/v1/lend/invite/${m1}`, undefined, {});
ok("invite preview: terms visible before login, not joined", inv.status === 200 && inv.body.shareBps === 2000 && inv.body.joined === false);
ok("trader cannot trade before joining", (await call("POST", `/v1/lend/mandates/${m1}/quote`, { sessionKey: k1.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side: "buy", amount: "1000000", slippageBps: 100 }, bob.h)).status === 404);
const claim = async (who: typeof bob, key: Keypair) => {
  const msg = (await call("GET", `/v1/lend/mandates/${m1}/claim`, undefined, who.h)).body.message as string;
  return call("POST", `/v1/lend/mandates/${m1}/claim`, { signature: bs58.encode(ed25519.sign(new TextEncoder().encode(msg), key.secretKey.slice(0, 32))) }, who.h);
};
ok("join with a wrong key refused", (await claim(carol, Keypair.generate())).status === 422);
ok("owner cannot join own mandate", (await claim(alice, k1)).status === 400);
const cl = await claim(bob, k1);
ok("trader joins from the invite link (proves the key)", cl.status === 200 && cl.body.mandate.role === "trader", JSON.stringify(cl.body).slice(0, 120));
ok("second account cannot join a joined mandate", (await claim(carol, k1)).status === 409);
ok("stranger cannot see the mandate", (await call("GET", `/v1/lend/mandates/${m1}`, undefined, carol.h)).status === 404);

// ---- trading the mandate ----
async function trade(label: string, m: string, key: Keypair, side: "buy" | "sell", amount: string, expect: "ok" | string = "ok", who = bob) {
  const q = await call("POST", `/v1/lend/mandates/${m}/quote`, { sessionKey: key.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side, amount, slippageBps: 100 }, who.h);
  if (q.status !== 200) { ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`); return null; }
  const msg = VersionedMessage.deserialize(Buffer.from(q.body.tx.message, "base64"));
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  ok(`${label}: owner's vault is not in the trade`, !keys.includes(vault.toBase58()));
  const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [key.publicKey.toBase58()]: signMsg(q.body.tx.message, key) } }, who.h);
  if (s.status !== 200) { ok(label, expect === (s.body.rule ?? s.body.error), `${s.status} ${s.body.error}: ${s.body.message}`); return null; }
  ok(label, expect === "ok", `out ${q.body.quote.outAmount}, fee ${q.body.quote.feeBps} bps`);
  return s.body.signature;
}
ok("owner cannot trade the mandate", (await call("POST", `/v1/lend/mandates/${m1}/quote`, { sessionKey: k1.publicKey.toBase58(), mint: mint.publicKey.toBase58(), side: "buy", amount: "1000000", slippageBps: 100 })).status === 404);
await trade("trader BUYs 0.1 SOL with the mandate key", m1, k1, "buy", "100000000");
await trade("over the mandate's per-trade limit -> rule error", m1, k1, "buy", "200000001", "per_trade_limit");
const mtok = ata(md1, mint.publicKey);
ok("tokens landed in the mandate's own token account", (await conn.getTokenAccountBalance(mtok)).value.amount === "1000000");
ok("owner's vault has no tokens", !(await conn.getAccountInfo(ata(vault, mint.publicKey))));
const st1 = decodeMandate((await conn.getAccountInfo(md1))!.data);
ok("program tracks the open position", st1.positions.length === 1 && st1.positions[0].equals(mint.publicKey));
const s1 = await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, bob.h);
ok("settle with an open position -> positions_open", s1.status === 422 && s1.body.rule === "positions_open", JSON.stringify(s1.body));
let vw = await call("GET", `/v1/lend/mandates/${m1}`, undefined, bob.h);
ok("mandate view: position valued at liquidation (sell quote)", vw.status === 200 && vw.body.positions[0]?.liquidationLamports === String(1_000_000n * sellRate), JSON.stringify(vw.body.positions));
ok("mandate view: PnL counts the liquidation value", BigInt(vw.body.pnlLamports) === BigInt(vw.body.solEquityLamports) + 1_000_000n * sellRate - 300_000_000n, `${vw.body.pnlLamports}`);

// price up: sell everything at 200 lamports/unit (2x)
sellRate = 200n;
await trade("trader SELLs everything at 2x", m1, k1, "sell", "1000000");
const st2 = decodeMandate((await conn.getAccountInfo(md1))!.data);
ok("position closed on chain", st2.positions.length === 0);
const eq = BigInt((await conn.getBalance(md1)) - rent);
const due = mandateDue(eq, st2.hwm, 2000);
const pb0 = await conn.getBalance(bob.g.publicKey);
ok("owner cannot settle a stranger's mandate", (await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, carol.h)).status === 404);
const s2 = await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, bob.h);
ok("settle pays 20% of the profit above the high-water mark to the trader's wallet", s2.status === 200 && BigInt((await conn.getBalance(bob.g.publicKey)) - pb0) === due && due > 0n, `due ${due}, ${JSON.stringify(s2.body)}`);
const st3 = decodeMandate((await conn.getAccountInfo(md1))!.data);
ok("high-water mark moved to equity after the payout", st3.hwm === eq - due && st3.paid === due);
const s3 = await call("POST", `/v1/lend/mandates/${m1}/settle`, undefined, bob.h);
ok("nothing more is due", s3.status === 422 && s3.body.rule === "nothing_due");

// ---- request flow: owner asks a trader, the trader's browser makes the key ----
ok("request to a trader not taking requests refused", (await call("POST", "/v1/lend/requests", { vault: vault.toBase58(), trader: "carol", amount: "100000000", shareBps: 1000, rules: rules() })).status === 404);
const rq = await call("POST", "/v1/lend/requests", { vault: vault.toBase58(), trader: "bob_trades", amount: "200000000", shareBps: 1500, rules: rules(), note: "be careful" });
ok("owner sends a request", rq.status === 200 && rq.body.request.status === "pending", JSON.stringify(rq.body).slice(0, 120));
const inbox = await call("GET", "/v1/lend/requests", undefined, bob.h);
ok("trader sees it in the inbox", inbox.body.incoming.some((r: any) => r.id === rq.body.request.id));
ok("owner cannot accept for the trader", (await call("POST", `/v1/lend/requests/${rq.body.request.id}`, { accept: true, key: Keypair.generate().publicKey.toBase58() })).status === 403);
const k2 = Keypair.generate();
const acc = await call("POST", `/v1/lend/requests/${rq.body.request.id}`, { accept: true, key: k2.publicKey.toBase58() }, bob.h);
ok("trader accepts with a key made in their browser", acc.status === 200 && acc.body.request.status === "accepted" && acc.body.request.traderKey === k2.publicKey.toBase58());
const r2 = { kind: "create_mandate", key: k2.publicKey.toBase58(), payout: bob.g.publicKey.toBase58(), amount: "200000000", shareBps: 1500, rules: rules(), requestId: rq.body.request.id };
await createMandate("funding with a key other than the accepted one refused", { ...r2, key: Keypair.generate().publicKey.toBase58() }, "bad_request");
const m2 = await createMandate("owner funds the accepted request (SHRINCS)", r2);
const mine = await call("GET", "/v1/lend/mandates", undefined, bob.h);
ok("funded request is the trader's without an invite link", !!m2 && mine.body.trading.some((m: any) => m.address === m2), JSON.stringify(mine.body.trading.map((m: any) => m.address)));
sellRate = 75n;
await trade("trader BUYs on the second mandate", m2!, k2, "buy", "50000000");

// ---- owner closes: SOL back now, the position is swept into the vault ----
ok("trader cannot close", (await call("POST", `/v1/lend/mandates/${m2}/close`, undefined, bob.h)).status === 404);
const vb0 = await conn.getBalance(vault);
const m2eq = (await conn.getBalance(new PublicKey(m2!))) - rent;
const cl2 = await call("POST", `/v1/lend/mandates/${m2}/close`);
ok("close: Privy wallet (guardian) signs", cl2.status === 200 && cl2.body.tx.signers[0] === alice.g.publicKey.toBase58() && cl2.body.positions === 1);
const sub = await call("POST", `/v1/tx/${cl2.body.tx.id}/submit`, { signatures: { [alice.g.publicKey.toBase58()]: signMsg(cl2.body.tx.message, alice.g) } });
ok("close landed", sub.status === 200, JSON.stringify(sub.body));
ok("all SOL back in the vault", (await conn.getBalance(vault)) - vb0 >= m2eq, `${(await conn.getBalance(vault)) - vb0} >= ${m2eq}`);
ok("position swept to the owner's token account", (await conn.getTokenAccountBalance(ata(vault, mint.publicKey))).value.amount === "500000");
ok("mandate account gone after the last sweep", !(await conn.getAccountInfo(new PublicKey(m2!))));
await trade("trader cannot trade a closed mandate", m2!, k2, "buy", "1000000", "closed");
const v2 = await call("GET", `/v1/lend/mandates/${m2}`);
ok("closed mandate keeps its final numbers", v2.status === 200 && v2.body.open === false && v2.body.closedAt !== null && BigInt(v2.body.equityLamports) > 0n, JSON.stringify({ e: v2.body.equityLamports, pnl: v2.body.pnlLamports }));

// ---- history: the vault shows SOL into the mandate and back; the mandate shows its trades ----
await indexer.indexVault(vault.toBase58());
const vh = await call("GET", `/v1/vaults/${vault}/history?limit=100`);
const kinds = (vh.body.items as any[]).map((e) => e.kind);
ok("vault history: mandate funded, closed, swept", ["mandate_create", "mandate_close", "mandate_sweep"].every((k) => kinds.includes(k)), kinds.join(","));
const fund = (vh.body.items as any[]).find((e) => e.kind === "mandate_create" && e.counterparty === m1);
ok("vault history: funding amount includes the rent", fund && BigInt(fund.solAmount) === BigInt(300_000_000 + rent), JSON.stringify(fund));
const mh = await call("GET", `/v1/lend/mandates/${m1}/history`, undefined, bob.h);
ok("mandate history: the trader's buy and sell", (mh.body.items as any[]).filter((e) => e.kind === "swap").length === 2, JSON.stringify((mh.body.items as any[]).map((e) => e.kind)));

// ---- showcase numbers after a snapshot ----
await Lend.tick(c);
const tr = await call("GET", "/v1/lend/traders/bob_trades", undefined, {});
ok("trader page: 2 mandates, trades and PnL from chain", tr.status === 200 && tr.body.trader.mandates === 2 && tr.body.trader.trades >= 3 && tr.body.mandates.length === 2, JSON.stringify(tr.body.trader));
ok("trader page: owner not exposed", !JSON.stringify(tr.body).includes(vault.toBase58()));

// ---- expiry: the background job closes it (anyone may), positions go home ----
const k3 = Keypair.generate();
const exp3 = Math.floor(Date.now() / 1000) + 25;
const m3 = await createMandate("short mandate (expires in ~25 s)", { kind: "create_mandate", key: k3.publicKey.toBase58(), payout: bob.g.publicKey.toBase58(), amount: "50000000", shareBps: 1000, rules: rules(exp3) });
const vb3 = await conn.getBalance(vault);
// wait until both the server clock and the validator's clock are past the term
for (let i = 0; i < 90; i++) {
  const t = await conn.getBlockTime(await conn.getSlot("confirmed")).catch(() => null);
  if (t !== null && t > exp3 && Date.now() / 1000 > exp3) break;
  await sleep(1000);
}
await Lend.tick(c);
ok("expired mandate closed by the job, SOL + rent back", !(await conn.getAccountInfo(new PublicKey(m3!))) && (await conn.getBalance(vault)) - vb3 === 50_000_000 + rent, `${(await conn.getBalance(vault)) - vb3}`);

// ---- switched off again: hidden, but the money keeps working ----
await setFlag("off");
ok("off again: every Lend route 404", (await all404(bob.h)) === null && (await call("GET", `/v1/lend/mandates/${m1}`, undefined, bob.h)).status === 404);
await setFlag("on");

await app.close();
await db.end();
console.log(failures === 0 ? "LEND LOCALNET: ALL OK" : `LEND LOCALNET: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
