// API for the Enshrinc Launch browser e2e: real program + real pump.fun on a mainnet fork
// (scripts/web-launch-fork.sh), DEV_AUTH logins, launch lookup table + on-chain launch config,
// "launch" hidden update starts OFF. Writes /tmp/enshrinc-launch-e2e.json.
// node apps/web/test/launch-server.ts <rpc> <deployer.json> <program-id>   (DATABASE_URL set)
import { localJito, fundTipAccounts } from "../../api/test/jito-local.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from "@solana/web3.js";
import { loadEnv } from "../../api/src/env.ts";
import { connectDb } from "../../api/src/db.ts";
import { memoryKV } from "../../api/src/kv.ts";
import { makeChain, Relay } from "../../api/src/chain.ts";
import { SettingsStore, DEFAULTS } from "../../api/src/settings.ts";
import { Auth } from "../../api/src/auth.ts";
import { AdminAuth, hashPassword } from "../../api/src/adminauth.ts";
import { Indexer } from "../../api/src/indexer.ts";
import { buildApp } from "../../api/src/server.ts";
import { pumpRouter, routerChain } from "../../api/src/pump.ts";
import { syncLaunchConfig } from "../../api/src/launch.ts";
import { createLaunchLut } from "../../../scripts/launch-lut.ts";
import type { Ctx } from "../../api/src/ctx.ts";
import type { Market } from "../../api/src/market.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";
import { Enshrinc, CFG_FIELD, WSOL_MINT } from "../../../packages/enshrinc-sdk/src/index.ts";

const [rpc, deployerPath, pid] = process.argv.slice(2);
const conn = new Connection(rpc, "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(deployerPath, "utf8"))));
const relayer = Keypair.generate(), treasury = Keypair.generate();
const P = new Enshrinc(new PublicKey(pid));
const dsend = (ixs: TransactionInstruction[]) => sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [deployer], { commitment: "confirmed" });
await dsend(fundTipAccounts(deployer.publicKey));
await dsend([SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: relayer.publicKey, lamports: 5 * LAMPORTS_PER_SOL }),
  SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury.publicKey, lamports: 1_000_000 })]);
if (!(await conn.getAccountInfo(P.configPda()))) await dsend([P.initConfig(deployer.publicKey, deployer.publicKey, treasury.publicKey, relayer.publicKey)]);
else await dsend([P.setConfig(deployer.publicKey, CFG_FIELD.RELAYER, relayer.publicKey), P.setConfig(deployer.publicKey, CFG_FIELD.TREASURY, treasury.publicKey)]);
const { lut } = await createLaunchLut(conn, deployer, P.programId, treasury.publicKey);

const ADMIN_PATH = "ctl-launch-e2e-00001", ADMIN_PASSWORD = "admin password e2e";
const env = loadEnv({
  rpcUrl: rpc, programId: pid, devAuth: true, relayerSecret: relayer.secretKey, production: false, port: 8787, host: "127.0.0.1", indexerIntervalMs: 3000,
  adminPath: ADMIN_PATH, adminPasswordHash: await hashPassword(ADMIN_PASSWORD), adminSecret: null, launchLut: lut.toBase58(), publicApiUrl: "http://127.0.0.1:8787",
});
const db = await connectDb(env.databaseUrl);
const kv = memoryKV();
const chain = makeChain(rpc, relayer.secretKey, pid);
const jito = localJito(conn);
const noJupiter = { build: async () => { throw new Error("Jupiter is not reachable on the fork"); } };
const market: Market = { tokens: async () => new Map(), prices: async (ms) => new Map(ms.filter((m) => m === WSOL_MINT.toBase58()).map((m) => [m, 100])), search: async () => [] };
const c: Ctx = {
  env, db, kv, chain, relay: new Relay(chain, db, kv, jito.urls, jito.fetchImpl), settings: new SettingsStore(db, 0), market, router: routerChain(pumpRouter(conn, relayer.publicKey), noJupiter),
  auth: new Auth(db, env, null), shrincs: await loadShrincs(readFileSync(env.wasmPath)), admin: new AdminAuth(db, kv, env.adminPasswordHash), adminKey: deployer, poke: () => {}, watch: () => {},
};
const relaxed = structuredClone(DEFAULTS.relayer); relaxed.perIpPerMinute = 10_000;
await c.settings.set("relayer", relaxed);
await syncLaunchConfig(c);
const indexer = new Indexer(c);
c.poke = (v) => indexer.poke(v);
const app = await buildApp(c, { logger: false });
await app.listen({ port: env.port, host: env.host });
indexer.start();
writeFileSync("/tmp/enshrinc-launch-e2e.json", JSON.stringify({ rpc, programId: pid, deployer: deployerPath, adminPath: ADMIN_PATH, adminPassword: ADMIN_PASSWORD, api: "http://127.0.0.1:8787" }));
console.log("launch e2e API on :8787");
