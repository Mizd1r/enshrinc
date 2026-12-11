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
    jitoTipLamports: number; // swaps go out as Jito bundles with this tip (relayer pays); 0 = plain RPC sends
  };
  routes: { jupiter: boolean; pumpfun: boolean; pumpswap: boolean };
  pause: { trading: boolean; deposits: boolean }; // SHRINCS withdrawals are never paused
  features: { launch: FlagState; lend: FlagState; stealth: FlagState; orders: FlagState; scanner: FlagState; tgbot: FlagState };
  swap: { maxQuoteAgeSec: number; maxPriceImpactPct: number };
  launch: { buybackPct: number }; // Enshrinc Launch: share of creator fees that buys back and burns $ENSHRINC
  alerts: {
    telegramBotToken: string; // never returned by the admin API (masked)
    telegramChatId: string;
    webhookUrl: string; // optional: POST {key, level, message, resolved}
    errorsPer10Min: number;
    txFailuresPer10Min: number;
  };
}

export const SETTINGS_KEYS = ["token", "beta", "tiers", "relayer", "routes", "pause", "features", "swap", "launch", "alerts"] as const;
export const FEATURES = ["launch", "lend", "stealth", "orders", "scanner", "tgbot"] as const;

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
    vaultCreatesPerUserPerDay: 3, priorityMicroLamports: 20_000, lowBalanceAlertLamports: 200_000_000, jitoTipLamports: 50_000,
  },
  routes: { jupiter: true, pumpfun: true, pumpswap: true },
  pause: { trading: false, deposits: false },
  features: { launch: "off", lend: "off", stealth: "off", orders: "off", scanner: "off", tgbot: "off" },
  swap: { maxQuoteAgeSec: 30, maxPriceImpactPct: 25 },
  launch: { buybackPct: 30 },
  alerts: { telegramBotToken: "", telegramChatId: "", webhookUrl: "", errorsPer10Min: 20, txFailuresPer10Min: 5 },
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
const isObj = (v: any) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonNegInt = (v: any) => Number.isSafeInteger(v) && v >= 0;
const fail = (m: string) => { throw new Error(m); };
/** Shape check for every key the admin can write. Throws a readable message. */
export function validate(key: keyof Settings, v: any) {
  if (!(SETTINGS_KEYS as readonly string[]).includes(key)) fail(`unknown settings key ${key}`);
  if (key === "tiers") {
    if (!Array.isArray(v) || v.length === 0) fail("at least one tier");
    const ids = new Set<string>();
    for (const t of v) {
      if (!isObj(t) || typeof t.id !== "string" || !/^[a-z0-9_-]{1,24}$/.test(t.id)) fail("tier id: 1-24 chars a-z 0-9 _ -");
      if (ids.has(t.id)) fail(`duplicate tier id ${t.id}`);
      ids.add(t.id);
      if (typeof t.name !== "string" || !t.name.trim() || t.name.length > 32) fail("tier name: 1-32 chars");
      if (typeof t.minUsd !== "number" || !Number.isFinite(t.minUsd) || t.minUsd < 0) fail("bad tier");
      if (!Number.isInteger(t.feeBps) || t.feeBps < 0 || t.feeBps > 100) fail("feeBps must be 0..100 (program cap 1%)");
      if (!Number.isInteger(t.maxSessionKeys) || t.maxSessionKeys < 0 || t.maxSessionKeys > 100) fail("bad maxSessionKeys (0..100)");
      if (!isObj(t.features) || Object.values(t.features).some((x) => typeof x !== "boolean")) fail("tier features: id -> true/false");
    }
    if (!v.some((t: any) => t.minUsd === 0)) fail("one tier must start at $0 (everyone gets at least that tier)");
    return;
  }
  if (!isObj(v)) fail(`${key} must be an object`);
  const only = (keys: string[]) => { for (const k of Object.keys(v)) if (!keys.includes(k)) fail(`${key}.${k} is not a setting`); };
  switch (key) {
    case "token":
      only(["ca", "symbol"]);
      if (v.ca !== null && !B58.test(String(v.ca))) fail("CA must be a base58 mint address");
      if (v.symbol !== undefined && (typeof v.symbol !== "string" || !/^[A-Za-z0-9$_.-]{1,16}$/.test(v.symbol))) fail("symbol: 1-16 chars");
      break;
    case "beta": only(["defaultTier"]); if (typeof v.defaultTier !== "string") fail("beta.defaultTier"); break;
    case "relayer":
      only(Object.keys(DEFAULTS.relayer));
      for (const [k, x] of Object.entries(v)) if (!nonNegInt(x)) fail(`relayer.${k} must be a whole number >= 0`);
      if (v.perIpPerMinute !== undefined && v.perIpPerMinute < 10) fail("relayer.perIpPerMinute must be >= 10 (the app itself needs a few calls per page)");
      if (v.jitoTipLamports !== undefined && v.jitoTipLamports !== 0 && (v.jitoTipLamports < 1000 || v.jitoTipLamports > 10_000_000)) fail("relayer.jitoTipLamports must be 0 (off) or 1000..10000000 lamports");
      break;
    case "routes": case "pause":
      only(Object.keys(DEFAULTS[key]));
      for (const [k, x] of Object.entries(v)) if (typeof x !== "boolean") fail(`${key}.${k} must be true/false`);
      break;
    case "features":
      only([...FEATURES]);
      for (const [k, x] of Object.entries(v)) if (!["off", "admin", "on"].includes(x as string)) fail(`features.${k} must be off | admin | on`);
      break;
    case "swap":
      only(Object.keys(DEFAULTS.swap));
      if (v.maxQuoteAgeSec !== undefined && (!Number.isInteger(v.maxQuoteAgeSec) || v.maxQuoteAgeSec < 5 || v.maxQuoteAgeSec > 120)) fail("swap.maxQuoteAgeSec 5..120");
      if (v.maxPriceImpactPct !== undefined && (typeof v.maxPriceImpactPct !== "number" || v.maxPriceImpactPct <= 0 || v.maxPriceImpactPct > 100)) fail("swap.maxPriceImpactPct 0..100");
      break;
    case "launch":
      only(["buybackPct"]);
      if (!Number.isInteger(v.buybackPct) || v.buybackPct < 0 || v.buybackPct > 50) fail("launch.buybackPct 0..50 (on-chain cap 50%)");
      break;
    case "alerts":
      only(Object.keys(DEFAULTS.alerts));
      if (v.telegramBotToken !== undefined && v.telegramBotToken !== "" && !/^\d{5,12}:[A-Za-z0-9_-]{30,60}$/.test(v.telegramBotToken)) fail("Telegram bot token looks wrong (123456:ABC...)");
      if (v.telegramChatId !== undefined && v.telegramChatId !== "" && !/^(-?\d{3,20}|@[A-Za-z0-9_]{5,32})$/.test(v.telegramChatId)) fail("Telegram chat id: a number or @channel");
      if (v.webhookUrl !== undefined && v.webhookUrl !== "" && !/^https:\/\/[^\s]{4,300}$/.test(v.webhookUrl)) fail("webhook must be an https:// URL");
      for (const k of ["errorsPer10Min", "txFailuresPer10Min"]) if (v[k] !== undefined && (!Number.isInteger(v[k]) || v[k] < 1)) fail(`alerts.${k} must be >= 1`);
      break;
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
