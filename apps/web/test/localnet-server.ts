// API for browser tests: real program on a local validator, DEV_AUTH logins, mock swap router at
// the Jupiter address and mock market data. Writes /tmp/enshrinc-web-localnet.json for the e2e.
// node apps/web/test/localnet-server.ts <rpc> <deployer.json> <program-id>   (DATABASE_URL set)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import { loadEnv } from "../../api/src/env.ts";
import { connectDb } from "../../api/src/db.ts";
import { memoryKV, kvJson } from "../../api/src/kv.ts";
import { makeChain, Relay } from "../../api/src/chain.ts";
import { SettingsStore, DEFAULTS } from "../../api/src/settings.ts";
import { Auth } from "../../api/src/auth.ts";
import { AdminAuth, hashPassword } from "../../api/src/adminauth.ts";
import { Monitor } from "../../api/src/monitor.ts";
import { Indexer } from "../../api/src/indexer.ts";
import { buildApp } from "../../api/src/server.ts";
import type { Ctx } from "../../api/src/ctx.ts";
import type { Market, TokenInfo } from "../../api/src/market.ts";
import type { RouteBuilder } from "../../api/src/router.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import { Enshrinc, CFG_FIELD, TOKEN_PROGRAM, WSOL_MINT, JUPITER_V6, ROUTE, cat, u64 } from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
const dsend = (ixs: TransactionInstruction[], signers: Keypair[] = []) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer, ...signers], { commitment: "confirmed" });

await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 5 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);

// test memecoin + a mock pool owned by the mock router's PDA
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
await dsend([...initAcc(poolTok, mint.publicKey, poolAuth[0]), ...initAcc(poolWsol, WSOL_MINT, poolAuth[0], 3 * LAMPORTS_PER_SOL), mintTo(poolTok.publicKey, 1n << 40n)], [poolTok, poolWsol]);

// mock router: buy 100 lamports -> 1 unit; sell 1 unit -> 75 lamports (a test can move the sell price:
// write lamports-per-unit to /tmp/enshrinc-web-sellrate)
const sellRate = () => (existsSync("/tmp/enshrinc-web-sellrate") ? BigInt(readFileSync("/tmp/enshrinc-web-sellrate", "utf8").trim() || "75") : 75n);
const op = (from: number, to: number, auth: number, amount: bigint, bump: number | null) => cat(Uint8Array.from([1, from, to, auth]), u64(amount), Uint8Array.from([bump === null ? 0 : 1, bump ?? 0]));
const router: RouteBuilder = {
  async build(r) {
    const buy = r.side === "buy";
    const out = buy ? r.amountIn / 100n : r.amountIn * sellRate();
    const routeKeys = [TOKEN_PROGRAM, r.vault, r.wsolPda, r.vaultToken, poolWsol.publicKey, poolTok.publicKey, poolAuth[0]].map((pubkey, i) => ({ pubkey, isSigner: false, isWritable: i !== 0 && i !== 6 }));
    const routeData = buy ? cat(op(2, 4, 1, r.amountIn, null), op(5, 3, 6, out, poolAuth[1])) : cat(op(3, 5, 1, r.amountIn, null), op(4, 2, 6, out, poolAuth[1]));
    return { route: ROUTE.JUPITER, routeKeys, routeData, luts: [], quoteOut: out, priceImpactPct: 0.1, labels: ["Mock AMM"], cu: 400_000 };
  },
};
const M = mint.publicKey.toBase58();
// the mock pool trades 1 token (6 decimals) for 0.1 SOL, so ~$10.6 keeps positions near cost
const prices = new Map<string, number>([[WSOL_MINT.toBase58(), 100], [M, 10.6]]);
// hostile metadata on purpose: the UI must show it as text
const info = (m: string): TokenInfo => ({
  mint: m, name: m === M ? `Test <img src=x onerror="window.__xss=1"> Coin` : "Unknown", symbol: m === M ? "TEST<script>" : "?", decimals: 6, icon: null, tokenProgram: TOKEN_PROGRAM.toBase58(),
  priceUsd: prices.get(m) ?? null, mcapUsd: 10_600_000, liquidityUsd: 418_000, stage: "bonding_curve", launchpad: "pump.fun", verified: false,
  links: { website: "https://example.com/", twitter: null, telegram: null }, priceChange24h: 12.5,
});
const market: Market = {
  tokens: async (ms) => new Map(ms.map((m) => [m, info(m)])),
  prices: async (ms) => new Map(ms.filter((m) => prices.has(m)).map((m) => [m, prices.get(m)!])),
  search: async () => [info(M)],
};

// admin panel (built apps/admin/dist) under a fixed test path; the deployer is the on-chain admin here
const ADMIN_PATH = "ctl-localnet-e2e-0001", ADMIN_PASSWORD = "admin password e2e";
const env = loadEnv({ rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, port: 8787, host: "127.0.0.1", indexerIntervalMs: 3000, adminPath: ADMIN_PATH, adminPasswordHash: await hashPassword(ADMIN_PASSWORD), adminSecret: null });
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const c: Ctx = { env, db, kv, chain, relay: new Relay(chain, db, kv), settings: new SettingsStore(db, 0), market, router, auth: new Auth(db, env, null), shrincs: await loadShrincs(readFileSync(env.wasmPath)), admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: deployer, poke: () => {}, watch: () => {} };
const relaxed = structuredClone(DEFAULTS.relayer); relaxed.perIpPerMinute = 10_000; relaxed.jitoTipLamports = 0; // localnet: Jito tip accounts do not exist
await c.settings.set("relayer", relaxed);
const indexer = new Indexer(c);
c.poke = (v) => indexer.poke(v);
// synthetic candles so the chart renders offline
const now = Math.floor(Date.now() / 1000);
for (const r of ["1h", "6h", "24h", "7d"]) {
  const candles = Array.from({ length: 96 }, (_, i) => { const p = 8 * (1 + 0.35 * Math.sin(i / 9) + i / 300); return [now - (96 - i) * 900, p, p * 1.02, p * 0.98, p * 1.01, 1000 + i]; });
  await kvJson.set(kv, `chart:${M}:${r}`, { pool: "mock", candles }, 86400);
}
const app = await buildApp(c, { logger: false });
await app.listen({ port: env.port, host: env.host });
indexer.start();
new Monitor(c).start(5000);
(await import("../../api/src/lend.ts")).start(c, 10_000); // Lend your bag: snapshots + expiry, every 10 s here
writeFileSync("/tmp/enshrinc-web-localnet.json", JSON.stringify({ rpc, mint: M, programId: pid, relayer: relayer.publicKey.toBase58(), treasury: treasury.publicKey.toBase58(), deployer: deployerPath, admin: `http://127.0.0.1:8787/${ADMIN_PATH}/`, adminPassword: ADMIN_PASSWORD }));
console.log(`web localnet API on :8787, test mint ${M}`);
