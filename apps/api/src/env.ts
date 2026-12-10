// Runtime configuration. Everything that admins change at runtime lives in the `settings`
// table (see settings.ts); this file is only deploy-time wiring.
import { readFileSync } from "node:fs";

const e = process.env;
const num = (v: string | undefined, d: number) => (v === undefined || v === "" ? d : Number(v));

export interface Env {
  port: number;
  host: string;
  production: boolean;
  databaseUrl: string;
  redisUrl: string; // empty -> in-memory KV (tests only)
  rpcUrl: string;
  programId: string;
  relayerSecret: Uint8Array | null;
  jupiterBase: string;
  jupiterKey: string;
  privyAppId: string;
  privyAppSecret: string;
  /** Accept `Authorization: Dev <did>:<wallet>` instead of Privy tokens. Refused in production. */
  devAuth: boolean;
  corsOrigins: string[];
  heliusWebhookSecret: string;
  indexerIntervalMs: number;
  wasmPath: string;
  trustProxy: boolean;
}

export function loadEnv(over: Partial<Env> = {}): Env {
  const kp = e.RELAYER_KEYPAIR_PATH ? Uint8Array.from(JSON.parse(readFileSync(e.RELAYER_KEYPAIR_PATH, "utf8"))) : null;
  const env: Env = {
    port: num(e.PORT, 8787),
    host: e.HOST ?? "127.0.0.1",
    production: e.NODE_ENV === "production",
    databaseUrl: e.DATABASE_URL ?? "postgres://localhost/enshrinc",
    redisUrl: e.REDIS_URL ?? "",
    rpcUrl: e.SOLANA_RPC_URL || e.HELIUS_RPC_URL || "http://127.0.0.1:8899",
    programId: e.ENSHRINC_PROGRAM_ID ?? "HQgoVyoAXh8VRtiNAJ1Q6n6vP3EEL8eZTqrDsjbXYHGT",
    relayerSecret: kp,
    jupiterBase: (e.JUPITER_API_BASE || "https://lite-api.jup.ag").replace(/\/$/, ""),
    jupiterKey: e.JUPITER_API_KEY ?? "",
    privyAppId: e.PRIVY_APP_ID ?? "",
    privyAppSecret: e.PRIVY_APP_SECRET ?? "",
    devAuth: e.DEV_AUTH === "1",
    corsOrigins: (e.CORS_ORIGINS ?? "https://app.enshrinc.com").split(",").map((s) => s.trim()).filter(Boolean),
    heliusWebhookSecret: e.HELIUS_WEBHOOK_SECRET ?? "",
    indexerIntervalMs: num(e.INDEXER_INTERVAL_MS, 10_000),
    wasmPath: e.SHRINCS_WASM_PATH ?? new URL("../../../target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", import.meta.url).pathname,
    trustProxy: e.TRUST_PROXY !== "0",
    ...over,
  };
  if (env.production && env.devAuth) throw new Error("DEV_AUTH is not allowed in production");
  return env;
}
