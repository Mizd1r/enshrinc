// Enshrinc Launch on MAINNET with tiny amounts, through an in-process API that uses the real
// relayer and admin keys (run on the server) but its own database and DEV_AUTH logins, so the
// production API and its settings are untouched. The dev wallet (Privy stand-in) is a separate
// test key funded by the operator; whatever is left goes back to it at the end.
//   node --env-file=/etc/enshrinc/enshrinc.env apps/api/test/launch-mainnet.ts <test-key.json>
//   env: DATABASE_URL (throwaway DB), ADMIN_TEST_PASSWORD, LAUNCH_BUY_LAMPORTS (default 5_000_000)
import { readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction, VersionedMessage } from "@solana/web3.js";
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
import { pumpRouter, routerChain, pumpPdas } from "../src/pump.ts";
import { jupiterRouter } from "../src/router.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market } from "../src/market.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import { DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, ROUTE, TOKEN_2022_PROGRAM, ata, actionMessage, actionFromJson, decodeLaunch, decodeLaunchCfg, VAULT } from "../../../packages/enshrinc-sdk/src/index.ts";

const testKey = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.argv[2], "utf8"))));
const BUY = BigInt(process.env.LAUNCH_BUY_LAMPORTS ?? "3000000");
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };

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
const H = { authorization: `Dev mainnet-launch-smoke:${testKey.publicKey.toBase58()}` };
async function call(method: "GET" | "POST", url: string, body?: unknown, headers: Record<string, string> = H) {
  const r = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as any } : {}) });
  let b: any; try { b = r.json(); } catch { b = r.body; }
  return { status: r.statusCode, body: b };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));
const start = await conn.getBalance(testKey.publicKey);
console.log(`test key ${testKey.publicKey} holds ${start / 1e9} SOL; relayer ${(await conn.getBalance(chain.relayer.publicKey)) / 1e9} SOL`);

// ---- on-chain launch config exists (set from the production admin panel) ----
const lc = decodeLaunchCfg((await conn.getAccountInfo(P.launchCfgPda()))!.data);
ok("on-chain launch config: 30% buyback, CA empty", lc.bps === 3000 && lc.mint === null);

// ---- three modes on this instance ----
const login = await c.admin.login(process.env.ADMIN_TEST_PASSWORD ?? "", "127.0.0.1");
const preview = login.ok ? login.session.preview : "";
await c.settings.set("features", { ...DEFAULTS.features, launch: "off" });
const probe = `/v1/launch/${Keypair.generate().publicKey}`;
ok("OFF: /v1/launch/* 404", (await call("GET", probe, undefined, {})).status === 404);
await c.settings.set("features", { ...DEFAULTS.features, launch: "admin" });
ok("ADMIN-ONLY: 404 without the preview token", (await call("GET", probe, undefined, {})).status === 404);
ok("ADMIN-ONLY: visible with the preview token (404 = no such coin, not hidden)", (await call("GET", probe, undefined, { "x-enshrinc-preview": preview })).body?.message === "No Enshrinc launch for this coin");
await c.settings.set("features", { ...DEFAULTS.features, launch: "on" });

// ---- vault + session key (SHRINCS) ----
// the SHRINCS words go to disk before any SOL moves, so a crashed run can still withdraw
const words = process.env.SMOKE_WORDS ?? c.shrincs.mnemonicNew();
writeFileSync(`/tmp/launch-smoke-words-${Date.now()}.txt`, words, { mode: 0o600 });
const { sk, pk } = c.shrincs.keygen(c.shrincs.seedFromMnemonic(words), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = c.shrincs.cacheBuild(sk);
const cv = await call("POST", "/v1/vaults", { pubkey: Buffer.from(pk).toString("hex") });
ok("create vault", cv.status === 200, cv.body.address ?? cv.body.message);
const vault = new PublicKey(cv.body.address);
// RESUME (after a crash): SMOKE_WORDS + SMOKE_MINT reuse the vault and its coin, skip the launch
const RESUME = process.env.SMOKE_MINT ? new PublicKey(process.env.SMOKE_MINT) : null;
const fund = BUY + 25_000_000n; // launch reserves 0.02 SOL of the key's limits; unspent stays in the vault
if (!RESUME) await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: testKey.publicKey, toPubkey: vault, lamports: fund })), [testKey], { commitment: "confirmed" });
async function action(label: string, act: any, expect = "ok") {
  const prep = await call("POST", "/v1/actions/prepare", { vault: vault.toBase58(), action: act, mode: "stateless" });
  if (prep.status !== 200) return ok(label, expect === (prep.body.rule ?? prep.body.error), `${prep.body.rule ?? prep.body.error}: ${prep.body.message}`);
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(act));
  const sig = c.shrincs.sign(own, DOMAIN, sk, null, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  ok(label, (ex.status === 200) === (expect === "ok"), ex.body.message ?? ex.body.signature);
}
if (RESUME) for (const x of (await call("GET", `/v1/vaults/${vault}/sessions`)).body.items ?? []) await action(`resume: revoke the old session key ${x.key.slice(0, 6)}`, { kind: "revoke_session", key: x.key });
const sessionKey = Keypair.generate();
await action("session key: any token, pump.fun route", {
  kind: "create_session", key: sessionKey.publicKey.toBase58(),
  rules: { mode: "any", routes: ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP, maxSlippageBps: 500, perTradeLamports: "25000000", dailyLamports: "50000000", expiresAt: Math.floor(Date.now() / 1000) + 3600, mints: [] },
});

// ---- launch on mainnet ----
let mint: PublicKey, got: bigint, launchSig = "";
const acct = async (k: PublicKey) => { for (let i = 0; i < 20; i++) { const a = await conn.getAccountInfo(k, "confirmed"); if (a) return a; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(`account ${k} not visible`); };
if (RESUME) {
  mint = RESUME;
  got = (await acct(ata(vault, mint, TOKEN_2022_PROGRAM))).data.readBigUInt64LE(64);
  console.log(`resume: coin ${mint}, dev holds ${got}`);
} else {
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000001649444154789c63a871fa45126218d530aa61f86a00006c7fb810e7dcf9b70000000049454e44ae426082", "hex");
const md = await call("POST", "/v1/launch/metadata", { name: "Enshrinc Launch Test", symbol: "ENSTEST", description: "Enshrinc Launch mainnet test. Not an investment.", website: "https://enshrinc.com", image: `data:image/png;base64,${png.toString("base64")}` });
ok("metadata hosted", md.status === 200, md.body.uri ?? md.body.message);
const mintKp = Keypair.generate();
const q = await call("POST", "/v1/launch/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mintKp.publicKey.toBase58(), name: "Enshrinc Launch Test", symbol: "ENSTEST", uri: md.body.uri, buyLamports: BUY.toString(), sellBps: 100, noWithdraw: true, slippageBps: 500 });
ok("launch quote", q.status === 200, q.status === 200 ? `${VersionedMessage.deserialize(Buffer.from(q.body.tx.message, "base64")).serialize().length + 193} B tx` : q.body.message);
const v0 = await conn.getBalance(vault);
const s = await call("POST", `/v1/tx/${q.body.tx?.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(q.body.tx.message, sessionKey), [mintKp.publicKey.toBase58()]: signMsg(q.body.tx.message, mintKp) } });
ok("LAUNCH on mainnet: pump.fun create_v2 (creator = vault) + first buy, one tx", s.status === 200, s.body.signature ?? s.body.message);
mint = mintKp.publicKey;
launchSig = s.body.signature;
console.log(`     coin ${mint}  https://pump.fun/coin/${mint}  tx https://solscan.io/tx/${s.body.signature}`);
const curve = (await acct(pumpPdas.curve(mint))).data;
ok("pump.fun curve creator = the vault", new PublicKey(curve.subarray(49, 81)).equals(vault));
const l = decodeLaunch((await acct(P.launchPda(mint))).data);
ok("launch record on chain: 1%/day, withdrawals locked", l.sellBps === 100 && l.noWithdraw && l.vault.equals(vault));
ok("vault flagged", (await acct(vault)).data[VAULT.LAUNCHES] === 1);
got = (await acct(ata(vault, mint, TOKEN_2022_PROGRAM))).data.readBigUInt64LE(64);
ok("first buy in the vault", got > 0n, `${got} tokens; vault spent ${(v0 - (await conn.getBalance(vault))) / 1e9} SOL`);
}

// ---- rules ----
const supply = BigInt((await conn.getTokenSupply(mint)).value.amount);
const limit = supply / 100n;
async function swap(label: string, side: "buy" | "sell", amount: string, expect = "ok") {
  const r = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mint.toBase58(), side, amount, slippageBps: 500 });
  if (process.env.SMOKE_DEBUG && r.status === 200) {
    const { VersionedTransaction } = await import("@solana/web3.js");
    const msg = VersionedMessage.deserialize(Buffer.from(r.body.tx.message, "base64"));
    const keys = msg.staticAccountKeys.map((k) => k.toBase58());
    for (const ix of msg.compiledInstructions) if (keys[ix.programIdIndex] === P.programId.toBase58()) console.log("our ix accounts:", ix.accountKeyIndexes.map((i, n) => `${n}:${(keys[i] ?? "lut").slice(0, 8)}`).join(" "), "data", Buffer.from(ix.data).toString("hex").slice(0, 60));
    const sim = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true });
    console.log("simulate:", JSON.stringify(sim.value.err), "\n" + (sim.value.logs ?? []).join("\n"));
  }
  if (r.status !== 200) return ok(label, expect === (r.body.rule ?? r.body.error), `${r.body.rule ?? r.body.error}: ${r.body.message}`);
  const x = await call("POST", `/v1/tx/${r.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(r.body.tx.message, sessionKey) } });
  ok(label, (x.status === 200) === (expect === "ok"), x.status === 200 ? x.body.signature : `${x.status} ${x.body.error}: ${x.body.message} ${x.body.signature ?? ""}`);
}
await swap("sell over 1%/day of supply -> launch_limit", "sell", (limit + 1n).toString(), "launch_limit");
await swap("dev sells half of the bag (within the limit)", "sell", (got / 2n).toString());
await action("SHRINCS withdrawal of the coin -> launch_locked", { kind: "withdraw_spl", mint: mint.toBase58(), to: testKey.publicKey.toBase58(), amount: "1000" }, "launch_locked");

// ---- tighten with the guardian (= test key) ----
const t = await call("POST", "/v1/launch/tighten", { vault: vault.toBase58(), mint: mint.toBase58(), sellBps: 50, noWithdraw: true });
if (t.status === 200) {
  const x = await call("POST", `/v1/tx/${t.body.tx.id}/submit`, { signatures: { [testKey.publicKey.toBase58()]: signMsg(t.body.tx.message, testKey) } });
  ok("tighten to 0.5%/day (guardian signs)", x.status === 200, x.body.signature ?? x.body.message);
} else ok("tighten", false, t.body.message);
ok("loosening refused by the API", (await call("POST", "/v1/launch/tighten", { vault: vault.toBase58(), mint: mint.toBase58(), sellBps: 100, noWithdraw: true })).body.rule === "loosen");

// ---- creator fees from the dev's own trades -> claim ----
const mine = await call("GET", `/v1/vaults/${vault}/launches`);
ok("claimable creator fees", mine.status === 200 && BigInt(mine.body.claimableLamports) > 0n, mine.body.claimableLamports);
const bb0 = await conn.getBalance(P.buybackPda());
const cl = await call("POST", "/v1/launch/claim", { vault: vault.toBase58() });
ok("claim fees (30% to the buyback PDA, accrues while CA is empty)", cl.status === 200 && (await conn.getBalance(P.buybackPda())) > bb0, cl.body.signature ?? cl.body.message);

// ---- public page ----
const pg = await call("GET", `/v1/launch/${mint}`, undefined, {});
ok("public coin page data", pg.status === 200 && pg.body.rules.sellBpsPerDay === 50 && pg.body.events.length >= 3, pg.body.events?.map((e: any) => e.kind).join(","));
await c.settings.set("features", { ...DEFAULTS.features, launch: "off" });
ok("switched OFF again: 404", (await call("GET", `/v1/launch/${mint}`, undefined, {})).status === 404);

// ---- clean up: SOL back to the test key ----
const rent = await conn.getMinimumBalanceForRentExemption(VAULT.LEN);
await action("revoke the session key (SHRINCS)", { kind: "revoke_session", key: sessionKey.publicKey.toBase58() });
const left = (await conn.getBalance(vault)) - rent;
await action("withdraw the remaining SOL to the test key (SHRINCS; never blocked by launch rules)", { kind: "withdraw_sol", to: testKey.publicKey.toBase58(), amount: String(left) });
console.log(`test key spent ${(start - (await conn.getBalance(testKey.publicKey))) / 1e9} SOL; dev keeps ${got / 2n} tokens of ${mint} in vault ${vault}`);
console.log(JSON.stringify({ mint: mint.toBase58(), vault: vault.toBase58(), launchSig }));
await app.close();
await db.end();
console.log(failures === 0 ? "LAUNCH MAINNET: ALL OK" : `LAUNCH MAINNET: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
