// Entry point: env -> Postgres (migrations) -> Redis -> app + indexer.
import { readFileSync } from "node:fs";
import { Redis } from "ioredis";
import { loadEnv } from "./env.ts";
import { connectDb } from "./db.ts";
import { redisKV, memoryKV } from "./kv.ts";
import { makeChain, Relay } from "./chain.ts";
import { Keypair } from "@solana/web3.js";
import { AdminAuth } from "./adminauth.ts";
import { Monitor, instrumentRpc } from "./monitor.ts";
import { SettingsStore } from "./settings.ts";
import { jupiterMarket } from "./market.ts";
import { jupiterRouter } from "./router.ts";
import { pumpRouter, routerChain } from "./pump.ts";
import { Auth, privyClient } from "./auth.ts";
import { Indexer } from "./indexer.ts";
import { buildApp } from "./server.ts";
import type { Ctx } from "./ctx.ts";
import { loadShrincs } from "../../../packages/shrincs-js/shrincs.ts";

const env = loadEnv();
if (!env.relayerSecret) throw new Error("RELAYER_KEYPAIR_PATH is required");
const db = await connectDb(env.databaseUrl);
const kv = env.redisUrl ? redisKV(env.redisUrl) : memoryKV();
const chain = makeChain(env.rpcUrl, env.relayerSecret, env.programId);
const c: Ctx = {
  env, db, kv, chain, relay: new Relay(chain, db, kv), settings: new SettingsStore(db),
  market: jupiterMarket(env.jupiterBase, env.jupiterKey, kv), 
  router: routerChain(pumpRouter(chain.conn, chain.relayer.publicKey), jupiterRouter(env.jupiterBase, env.jupiterKey, chain.conn)),
 
  auth: new Auth(db, env, env.privyAppId ? privyClient(env) : null), shrincs: await loadShrincs(readFileSync(env.wasmPath)),
  admin: new AdminAuth(db, kv, env.adminPasswordHash || null), adminKey: env.adminSecret ? Keypair.fromSecretKey(env.adminSecret) : null,
  poke: () => {},
};
instrumentRpc(chain.conn, db);
const monitor = new Monitor(c);
const indexer = new Indexer(c);
c.poke = (v) => indexer.poke(v);
const app = await buildApp(c, { logger: true, redis: env.redisUrl ? new Redis(env.redisUrl) : undefined });
await app.listen({ port: env.port, host: env.host });
if (process.env.INDEXER !== "0") indexer.start();
if (process.env.MONITOR !== "0") monitor.start();
const stop = async () => { indexer.stop(); monitor.stop(); await app.close(); await db.end(); await kv.close(); process.exit(0); };
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
