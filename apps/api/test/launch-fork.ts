// Enshrinc Launch through the HTTP API on a mainnet fork (scripts/pump-fork.sh runs it after
// pump-fork.ts): real pump.fun create_v2 with the vault as creator, first buy, the dev's daily
// sell limit and withdrawal lock, creator-fee claim with the buyback share, buyback + burn,
// tighten, the public coin page / X card, and the hidden-update gate (404 while off).
// node apps/api/test/launch-fork.ts <rpc> <deployer.json> <program-id> <fixtures-dir>   (DATABASE_URL set)
import { localJito, fundTipAccounts } from "./jito-local.ts";
import { readFileSync, writeFileSync } from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, VersionedMessage, VersionedTransaction, LAMPORTS_PER_SOL, sendAndConfirmTransaction,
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
import { pumpRouter, routerChain, pumpPdas } from "../src/pump.ts";
import { syncLaunchConfig, buybackTick, launchPdas } from "../src/launch.ts";
import { createLaunchLut } from "../../../scripts/launch-lut.ts";
import type { Ctx } from "../src/ctx.ts";
import type { Market } from "../src/market.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import {
  Enshrinc, CFG_FIELD, DOMAIN, SHAPE_BALANCED, DEFAULT_DEPTH, PUMP_FUN, ROUTE, TOKEN_2022_PROGRAM, ata, createAtaIdempotent, actionMessage, actionFromJson,
  decodeLaunch, decodeLaunchCfg, VAULT,
} from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate(), guardian = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
let failures = 0;
const ok = (label: string, cond: boolean, extra = "") => { console.log(`${cond ? "ok  " : "FAIL"} ${label}${extra ? `: ${extra}` : ""}`); if (!cond) failures++; };
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });

await dsend(fundTipAccounts(deployer.publicKey));
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 2 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: guardian.publicKey, lamports: 10_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);

const { lut } = await createLaunchLut(conn, deployer, P.programId, treasury.publicKey);
console.log(`launch lookup table ${lut}`);
const webIndex = "/tmp/enshrinc-launch-index.html";
writeFileSync(webIndex, `<!doctype html><html><head><title>Enshrinc</title><meta property="og:title" content="Enshrinc"></head><body><div id="root"></div></body></html>`);

const env = loadEnv({
  rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, adminPath: "ctl-launch-test-0001",
  adminPasswordHash: await hashPassword("fork test password 1"), adminSecret: null, launchLut: lut.toBase58(), webIndexPath: webIndex,
  publicApiUrl: "https://api.enshrinc.test",
});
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
const H = { authorization: `Dev launch:${guardian.publicKey.toBase58()}` };
async function call(method: "GET" | "POST", url: string, body?: unknown, headers: Record<string, string> = H) {
  const r = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as any } : {}) });
  let b: any;
  try { b = r.json(); } catch { b = r.body; }
  return { status: r.statusCode, body: b };
}
const signMsg = (b64: string, kp: Keypair) => bs58.encode(ed25519.sign(Buffer.from(b64, "base64"), kp.secretKey.slice(0, 32)));

// ---- hidden update: off -> everything 404 ----
const sk0 = Keypair.generate();
for (const [m, u] of [["POST", "/v1/launch/metadata"], ["POST", "/v1/launch/quote"], ["GET", `/v1/launch/${sk0.publicKey}`], ["POST", "/v1/launch/claim"]] as const) {
  const r = await call(m, u, m === "POST" ? {} : undefined);
  ok(`feature off: ${m} ${u.replace(/\/[1-9A-HJ-NP-Za-km-z]{32,44}$/, "/:mint")} -> 404`, r.status === 404, String(r.status));
}
const cfgJson = await call("GET", "/v1/config");
ok("feature off: /v1/config does not list launch", !cfgJson.body.features.launch);
const features = { ...DEFAULTS.features, launch: "on" as const };
await c.settings.set("features", features);

// ---- on-chain launch config from the admin settings (30%) ----
const sync = await syncLaunchConfig(c);
const lc = decodeLaunchCfg((await conn.getAccountInfo(P.launchCfgPda()))!.data);
ok("admin settings -> on-chain launch config (30%, CA empty)", lc.bps === 3000 && lc.mint === null, JSON.stringify(sync));

// ---- vault + session key ----
const { sk, pk } = shr.keygen(shr.seedFromMnemonic(shr.mnemonicNew()), SHAPE_BALANCED, DEFAULT_DEPTH);
const cache = shr.cacheBuild(sk);
const cv = await call("POST", "/v1/vaults", { pubkey: Buffer.from(pk).toString("hex") });
ok("create vault", cv.status === 200, JSON.stringify(cv.body).slice(0, 120));
const vault = new PublicKey(cv.body.address);
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: vault, lamports: LAMPORTS_PER_SOL })]);
async function action(label: string, act: any, expect = "ok") {
  const prep = await call("POST", "/v1/actions/prepare", { vault: vault.toBase58(), action: act, mode: "stateless" });
  if (prep.status !== 200) return ok(label, expect === (prep.body.rule ?? prep.body.error), `${prep.body.rule ?? prep.body.error}: ${prep.body.message}`);
  const own = actionMessage(P, vault, BigInt(prep.body.nonce), actionFromJson(act));
  const sig = shr.sign(own, DOMAIN, sk, null, undefined, cache);
  const ex = await call("POST", "/v1/actions/execute", { id: prep.body.id, signature: Buffer.from(sig).toString("base64") });
  ok(label, (ex.status === 200) === (expect === "ok"), ex.body.message ?? ex.body.signature);
}
const sessionKey = Keypair.generate();
await action("session key: any token, pump.fun route, 0.5 SOL per trade", {
  kind: "create_session", key: sessionKey.publicKey.toBase58(),
  rules: { mode: "any", routes: ROUTE.PUMP_FUN | ROUTE.PUMP_SWAP, maxSlippageBps: 300, perTradeLamports: "500000000", dailyLamports: "2000000000", expiresAt: Math.floor(Date.now() / 1000) + 86400, mints: [] },
});

// ---- metadata + launch ----
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db40000000049454e44ae426082", "hex");
const md = await call("POST", "/v1/launch/metadata", { name: "Enshrinc Fork Test", symbol: "EFT", description: "fork test coin", website: "https://enshrinc.com", image: `data:image/png;base64,${png.toString("base64")}` });
ok("upload metadata", md.status === 200 && md.body.uri.startsWith("https://api.enshrinc.test/l/"), md.body.uri ?? md.body.message);
const assetId = md.body.uri.split("/").pop();
const served = await call("GET", `/l/${assetId}`);
ok("metadata served (json with image)", served.status === 200 && served.body.symbol === "EFT" && served.body.image?.endsWith(".png"));

const mintKp = Keypair.generate();
const limitBps = 20; // 0.2% of supply per day
async function launch(label: string, body: Record<string, unknown>, expect = "ok") {
  const q = await call("POST", "/v1/launch/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mintKp.publicKey.toBase58(), name: "Enshrinc Fork Test Coin 32 bytes", symbol: "EFTEST", uri: md.body.uri, buyLamports: "100000000", sellBps: limitBps, noWithdraw: true, slippageBps: 300, ...body });
  if (q.status !== 200) { ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`); return null; }
  const size = VersionedMessage.deserialize(Buffer.from(q.body.tx.message, "base64")).serialize().length + 1 + 64 * 3;
  const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(q.body.tx.message, sessionKey), [mintKp.publicKey.toBase58()]: signMsg(q.body.tx.message, mintKp) } });
  ok(label, (s.status === 200) === (expect === "ok"), s.status === 200 ? `${size} B tx, out ${q.body.quote.outAmount}` : `${s.body.error}: ${s.body.message}`);
  return s.status === 200 ? q.body.quote : null;
}
await launch("over the per-trade limit -> rule error", { buyLamports: "600000000" }, "per_trade_limit");
const v0 = await conn.getBalance(vault);
const lq = await launch("LAUNCH: create_v2 (creator = vault) + first buy 0.1 SOL in one tx", {});
const curve = pumpPdas.curve(mintKp.publicKey);
const cd = (await conn.getAccountInfo(curve))!.data;
ok("pump.fun curve creator = the vault", new PublicKey(cd.subarray(49, 81)).equals(vault));
const l = decodeLaunch((await conn.getAccountInfo(P.launchPda(mintKp.publicKey)))!.data);
ok("launch record: 0.2%/day, withdrawals locked", l.sellBps === 20 && l.noWithdraw && l.vault.equals(vault));
ok("vault marked as a launch vault", (await conn.getAccountInfo(vault))!.data[VAULT.LAUNCHES] === 1);
const devAta = ata(vault, mintKp.publicKey, TOKEN_2022_PROGRAM);
const got = BigInt((await conn.getTokenAccountBalance(devAta)).value.amount);
ok("dev's first buy landed in the vault", lq !== null && got >= BigInt(lq.minOut), `${got} tokens`);
console.log(`     vault spent ${(v0 - (await conn.getBalance(vault))) / 1e9} SOL (creation rent + 0.1 buy + 1% fee)`);

// ---- dev sells: limit 0.2% of supply per day ----
const supply = BigInt((await conn.getTokenSupply(mintKp.publicKey)).value.amount);
const limit = (supply * 20n) / 10_000n;
async function swap(label: string, side: "buy" | "sell", amount: string, expect = "ok") {
  const q = await call("POST", "/v1/swap/quote", { vault: vault.toBase58(), sessionKey: sessionKey.publicKey.toBase58(), mint: mintKp.publicKey.toBase58(), side, amount, slippageBps: 300 });
  if (q.status !== 200) return ok(label, expect === (q.body.rule ?? q.body.error), `${q.status} ${q.body.rule ?? q.body.error}: ${q.body.message}`);
  const s = await call("POST", `/v1/tx/${q.body.tx.id}/submit`, { signatures: { [sessionKey.publicKey.toBase58()]: signMsg(q.body.tx.message, sessionKey) } });
  ok(label, (s.status === 200) === (expect === "ok"), s.status === 200 ? `out ${q.body.quote.outAmount}` : `${s.body.error}: ${s.body.message}`);
}
const half = limit / 2n;
await swap("dev sells 0.1% of supply", "sell", half.toString());
await swap("dev sells 0.12% more -> launch_limit", "sell", ((limit * 6n) / 10n).toString(), "launch_limit");
await swap("dev sells the rest of today's 0.2%", "sell", (limit - half).toString());
await swap("dev buys more (buys are not limited)", "buy", "50000000");

// ---- withdrawals locked ----
await action("SHRINCS withdrawal of the coin -> launch_locked", { kind: "withdraw_spl", mint: mintKp.publicKey.toBase58(), to: deployer.publicKey.toBase58(), amount: "1000" }, "launch_locked");
await action("SOL withdrawal still works", { kind: "withdraw_sol", to: deployer.publicKey.toBase58(), amount: "1000000" });

// ---- public trades -> creator fees -> claim (30% to buyback) ----
{
  const v = (await pumpRouter(conn, deployer.publicKey).build({ vault: deployer.publicKey, wsolPda: deployer.publicKey, vaultToken: ata(deployer.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM), mint: mintKp.publicKey, tokenProgram: TOKEN_2022_PROGRAM, side: "buy", amountIn: 3n * BigInt(LAMPORTS_PER_SOL), slippageBps: 500, routes: ROUTE.ALL }))!;
  const keys = v.routeKeys.map((k) => (k.pubkey.equals(deployer.publicKey) ? { ...k, isSigner: true } : k));
  await dsend([...v.pre, createAtaIdempotent(deployer.publicKey, deployer.publicKey, mintKp.publicKey, TOKEN_2022_PROGRAM), new TransactionInstruction({ programId: PUMP_FUN, keys, data: Buffer.from(v.routeData) })]);
  ok("a public trader buys 3 SOL on the launched coin", true);
}
const mine = await call("GET", `/v1/vaults/${vault}/launches`);
ok("my launches: claimable creator fees > 0", mine.status === 200 && BigInt(mine.body.claimableLamports) > 0n, mine.body.claimableLamports);
const bb0 = await conn.getBalance(P.buybackPda()), vb0 = await conn.getBalance(vault);
const cl = await call("POST", "/v1/launch/claim", { vault: vault.toBase58() });
const dBb = (await conn.getBalance(P.buybackPda())) - bb0, dV = (await conn.getBalance(vault)) - vb0;
ok("claim: sweep + collect through the program", cl.status === 200, cl.body.signature ?? cl.body.message);
ok("claim: 30% to the buyback PDA, 70% to the dev's vault", dBb > 0 && Math.abs(dBb - Math.floor((dBb + dV) * 0.3)) <= 1, `vault +${dV}, buyback +${dBb}`);

// ---- tighten (guardian) ----
const t1 = await call("POST", "/v1/launch/tighten", { vault: vault.toBase58(), mint: mintKp.publicKey.toBase58(), sellBps: 30, noWithdraw: true });
ok("tighten: raising the limit is refused", t1.status === 422 && t1.body.rule === "loosen", t1.body.message);
const t2 = await call("POST", "/v1/launch/tighten", { vault: vault.toBase58(), mint: mintKp.publicKey.toBase58(), sellBps: 10, noWithdraw: true });
if (t2.status === 200) {
  const s = await call("POST", `/v1/tx/${t2.body.tx.id}/submit`, { signatures: { [guardian.publicKey.toBase58()]: signMsg(t2.body.tx.message, guardian) } });
  ok("tighten to 0.1%/day signed by the Privy wallet", s.status === 200, s.body.message ?? "");
} else ok("tighten to 0.1%/day", false, t2.body.message);
ok("on chain: 0.1%/day", decodeLaunch((await conn.getAccountInfo(P.launchPda(mintKp.publicKey)))!.data).sellBps === 10);

// ---- public page + X card ----
const pg = await call("GET", `/v1/launch/${mintKp.publicKey}`, undefined, {});
ok("public page (no auth): rules, sold, events", pg.status === 200 && pg.body.rules.sellBpsPerDay === 10 && pg.body.sold.total === limit.toString() && pg.body.events.length >= 3,
  `${pg.body.events?.map((e: any) => e.kind).join(",")}`);
const html = await call("GET", `/c/${mintKp.publicKey}`, undefined, {});
ok("X card: og tags with the rules", typeof html.body === "string" && html.body.includes("enshrinc'd") && html.body.includes("og:image") && html.body.includes("0.1% of supply"));

// ---- buyback: CA = the launched coin here (fork stand-in for $ENSHRINC) ----
await c.settings.set("token", { ...DEFAULTS.token, ca: mintKp.publicKey.toBase58() });
const s2 = await syncLaunchConfig(c);
ok("admin sets the CA -> on chain (once)", decodeLaunchCfg((await conn.getAccountInfo(P.launchCfgPda()))!.data).mint?.equals(mintKp.publicKey) === true, JSON.stringify(s2));
const supply0 = BigInt((await conn.getTokenSupply(mintKp.publicKey)).value.amount);
const bt = await buybackTick(c, { minLamports: 1000, maxLamports: LAMPORTS_PER_SOL });
const supply1 = BigInt((await conn.getTokenSupply(mintKp.publicKey)).value.amount);
ok("buyback_burn: bought on the curve and burned (supply down)", "signature" in bt && supply1 < supply0, `${JSON.stringify(bt)}; burned ${supply0 - supply1}`);
ok("buyback PDA left at rent", (await conn.getBalance(P.buybackPda())) === (await conn.getMinimumBalanceForRentExemption(0)));

// ---- admin-only mode: hidden without a preview token ----
await c.settings.set("features", { ...features, launch: "admin" });
ok("admin-only: public page 404 without preview token", (await call("GET", `/v1/launch/${mintKp.publicKey}`, undefined, {})).status === 404);
await c.settings.set("features", { ...features, launch: "off" });
const off = await call("GET", `/v1/launch/${mintKp.publicKey}`, undefined, {});
ok("switched off again: 404", off.status === 404);
const offHtml = await call("GET", `/c/${mintKp.publicKey}`, undefined, {});
ok("switched off: /c/<mint> is the plain app page (no coin tags)", typeof offHtml.body === "string" && !offHtml.body.includes("enshrinc'd"));
void launchPdas; void VersionedTransaction;

await app.close();
await db.end();
console.log(failures === 0 ? "LAUNCH FORK: ALL OK" : `LAUNCH FORK: ${failures} FAILURES`);
process.exit(failures ? 1 : 0);
