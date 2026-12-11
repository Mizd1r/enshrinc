import type { Env } from "./env.ts";
import type { Db } from "./db.ts";
import type { KV } from "./kv.ts";
import type { Chain, Relay } from "./chain.ts";
import type { SettingsStore } from "./settings.ts";
import type { Market } from "./market.ts";
import type { RouteBuilder } from "./router.ts";
import type { Auth } from "./auth.ts";
import type { AdminAuth } from "./adminauth.ts";
import type { Keypair } from "@solana/web3.js";
import type { Shrincs } from "../../../packages/shrincs-js/shrincs.ts";

export interface Ctx {
  env: Env;
  db: Db;
  kv: KV;
  chain: Chain;
  relay: Relay;
  settings: SettingsStore;
  market: Market;
  router: RouteBuilder;
  auth: Auth;
  shrincs: Shrincs;
  admin: AdminAuth;
  /** On-chain Config admin key, if this server holds it (emergency pause from the panel). */
  adminKey: Keypair | null;
  /** Kick the indexer for a vault (after our own tx, webhook, page view). */
  poke(vault: string): void;
  /** Add addresses (new vault / token account) to the Helius webhook; no-op without one. */
  watch(addresses: string[]): void;
}
