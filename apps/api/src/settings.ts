// Runtime settings (admin-editable without redeploy). Stored in Postgres `settings`,
// cached in-process for a few seconds. Defaults below are the TZ starting values.
import type { Db } from "./db.ts";

export type FlagState = "off" | "admin" | "on";
export interface Tier {
  id: string;
  name: string;
  minUsd: number; // $ENSHRINC holdings (USD, current price) needed
  maxSessionKeys: number;
  feeBps: number; // platform fee per trade, <= 100 (program cap)
  features: Record<string, boolean>; // feature id -> available in this tier
}
export interface Settings {
  token: { ca: string | null; symbol: string };
  beta: { defaultTier: string };
  tiers: Tier[];
  relayer: {
    dailyBudgetLamports: number; // total network fees + rent the relayer may front per UTC day
    perUserDailyTx: number;
    perSessionDailyTx: number;
    perIpPerMinute: number;
    vaultCreatesPerUserPerDay: number;
    priorityMicroLamports: number;
    lowBalanceAlertLamports: number;
  };
  routes: { jupiter: boolean; pumpfun: boolean; pumpswap: boolean };
  pause: { trading: boolean; deposits: boolean }; // SHRINCS withdrawals are never paused
  features: { launch: FlagState; lend: FlagState; stealth: FlagState };
  swap: { maxQuoteAgeSec: number; maxPriceImpactPct: number };
}

export const DEFAULTS: Settings = {
  token: { ca: null, symbol: "ENSHRINC" },
  beta: { defaultTier: "free" },
  tiers: [
    { id: "free", name: "Free", minUsd: 0, maxSessionKeys: 1, feeBps: 100, features: { lend: false, stealth: false } },
    { id: "holder", name: "Holder", minUsd: 200, maxSessionKeys: 3, feeBps: 75, features: { lend: true, stealth: false } },
    { id: "pro", name: "Pro", minUsd: 2000, maxSessionKeys: 10, feeBps: 50, features: { lend: true, stealth: true } },
  ],
  relayer: {
    dailyBudgetLamports: 500_000_000, perUserDailyTx: 300, perSessionDailyTx: 200, perIpPerMinute: 120,
    vaultCreatesPerUserPerDay: 3, priorityMicroLamports: 20_000, lowBalanceAlertLamports: 200_000_000,
  },
  routes: { jupiter: true, pumpfun: false, pumpswap: false },
  pause: { trading: false, deposits: false },
  features: { launch: "off", lend: "off", stealth: "off" },
  swap: { maxQuoteAgeSec: 30, maxPriceImpactPct: 25 },
};

export class SettingsStore {
  private cache: { at: number; v: Settings } | null = null;
  private db: Db;
  private ttlMs: number;
  constructor(db: Db, ttlMs = 3000) { this.db = db; this.ttlMs = ttlMs; }

  async get(): Promise<Settings> {
    if (this.cache && Date.now() - this.cache.at < this.ttlMs) return this.cache.v;
    const { rows } = await this.db.query("SELECT key, value FROM settings");
    const v: any = structuredClone(DEFAULTS);
    for (const r of rows) if (r.key in v) v[r.key] = typeof v[r.key] === "object" && !Array.isArray(v[r.key]) ? { ...v[r.key], ...r.value } : r.value;
    this.cache = { at: Date.now(), v };
    return v;
  }

  async set<K extends keyof Settings>(key: K, value: Settings[K], by = "system") {
    validate(key, value);
    await this.db.query(
      `INSERT INTO settings(key, value, updated_by) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [key, JSON.stringify(value), by],
    );
    this.cache = null;
  }
}

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
function validate(key: keyof Settings, v: any) {
  if (key === "token" && v.ca !== null && !B58.test(String(v.ca))) throw new Error("CA must be a base58 mint address");
  if (key === "tiers") {
    if (!Array.isArray(v) || v.length === 0) throw new Error("at least one tier");
    for (const t of v) {
      if (!t.id || typeof t.minUsd !== "number" || t.minUsd < 0) throw new Error("bad tier");
      if (!Number.isInteger(t.feeBps) || t.feeBps < 0 || t.feeBps > 100) throw new Error("feeBps must be 0..100 (program cap 1%)");
      if (!Number.isInteger(t.maxSessionKeys) || t.maxSessionKeys < 0) throw new Error("bad maxSessionKeys");
    }
  }
}

/** Highest tier whose threshold the USD value reaches. */
export function tierForUsd(tiers: Tier[], usd: number): Tier {
  const sorted = [...tiers].sort((a, b) => a.minUsd - b.minUsd);
  let t = sorted[0];
  for (const x of sorted) if (usd >= x.minUsd) t = x;
  return t;
}

/** Feature visible to this caller? off -> nobody, admin -> admins only, on -> everyone. */
export const featureVisible = (s: FlagState, isAdmin: boolean) => s === "on" || (s === "admin" && isAdmin);
