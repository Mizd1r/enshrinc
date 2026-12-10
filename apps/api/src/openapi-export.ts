// Writes docs/api/openapi.json from the route schemas (no network, no DB).
import { mkdirSync, writeFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { buildApp } from "./server.ts";
import { loadEnv } from "./env.ts";
import { memoryKV } from "./kv.ts";
import { makeChain } from "./chain.ts";

const env = loadEnv({ devAuth: false, production: false });
const chain = makeChain("http://127.0.0.1:8899", Keypair.generate().secretKey, env.programId);
const app = await buildApp({ env, chain, kv: memoryKV(), poke: () => {} } as any);
await app.ready();
const spec = (app as any).swagger();
const out = new URL("../../../docs/api/openapi.json", import.meta.url);
mkdirSync(new URL(".", out), { recursive: true });
writeFileSync(out, JSON.stringify(spec, null, 2) + "\n");
console.log(`wrote ${out.pathname}: ${Object.keys(spec.paths).length} paths`);
await app.close();
