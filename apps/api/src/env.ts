// Runtime configuration. Everything that admins change at runtime lives in the `settings`
// table (see settings.ts); this file is only deploy-time wiring.
import { readFileSync } from "node:fs";
import { JITO_URLS_DEFAULT } from "./chain.ts";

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
  /** Helius API key for webhook management (the RPC URL key works). Empty = no webhook, polling only. */
  heliusApiKey: string;
  /** Jito block engines tried in order for swap sends. */
  jitoUrls: string[];
  indexerIntervalMs: number;
  wasmPath: string;
  trustProxy: boolean;
  /** Hidden admin prefix (no slashes, >= 16 chars). Empty = admin panel off. */
  adminPath: string;
  /** Bootstrap admin password hash (Argon2id PHC). A password changed in the panel overrides it. */
  adminPasswordHash: string;
  /** On-chain Config admin key (only used for set_config PAUSED from the panel). */
  adminSecret: Uint8Array | null;
  telegramBotToken: string;
  /** Trading bot (hidden update "tgbot"): its own bot, not the alerts one. Empty = bot off. */
  tgBotToken: string;
  /** Secret Telegram sends with every webhook call; default derived from the token. */
  tgWebhookSecret: string;
  adminStaticDir: string;
  /** Enshrinc Launch: address lookup table with the static create/buy accounts (scripts/launch-lut.ts). */
  launchLut: string | null;
  /** Public base URL of this API (coin metadata / images are served from here). */
  publicApiUrl: string;
  /** Web app URL (public coin pages) and its built index.html (served with coin OG tags). */
  appUrl: string;
  webIndexPath: string | null;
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
    heliusApiKey: e.HELIUS_API_KEY || (e.SOLANA_RPC_URL || e.HELIUS_RPC_URL || "").match(/[?&]api-key=([^&]+)/)?.[1] || "",
    jitoUrls: e.JITO_URLS ? e.JITO_URLS.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean) : JITO_URLS_DEFAULT,
    indexerIntervalMs: num(e.INDEXER_INTERVAL_MS, 10_000),
    wasmPath: e.SHRINCS_WASM_PATH ?? new URL("../../../target/wasm32-unknown-unknown/release/shrincs_wasm.wasm", import.meta.url).pathname,
    trustProxy: e.TRUST_PROXY !== "0",
    adminPath: (e.ADMIN_PATH ?? "").replace(/^\/+|\/+$/g, ""),
    adminPasswordHash: e.ADMIN_PASSWORD_HASH ?? "",
    adminSecret: e.ADMIN_KEYPAIR_PATH ? Uint8Array.from(JSON.parse(readFileSync(e.ADMIN_KEYPAIR_PATH, "utf8"))) : null,
    telegramBotToken: e.TELEGRAM_BOT_TOKEN ?? "",
    tgBotToken: e.TG_BOT_TOKEN ?? "",
    tgWebhookSecret: e.TG_WEBHOOK_SECRET ?? "",
    adminStaticDir: e.ADMIN_STATIC_DIR ?? new URL("../../admin/dist", import.meta.url).pathname,
    launchLut: e.LAUNCH_LUT || null,
    publicApiUrl: (e.API_PUBLIC_URL ?? "https://api.enshrinc.com").replace(/\/$/, ""),
    appUrl: (e.APP_URL ?? "https://app.enshrinc.com").replace(/\/$/, ""),
    webIndexPath: e.WEB_INDEX_PATH || null,
    ...over,
  };
  if (env.production && env.devAuth) throw new Error("DEV_AUTH is not allowed in production");
  if (env.adminPath && !/^[A-Za-z0-9_-]{16,64}$/.test(env.adminPath)) throw new Error("ADMIN_PATH must be 16-64 chars of A-Z a-z 0-9 _ -");
  return env;
}
