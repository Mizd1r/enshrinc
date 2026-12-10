// Token metadata and prices (Jupiter Tokens v2 + Price v3). Metadata is untrusted input:
// it is cleaned here (plain text, bounded length, https-only links) and the front end
// still renders it as text only.
import type { KV } from "./kv.ts";
import { kvJson } from "./kv.ts";

export interface TokenInfo {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  icon: string | null;
  tokenProgram: string | null;
  priceUsd: number | null;
  mcapUsd: number | null;
  liquidityUsd: number | null;
  stage: "bonding_curve" | "graduated" | "amm" | "unknown";
  launchpad: string | null;
  verified: boolean;
  links: { website: string | null; twitter: string | null; telegram: string | null };
  priceChange24h: number | null;
}

export interface Market {
  tokens(mints: string[]): Promise<Map<string, TokenInfo>>;
  prices(mints: string[]): Promise<Map<string, number>>;
  search(q: string): Promise<TokenInfo[]>;
}

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;
export const cleanText = (s: unknown, max: number) => (typeof s === "string" ? s.replace(CTRL, "").replace(/[<>]/g, "").trim().slice(0, max) : "");
export function cleanUrl(s: unknown): string | null {
  if (typeof s !== "string" || s.length > 300) return null;
  try { const u = new URL(s); return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null; } catch { return null; }
}
const fin = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);

export function toTokenInfo(t: any): TokenInfo {
  const stage = t.launchpad ? (t.graduatedPool ? "graduated" : "bonding_curve") : t.id ? "amm" : "unknown";
  return {
    mint: String(t.id), name: cleanText(t.name, 64) || "Unknown", symbol: cleanText(t.symbol, 16) || "?",
    decimals: Number.isInteger(t.decimals) ? t.decimals : 0, icon: cleanUrl(t.icon), tokenProgram: typeof t.tokenProgram === "string" ? t.tokenProgram : null,
    priceUsd: fin(t.usdPrice), mcapUsd: fin(t.mcap), liquidityUsd: fin(t.liquidity), stage, launchpad: cleanText(t.launchpad, 32) || null,
    verified: !!t.isVerified, links: { website: cleanUrl(t.website), twitter: cleanUrl(t.twitter), telegram: cleanUrl(t.telegram) },
    priceChange24h: fin(t.stats24h?.priceChange),
  };
}

export function jupiterMarket(base: string, apiKey: string, kv: KV): Market {
  const headers: Record<string, string> = apiKey ? { "x-api-key": apiKey } : {};
  const get = async (path: string) => {
    const r = await fetch(base + path, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`jupiter ${path.split("?")[0]}: HTTP ${r.status}`);
    return r.json();
  };
  return {
    async tokens(mints) {
      const out = new Map<string, TokenInfo>();
      const miss: string[] = [];
      for (const m of new Set(mints)) {
        const c = await kvJson.get<TokenInfo>(kv, `tok:${m}`);
        if (c) out.set(m, c); else miss.push(m);
      }
      for (let i = 0; i < miss.length; i += 100) {
        const list: any[] = await get(`/tokens/v2/search?query=${miss.slice(i, i + 100).join(",")}`);
        for (const t of list) {
          const info = toTokenInfo(t);
          out.set(info.mint, info);
          await kvJson.set(kv, `tok:${info.mint}`, info, 60);
        }
      }
      return out;
    },
    async prices(mints) {
      const out = new Map<string, number>();
      const uniq = [...new Set(mints)];
      for (let i = 0; i < uniq.length; i += 50) {
        const d: Record<string, any> = await get(`/price/v3?ids=${uniq.slice(i, i + 50).join(",")}`);
        for (const [k, v] of Object.entries(d ?? {})) if (v && typeof v.usdPrice === "number") out.set(k, v.usdPrice);
      }
      return out;
    },
    async search(q) {
      const list: any[] = await get(`/tokens/v2/search?query=${encodeURIComponent(q.slice(0, 64))}`);
      return list.slice(0, 20).map(toTokenInfo);
    },
  };
}
