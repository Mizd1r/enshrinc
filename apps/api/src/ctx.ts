import type { Env } from "./env.ts";
import type { Db } from "./db.ts";
import type { KV } from "./kv.ts";
import type { Chain, Relay } from "./chain.ts";
import type { SettingsStore } from "./settings.ts";
import type { Market } from "./market.ts";
import type { RouteBuilder } from "./router.ts";
import type { Auth } from "./auth.ts";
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
  /** Kick the indexer for a vault (after our own tx, webhook, page view). */
  poke(vault: string): void;
}
